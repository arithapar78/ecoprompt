//! Floating widget: a small always-on-top button that sits next to the text box the
//! user is typing in (in any app). Click it to open a mini optimizer, then insert the
//! result back into the text box.
//!
//! How it works: a poller thread asks the OS accessibility API (macOS Accessibility,
//! Windows UI Automation) for the focused text field of the frontmost app, ~3x per
//! second, and moves the widget window to its corner. Insert = put the text on the
//! clipboard, re-activate the target app, send Ctrl/Cmd+V, restore the clipboard.
//!
//! Privacy rules (tests and review enforce them): never show on password fields, never
//! log text read from or written to other apps (lengths only), read a field's contents
//! only when the user opens the widget, and (compared in memory, never logged) to confirm
//! that an Insert changed the field.

use serde::Serialize;
use serde_json::json;
use std::sync::{
    Mutex,
    atomic::{AtomicBool, AtomicU64, Ordering},
};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_clipboard_manager::ClipboardExt;

#[cfg(target_os = "macos")]
mod mac;
#[cfg(target_os = "macos")]
use mac as os;
#[cfg(target_os = "windows")]
mod win;
#[cfg(target_os = "windows")]
use win as os;
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
mod other;
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
use other as os;

/// Collapsed button window (button + room for its shadow) and the open panel.
const COLLAPSED: (f64, f64) = (48.0, 48.0);
const OPEN: (f64, f64) = (404.0, 448.0);
const MARGIN: f64 = 8.0;
const POLL: Duration = Duration::from_millis(300);
/// The field must be gone this many polls in a row before the widget hides (no flicker).
const MISS_LIMIT: u32 = 3;
const MIN_FIELD_W: f64 = 120.0;
/// One-line chat boxes can be as short as 21 px (the Claude app's prompt box).
const MIN_FIELD_H: f64 = 14.0;
/// How long the original clipboard is kept before the pasted text is replaced by it again.
const CLIPBOARD_RESTORE: Duration = Duration::from_millis(900);
const MAX_PREFILL_CHARS: usize = 20_000;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Field {
    pub rect: Rect,
    pub secure: bool,
    pub pid: i64,
}

// ── Geometry (pure, unit tested) ─────────────────────────────────────────────

/// Where the collapsed button goes: inside the field's bottom-right corner, or centered
/// vertically at the right end of a one-line field.
pub fn place_collapsed(f: Rect, size: f64) -> (f64, f64) {
    let x = f.x + f.w - size - MARGIN;
    let y = if f.h < size + 8.0 { f.y + (f.h - size) / 2.0 } else { f.y + f.h - size - MARGIN };
    (x, y)
}

/// Where the open panel goes: above the field if there is room, else below, aligned to
/// the field's right edge, always fully on `screen`.
pub fn place_open(f: Rect, w: f64, h: f64, screen: Rect) -> (f64, f64) {
    let x = (f.x + f.w - w).clamp(screen.x + MARGIN, (screen.x + screen.w - w - MARGIN).max(screen.x + MARGIN));
    let above = f.y - h - MARGIN;
    let y = if above >= screen.y + MARGIN {
        above
    } else {
        (f.y + f.h + MARGIN).min((screen.y + screen.h - h - MARGIN).max(screen.y + MARGIN))
    };
    (x, y)
}

/// What to load into the panel, and whether the box was too long to load. A long text is
/// never cut: Insert replaces the whole box, so a cut copy would delete the rest of it.
pub fn prefill(text: String) -> (String, bool) {
    if text.chars().count() > MAX_PREFILL_CHARS { (String::new(), true) } else { (text, false) }
}

/// A field is worth a widget when it is editable text, big enough, and not a password.
pub fn usable(f: &Field) -> bool {
    !f.secure && f.rect.w >= MIN_FIELD_W && f.rect.h >= MIN_FIELD_H
}

// ── State ────────────────────────────────────────────────────────────────────

pub struct WidgetState {
    enabled: AtomicBool,
    expanded: AtomicBool,
    visible: AtomicBool,
    /// An insert is in flight: the poller leaves the window alone.
    busy: AtomicBool,
    target: Mutex<Option<Field>>,
    /// Ignore focus-loss until this instant (opening the panel briefly blurs).
    grace_until: Mutex<Instant>,
    opened_gen: AtomicU64,
    last_open: Mutex<Instant>,
    /// What the poller last saw in another app (roles and sizes only), for Settings.
    last_seen: Mutex<String>,
    /// Accessibility was granted earlier in this run and has since been removed.
    revoked: AtomicBool,
    /// What the text box held when the widget was opened. In memory only, never logged
    /// (lengths only); cleared when the widget closes.
    snapshot: Mutex<String>,
}

impl WidgetState {
    pub fn new(enabled: bool) -> Self {
        Self {
            enabled: AtomicBool::new(enabled),
            expanded: AtomicBool::new(false),
            visible: AtomicBool::new(false),
            busy: AtomicBool::new(false),
            target: Mutex::new(None),
            grace_until: Mutex::new(Instant::now()),
            opened_gen: AtomicU64::new(0),
            last_open: Mutex::new(Instant::now() - Duration::from_secs(60)),
            last_seen: Mutex::new(String::new()),
            revoked: AtomicBool::new(false),
            snapshot: Mutex::new(String::new()),
        }
    }
}

fn state(app: &AppHandle) -> tauri::State<'_, WidgetState> {
    app.state::<WidgetState>()
}

// ── Window ───────────────────────────────────────────────────────────────────

fn create_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let b = WebviewWindowBuilder::new(app, "widget", WebviewUrl::App("widget.html".into()))
        .title("EcoPrompt widget")
        .inner_size(COLLAPSED.0, COLLAPSED.1)
        .decorations(false)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible(false)
        .focused(false)
        .focusable(false)
        .accept_first_mouse(true)
        .shadow(false)
        .visible_on_all_workspaces(true);
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    let b = b.transparent(true);
    let w = b.build()?;
    os::init_window(&w);
    Ok(w)
}

/// AppKit must be driven from the main thread; the poller and commands run elsewhere.
fn on_main(w: &WebviewWindow, f: impl FnOnce(&WebviewWindow) + Send + 'static) {
    let w2 = w.clone();
    let _ = w.app_handle().run_on_main_thread(move || f(&w2));
}

fn to_pos(x: f64, y: f64) -> tauri::Position {
    if os::PHYSICAL { PhysicalPosition::new(x, y).into() } else { LogicalPosition::new(x, y).into() }
}
fn to_size(w: f64, h: f64) -> tauri::Size {
    if os::PHYSICAL { PhysicalSize::new(w, h).into() } else { LogicalSize::new(w, h).into() }
}

/// Window sizes are written in logical points. On platforms that work in physical pixels
/// (Windows) they must grow with the display scale, or the panel is cut off at 125%+.
fn size_scale(w: &WebviewWindow, p: (f64, f64)) -> f64 {
    if !os::PHYSICAL {
        return 1.0;
    }
    let mons = w.available_monitors().unwrap_or_default();
    mons.iter()
        .find(|m| {
            let (x, y) = (m.position().x as f64, m.position().y as f64);
            p.0 >= x && p.0 < x + m.size().width as f64 && p.1 >= y && p.1 < y + m.size().height as f64
        })
        .or(mons.first())
        .map(|m| m.scale_factor())
        .unwrap_or(1.0)
}

/// The monitor containing `p`, in the same units as `Rect`s (points on Mac, pixels on
/// Windows); falls back to the first monitor.
fn screen_for(w: &WebviewWindow, p: (f64, f64)) -> Rect {
    let mons = w.available_monitors().unwrap_or_default();
    let conv = |m: &tauri::Monitor| {
        let s = if os::PHYSICAL { 1.0 } else { m.scale_factor() };
        Rect { x: m.position().x as f64 / s, y: m.position().y as f64 / s, w: m.size().width as f64 / s, h: m.size().height as f64 / s }
    };
    let rects: Vec<Rect> = mons.iter().map(conv).collect();
    rects
        .iter()
        .find(|r| p.0 >= r.x && p.0 < r.x + r.w && p.1 >= r.y && p.1 < r.y + r.h)
        .or(rects.first())
        .copied()
        .unwrap_or(Rect { x: 0.0, y: 0.0, w: 1920.0, h: 1080.0 })
}

fn show_collapsed(app: &AppHandle, f: Field) {
    let Some(w) = app.get_webview_window("widget") else { return };
    let k = size_scale(&w, (f.rect.x, f.rect.y));
    let (x, y) = place_collapsed(f.rect, (COLLAPSED.0 - 12.0) * k);
    let _ = w.set_size(to_size(COLLAPSED.0 * k, COLLAPSED.1 * k));
    let _ = w.set_position(to_pos(x - 6.0 * k, y - 6.0 * k));
    let st = state(app);
    if !st.visible.swap(true, Ordering::SeqCst) {
        crate::matrix::event("orb_shown", json!({
            "fx": f.rect.x as i64, "fy": f.rect.y as i64, "fw": f.rect.w as i64, "fh": f.rect.h as i64,
            "ox": (x - 6.0) as i64, "oy": (y - 6.0) as i64,
        }));
        on_main(&w, |w| os::show(w));
    }
}

fn hide(app: &AppHandle) {
    let st = state(app);
    if st.visible.swap(false, Ordering::SeqCst) {
        crate::matrix::event("orb_hidden", json!({}));
        if let Some(w) = app.get_webview_window("widget") {
            on_main(&w, |w| os::hide(w));
        }
    }
}

#[derive(Debug, PartialEq)]
pub(crate) enum TrustChange {
    Revoked,
    Granted,
    Same,
}

/// Compares the last and current Accessibility trust. Unsigned rebuilds change the code
/// signature, which makes macOS drop the permission while the app is running.
pub(crate) fn trust_change(was: bool, now: bool) -> TrustChange {
    match (was, now) {
        (true, false) => TrustChange::Revoked,
        (false, true) => TrustChange::Granted,
        _ => TrustChange::Same,
    }
}

/// Did a paste change the field? `None` when either reading is unavailable (many apps
/// do not expose the value), in which case the paste is treated as sent but unconfirmed.
pub(crate) fn paste_landed<T: PartialEq>(before: Option<T>, after: Option<T>) -> Option<bool> {
    Some(before? != after?)
}

/// An unconfirmed paste counts as done only when macOS lets us control every app. Otherwise
/// it may have been dropped, and restoring the old clipboard would lose the user's text.
pub(crate) fn counts_as_inserted(landed: Option<bool>, limited: bool) -> bool {
    landed.unwrap_or(!limited)
}

pub(crate) fn front_app_pid() -> Option<i32> {
    os::front_pid()
}

/// Insert (paste into another app) exists on Mac and Windows only.
pub(crate) fn insert_supported() -> bool {
    cfg!(any(target_os = "macos", target_os = "windows"))
}

/// Can we paste into `pid` right now: permission granted and a text box is focused there.
pub(crate) fn can_insert_into(pid: i32) -> bool {
    insert_supported() && os::trusted() && os::probe(pid).map(|f| !f.secure && usable(&f)).unwrap_or(false)
}

/// The menu bar panel reuses the widget's window plumbing (non-activating panel on Mac).
pub(crate) fn init_panel_window(w: &WebviewWindow) {
    os::init_window(w);
}
/// Main thread only.
pub(crate) fn panel_show(w: &WebviewWindow) {
    os::show(w);
    os::focus_for_input(w);
}
/// Main thread only.
pub(crate) fn panel_hide(w: &WebviewWindow) {
    os::hide(w);
}

// ── Poller ───────────────────────────────────────────────────────────────────

/// Test hook: ECOPROMPT_WIDGET_RECT="x,y,w,h" pretends a text field is focused there.
fn debug_field() -> Option<Field> {
    let v = std::env::var("ECOPROMPT_WIDGET_RECT").ok()?;
    let n: Vec<f64> = v.split(',').filter_map(|p| p.trim().parse().ok()).collect();
    (n.len() == 4).then(|| Field { rect: Rect { x: n[0], y: n[1], w: n[2], h: n[3] }, secure: false, pid: 0 })
}

pub fn spawn(app: AppHandle) {
    std::thread::Builder::new()
        .name("widget-poller".into())
        .spawn(move || poll_loop(app))
        .ok();
}

fn poll_loop(app: AppHandle) {
    let own = std::process::id() as i64;
    let mut misses = 0u32;
    let mut last: Option<Rect> = None;
    let mut last_why = String::new();
    let mut logged_trust = false;
    let mut was_trusted = os::trusted();
    loop {
        std::thread::sleep(POLL);
        let st = state(&app);
        if !st.enabled.load(Ordering::Relaxed) || st.busy.load(Ordering::Relaxed) {
            if !st.enabled.load(Ordering::Relaxed) {
                hide(&app);
                last = None;
                std::thread::sleep(Duration::from_millis(700));
            }
            continue;
        }
        let dbg = debug_field();
        if !logged_trust {
            logged_trust = true;
            log::info!("widget: accessibility trusted = {}", os::trusted());
        }
        let trusted_now = os::trusted();
        match trust_change(was_trusted, trusted_now) {
            TrustChange::Revoked => {
                log::warn!("widget: Accessibility access was removed while running; widget is off until it is granted again");
                st.revoked.store(true, Ordering::SeqCst);
                crate::matrix::event("probe", json!({ "result": "none", "reason": "accessibility revoked" }));
                crate::toast(&app, "EcoPrompt lost its macOS permission, so the widget is off. Allow it again in Settings.", false);
            }
            TrustChange::Granted => st.revoked.store(false, Ordering::SeqCst),
            TrustChange::Same => {}
        }
        was_trusted = trusted_now;
        if dbg.is_none() && !trusted_now {
            hide(&app);
            last = None;
            std::thread::sleep(Duration::from_millis(900));
            continue;
        }
        if st.expanded.load(Ordering::Relaxed) {
            // Position is frozen while the panel is open. If the panel is no longer the
            // key window (the user clicked another app or window), close it.
            if dbg.is_none() && Instant::now() > *st.grace_until.lock().unwrap() && !panel_is_key(&app) {
                collapse(&app);
            }
            continue;
        }
        let found = match dbg {
            Some(f) => Some(f),
            None => match os::front_pid() {
                Some(pid) if pid as i64 == own => {
                    // The user went to EcoPrompt itself: no widget over our own windows.
                    hide(&app);
                    last = None;
                    continue;
                }
                Some(pid) => match os::probe(pid) {
                    Ok(f) => {
                        if last_why != "ok" {
                            log::debug!("widget: text field found ({}x{})", f.rect.w as i64, f.rect.h as i64);
                            crate::matrix::event("probe", json!({
                                "app": os::app_name(pid), "result": "found", "secure": f.secure, "usable": usable(&f),
                                "x": f.rect.x as i64, "y": f.rect.y as i64, "w": f.rect.w as i64, "h": f.rect.h as i64,
                            }));
                            last_why = "ok".into();
                            *st.last_seen.lock().unwrap() = format!("text field found ({}x{})", f.rect.w as i64, f.rect.h as i64);
                        }
                        Some(f)
                    }
                    Err(why) => {
                        if last_why != why {
                            *st.last_seen.lock().unwrap() = why.clone();
                            log::debug!("widget: {}", crate::matrix::log_reason(&why));
                            crate::matrix::event("probe", json!({ "result": "none", "reason": crate::matrix::scrub_reason(&why) }));
                            last_why = why;
                        }
                        None
                    }
                },
                None => None,
            },
        };
        match found.filter(usable) {
            Some(f) => {
                misses = 0;
                *st.target.lock().unwrap() = Some(f);
                if last != Some(f.rect) || !st.visible.load(Ordering::Relaxed) {
                    show_collapsed(&app, f);
                    last = Some(f.rect);
                    // Test hook (only with ECOPROMPT_WIDGET_RECT): open the panel by itself
                    // after ECOPROMPT_WIDGET_AUTOOPEN seconds.
                    if let (Some(_), Some(secs)) = (dbg, std::env::var("ECOPROMPT_WIDGET_AUTOOPEN").ok().and_then(|v| v.parse::<u64>().ok())) {
                        let a = app.clone();
                        std::thread::spawn(move || {
                            std::thread::sleep(Duration::from_secs(secs));
                            widget_expand(a);
                        });
                    }
                }
            }
            None => {
                misses += 1;
                if misses >= MISS_LIMIT {
                    hide(&app);
                    last = None;
                }
            }
        }
    }
}

pub fn init(app: &AppHandle, enabled: bool) -> tauri::Result<()> {
    app.manage(WidgetState::new(enabled));
    create_window(app)?;
    spawn(app.clone());
    Ok(())
}

/// True while the widget panel is open or just was. Opening it activates the app, which
/// macOS reports as a "reopen"; that must not also pop up the main window.
pub fn engaged(app: &AppHandle) -> bool {
    let Some(st) = app.try_state::<WidgetState>() else { return false };
    st.expanded.load(Ordering::Relaxed)
        || st.busy.load(Ordering::Relaxed)
        || st.last_open.lock().unwrap().elapsed() < Duration::from_secs(3)
}

/// Called from the window-event hook when the widget window loses focus.
pub fn on_blur(app: &AppHandle) {
    let st = state(app);
    if st.expanded.load(Ordering::Relaxed)
        && !st.busy.load(Ordering::Relaxed)
        && Instant::now() > *st.grace_until.lock().unwrap()
    {
        collapse(app);
    }
}

// ── Open / close ─────────────────────────────────────────────────────────────

fn collapse(app: &AppHandle) {
    let st = state(app);
    st.expanded.store(false, Ordering::SeqCst);
    st.snapshot.lock().unwrap().clear();
    let Some(w) = app.get_webview_window("widget") else { return };
    on_main(&w, |w| os::release_focus(w));
    let _ = app.emit_to("widget", "widget-close", ());
    // Hide and re-show: this hands keyboard focus back to the app being typed in.
    if st.visible.swap(false, Ordering::SeqCst) {
        on_main(&w, |w| os::hide(w));
    }
    let target = *st.target.lock().unwrap();
    match target {
        Some(f) if st.enabled.load(Ordering::Relaxed) => show_collapsed(app, f),
        _ => {}
    }
}

fn panel_is_key(app: &AppHandle) -> bool {
    let Some(w) = app.get_webview_window("widget") else { return false };
    let (tx, rx) = std::sync::mpsc::channel();
    on_main(&w, move |w| { let _ = tx.send(os::is_key(w)); });
    rx.recv_timeout(Duration::from_millis(300)).unwrap_or(true)
}

#[tauri::command]
pub fn widget_expand(app: AppHandle) {
    let st = state(&app);
    let Some(w) = app.get_webview_window("widget") else { return };
    let Some(f) = *st.target.lock().unwrap() else { return };
    // Read the field's text now, before our own window takes focus.
    let text = (f.pid != 0).then(|| os::field_text(f.pid as i32)).flatten().unwrap_or_default();
    let (text, too_long) = prefill(text);
    *st.snapshot.lock().unwrap() = text.clone();
    log::info!("widget opened (prefill {} chars)", text.chars().count());
    crate::matrix::event("open", json!({ "prefill_chars": text.chars().count() }));

    st.expanded.store(true, Ordering::SeqCst);
    st.opened_gen.fetch_add(1, Ordering::SeqCst);
    *st.last_open.lock().unwrap() = Instant::now();
    *st.grace_until.lock().unwrap() = Instant::now() + Duration::from_millis(700);
    let scr = screen_for(&w, (f.rect.x, f.rect.y));
    let k = size_scale(&w, (f.rect.x, f.rect.y));
    let (x, y) = place_open(f.rect, (OPEN.0 - 24.0) * k, (OPEN.1 - 24.0) * k, scr);
    let _ = w.set_size(to_size(OPEN.0 * k, OPEN.1 * k));
    let _ = w.set_position(to_pos(x - 12.0 * k, y - 12.0 * k));
    let first = !st.visible.swap(true, Ordering::SeqCst);
    on_main(&w, move |w| {
        if first { os::show(w); }
        os::focus_for_input(w);
    });
    let _ = app.emit_to("widget", "widget-open", json!({ "text": text, "tooLong": too_long }));
}

/// The text the box held when the widget opened, for the "add text from my text box and
/// optimize" button. Empty when the app does not let us read its text box.
#[tauri::command]
pub fn widget_field_text(app: AppHandle) -> String {
    let text = state(&app).snapshot.lock().unwrap().clone();
    log::info!("widget: text box text requested ({} chars)", text.chars().count());
    text
}

#[tauri::command]
pub fn widget_collapse(app: AppHandle) {
    collapse(&app);
}

/// Put `text` into the field the widget was opened from. Falls back to leaving it on
/// the clipboard when the target can't be reached. Returns "inserted" or "copied".
#[tauri::command]
pub async fn widget_insert(app: AppHandle, text: String, replace: bool) -> Result<String, String> {
    let st = state(&app);
    let target = (*st.target.lock().unwrap()).ok_or("The text box is gone.")?;
    insert_into(&app, target.pid, text, replace, "widget").await
}

/// Shared by the floating widget and the menu bar panel: clipboard + re-activate the
/// target app + paste + restore the clipboard. If the paste cannot be confirmed the text
/// stays on the clipboard and the result is "copied".
pub(crate) async fn insert_into(app: &AppHandle, pid: i64, text: String, replace: bool, _source: &'static str) -> Result<String, String> {
    let st = state(app);
    let target = Field { rect: Rect { x: 0.0, y: 0.0, w: 0.0, h: 0.0 }, secure: false, pid };
    st.busy.store(true, Ordering::SeqCst);
    let text_chars = text.chars().count();
    log::info!("widget insert ({text_chars} chars, replace={replace})");

    let previous = app.clipboard().read_text().ok();
    let prev_len = previous.as_ref().map(|p| p.chars().count());
    let prev_hash = if crate::matrix::enabled() { previous.as_ref().map(|p| fingerprint(p)) } else { None };
    // macOS 27.3+: with only some apps allowed, key presses can be dropped without an error.
    let limited = !os::trusted_everywhere();
    if let Err(e) = app.clipboard().write_text(text.clone()) {
        st.busy.store(false, Ordering::SeqCst);
        log::warn!("widget insert: clipboard write failed: {e}");
        return Err("Couldn't use the clipboard.".into());
    }
    // Close the panel completely so the keyboard goes back to the target before pasting.
    st.expanded.store(false, Ordering::SeqCst);
    st.snapshot.lock().unwrap().clear();
    let _ = app.emit_to("widget", "widget-close", ());
    hide(app);
    std::thread::sleep(Duration::from_millis(120));

    let app2 = app.clone();
    let outcome_restored = tauri::async_runtime::spawn_blocking(move || {
        let already = os::front_pid() == Some(target.pid as i32);
        let ok = target.pid != 0 && (already || (os::activate(target.pid as i32) && wait_front(target.pid as i32)));
        let before = if ok { os::field_text(target.pid as i32).map(|t| fingerprint(&t)) } else { None };
        let ok = ok && {
            std::thread::sleep(Duration::from_millis(90));
            // Try writing the field directly first; paste only if that provably did nothing.
            let written = limited && os::write_field(target.pid as i32, &text, replace) && {
                std::thread::sleep(Duration::from_millis(180));
                let now = os::field_text(target.pid as i32).map(|t| fingerprint(&t));
                paste_landed(before, now) == Some(true)
            };
            written || os::send_paste(replace)
        };
        // Confirm the paste changed the field when the app lets us read it (in-memory
        // compare only). If it provably did not, keep the optimized text on the clipboard
        // and report "copied" instead of restoring the old clipboard over it.
        let ok = ok && {
            std::thread::sleep(Duration::from_millis(180));
            let after = os::field_text(target.pid as i32).map(|t| fingerprint(&t));
            let landed = paste_landed(before, after);
            if landed == Some(false) {
                log::info!("widget insert: field did not change after paste; leaving text on the clipboard");
            }
            counts_as_inserted(landed, limited)
        };
        let mut restored: Option<bool> = None;
        if ok {
            std::thread::sleep(CLIPBOARD_RESTORE);
            if let Some(prev) = previous {
                let _ = app2.clipboard().write_text(prev);
                if let Some(h) = prev_hash {
                    // Dev trace only: compare in memory, log just the yes/no.
                    std::thread::sleep(Duration::from_millis(60));
                    restored = Some(app2.clipboard().read_text().ok().map(|c| fingerprint(&c)) == Some(h));
                }
            }
        }
        (ok, restored)
    })
    .await
    .unwrap_or((false, None));
    let (outcome, restored) = outcome_restored;
    crate::matrix::event("insert", json!({
        "chars": text_chars, "replace": replace,
        "outcome": if outcome { "inserted" } else { "copied" },
        "prev_clipboard_chars": prev_len, "clipboard_restored": restored,
        "front_was_target": os::front_pid() == Some(target.pid as i32),
    }));
    st.busy.store(false, Ordering::SeqCst);
    if outcome {
        Ok("inserted".into())
    } else {
        log::info!("widget insert fell back to clipboard");
        crate::toast(app, "Optimized text copied. Paste it with the usual shortcut.", false);
        Ok("copied".into())
    }
}

/// In-memory equality check for the dev trace; the value itself is never logged.
fn fingerprint(s: &str) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    s.hash(&mut h);
    h.finish()
}

fn wait_front(pid: i32) -> bool {
    for _ in 0..12 {
        if os::front_pid() == Some(pid) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    false
}

// ── Settings-facing commands ─────────────────────────────────────────────────

#[derive(Serialize)]
pub struct Status {
    enabled: bool,
    trusted: bool,
    supported: bool,
    last_seen: String,
    revoked: bool,
    /// Running as an installed app. False under `tauri dev`, where macOS gives the
    /// permission to the app that started us (Terminal, VS Code), not to EcoPrompt.
    bundled: bool,
    /// False when the user allowed only some apps (macOS 27.3+).
    everywhere: bool,
    /// What this macOS calls the list in Privacy & Security that EcoPrompt has to be in.
    pane: &'static str,
    /// macOS 27.3+: the user adds the app to the list by hand and picks which apps it may use.
    add_by_hand: bool,
}

/// The name of the settings list by macOS version, and whether apps are added by hand.
pub(crate) fn permission_pane(version: &str) -> (&'static str, bool) {
    let mut n = version.split('.').map(|p| p.parse::<u32>().unwrap_or(0));
    let v = (n.next().unwrap_or(0), n.next().unwrap_or(0));
    if v >= (27, 3) {
        ("System & App Protection Override", true)
    } else if v >= (27, 0) {
        ("Device Control and Data Access", false)
    } else {
        ("Accessibility", false)
    }
}

/// Is this program inside a Mac .app bundle?
pub(crate) fn in_app_bundle(exe: &std::path::Path) -> bool {
    exe.to_string_lossy().contains(".app/Contents/MacOS/")
}

fn bundled() -> bool {
    !cfg!(target_os = "macos") || std::env::current_exe().map(|p| in_app_bundle(&p)).unwrap_or(true)
}

#[tauri::command]
pub fn widget_status(app: AppHandle) -> Status {
    let (pane, add_by_hand) = permission_pane(&os::os_version());
    Status {
        enabled: state(&app).enabled.load(Ordering::Relaxed),
        trusted: os::trusted(),
        supported: cfg!(any(target_os = "macos", target_os = "windows")),
        last_seen: state(&app).last_seen.lock().unwrap().clone(),
        revoked: state(&app).revoked.load(Ordering::Relaxed),
        bundled: bundled(),
        everywhere: os::trusted_everywhere(),
        pane,
        add_by_hand,
    }
}

#[tauri::command]
pub fn set_widget_enabled(app: AppHandle, enabled: bool) -> Result<(), String> {
    let path = crate::settings_path(&app);
    let mut s = crate::settings::load(&path);
    s.widget_enabled = enabled;
    crate::settings::save(&path, &s).map_err(|e| format!("Couldn't save settings: {e}"))?;
    let st = state(&app);
    st.enabled.store(enabled, Ordering::SeqCst);
    if !enabled {
        st.expanded.store(false, Ordering::SeqCst);
        st.snapshot.lock().unwrap().clear();
        os::forget_field();
        hide(&app);
    }
    Ok(())
}

#[tauri::command]
pub fn request_accessibility(app: AppHandle) {
    // An unsigned app gets a new identity with every update, and macOS keeps the old
    // entry: its switch looks on but no longer counts. Not trusted means any entry we have
    // is off or outdated, so clear it and let macOS add a fresh one. Not under `tauri dev`:
    // that would clear the installed app's entry instead. Not on macOS 27.3+ either: there
    // macOS does not add the app back by itself, so the user would lose their choices.
    let (_, add_by_hand) = permission_pane(&os::os_version());
    if bundled() && !add_by_hand && !os::trusted() {
        os::clear_stale_permission(&app.config().identifier);
    }
    os::request_permission();
    if add_by_hand {
        os::open_settings();
    }
}

#[tauri::command]
pub fn open_accessibility_settings() {
    os::open_settings();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn permission_list_name_follows_the_macos_version() {
        assert_eq!(permission_pane("15.8"), ("Accessibility", false));
        assert_eq!(permission_pane("26.4.1"), ("Accessibility", false));
        assert_eq!(permission_pane("27.0"), ("Device Control and Data Access", false));
        assert_eq!(permission_pane("27.2.1"), ("Device Control and Data Access", false));
        assert_eq!(permission_pane("27.3"), ("System & App Protection Override", true));
        assert_eq!(permission_pane("27.4"), ("System & App Protection Override", true));
        assert_eq!(permission_pane("28.0"), ("System & App Protection Override", true));
        assert_eq!(permission_pane(""), ("Accessibility", false));
    }

    #[test]
    fn an_unconfirmed_paste_only_counts_with_access_to_every_app() {
        assert!(counts_as_inserted(Some(true), true));
        assert!(!counts_as_inserted(Some(false), false));
        assert!(counts_as_inserted(None, false));
        assert!(!counts_as_inserted(None, true));
    }

    #[test]
    fn only_an_app_bundle_counts_as_installed() {
        let is = |p: &str| in_app_bundle(std::path::Path::new(p));
        assert!(is("/Applications/EcoPrompt.app/Contents/MacOS/EcoPrompt"));
        assert!(!is("/Users/me/ecoprompt/desktop/src-tauri/target/debug/EcoPrompt"));
    }

    const SCREEN: Rect = Rect { x: 0.0, y: 0.0, w: 1440.0, h: 900.0 };

    fn r(x: f64, y: f64, w: f64, h: f64) -> Rect {
        Rect { x, y, w, h }
    }

    #[test]
    fn trust_change_detects_revoke_and_grant() {
        assert_eq!(trust_change(true, false), TrustChange::Revoked);
        assert_eq!(trust_change(false, true), TrustChange::Granted);
        assert_eq!(trust_change(true, true), TrustChange::Same);
        assert_eq!(trust_change(false, false), TrustChange::Same);
    }

    #[test]
    fn paste_confirmation_only_fails_on_a_provably_unchanged_field() {
        assert_eq!(paste_landed(Some(1u64), Some(2u64)), Some(true));
        assert_eq!(paste_landed(Some(7u64), Some(7u64)), Some(false));
        assert_eq!(paste_landed(None, Some(7u64)), None);
        assert_eq!(paste_landed(Some(7u64), None), None);
    }

    #[test]
    fn a_long_box_is_not_cut_because_insert_replaces_all_of_it() {
        assert_eq!(prefill("hello".into()), ("hello".to_string(), false));
        let max = "é".repeat(MAX_PREFILL_CHARS);
        assert_eq!(prefill(max.clone()), (max, false));
        assert_eq!(prefill("a".repeat(MAX_PREFILL_CHARS + 1)), (String::new(), true));
    }

    #[test]
    fn collapsed_sits_in_bottom_right_corner_of_a_tall_field() {
        let (x, y) = place_collapsed(r(100.0, 500.0, 600.0, 120.0), 36.0);
        assert_eq!((x, y), (100.0 + 600.0 - 36.0 - MARGIN, 500.0 + 120.0 - 36.0 - MARGIN));
    }

    #[test]
    fn collapsed_centers_vertically_on_a_one_line_field() {
        let (_, y) = place_collapsed(r(100.0, 500.0, 600.0, 30.0), 36.0);
        assert_eq!(y, 500.0 + (30.0 - 36.0) / 2.0);
    }

    #[test]
    fn open_panel_goes_above_when_there_is_room() {
        let (x, y) = place_open(r(300.0, 700.0, 600.0, 60.0), 380.0, 384.0, SCREEN);
        assert_eq!(x, 300.0 + 600.0 - 380.0);
        assert_eq!(y, 700.0 - 384.0 - MARGIN);
    }

    #[test]
    fn open_panel_goes_below_when_field_is_near_the_top() {
        let (_, y) = place_open(r(300.0, 100.0, 600.0, 60.0), 380.0, 384.0, SCREEN);
        assert_eq!(y, 100.0 + 60.0 + MARGIN);
    }

    #[test]
    fn open_panel_is_clamped_inside_the_screen() {
        let (x, y) = place_open(r(10.0, 800.0, 200.0, 60.0), 380.0, 384.0, SCREEN);
        assert!(x >= MARGIN);
        let (x2, y2) = place_open(r(1300.0, 50.0, 400.0, 40.0), 380.0, 700.0, SCREEN);
        assert!(x2 + 380.0 <= SCREEN.w - MARGIN + 0.001);
        assert!(y2 + 700.0 <= SCREEN.h || y2 >= MARGIN); // never off the top; bottom overflow only if the panel is taller than the screen
        let _ = y;
    }

    #[test]
    fn password_fields_and_tiny_fields_get_no_widget() {
        let ok = Field { rect: r(0.0, 0.0, 400.0, 40.0), secure: false, pid: 1 };
        assert!(usable(&ok));
        assert!(!usable(&Field { secure: true, ..ok }));
        assert!(!usable(&Field { rect: r(0.0, 0.0, 80.0, 40.0), ..ok }));
        assert!(!usable(&Field { rect: r(0.0, 0.0, 400.0, 10.0), ..ok }));
        // real chat boxes: Claude app prompt (792x21), ChatGPT in Chrome (517x26)
        assert!(usable(&Field { rect: r(0.0, 0.0, 792.0, 21.0), ..ok }));
        assert!(usable(&Field { rect: r(0.0, 0.0, 517.0, 26.0), ..ok }));
    }
}
