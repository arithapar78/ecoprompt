//! Menu bar / tray optimizer panel. One window, created once at startup, shown and hidden
//! (never recreated, so it opens instantly). It reuses `widget.html` + `widget.js` in
//! "tray" mode (the JS picks the mode from its window label).
//!
//! Left-click on the tray icon toggles it, directly under (Mac) or beside/above (Windows,
//! taskbar on any edge) the icon. A second global shortcut opens it near the top centre of
//! the active screen. The frontmost app's PID is recorded BEFORE the panel is shown so
//! Insert goes back to the app the user came from. All geometry is in physical pixels,
//! straight from Tauri's monitor and tray values, so no Mac-points/Windows-pixels mixing.
//!
//! Privacy: lengths and outcomes only in logs, same as the widget.

use crate::widget::{self, Rect};
use serde::Serialize;
use serde_json::json;
use std::sync::{
    Mutex,
    atomic::{AtomicBool, AtomicI64, Ordering},
};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_clipboard_manager::ClipboardExt;

/// Logical size of the panel window (the panel card has a 12 px transparent margin).
pub const SIZE: (f64, f64) = (404.0, 508.0);
const GAP: f64 = 4.0;
const EDGE: f64 = 8.0;
const TOP_OFFSET: f64 = 60.0;
/// A click on the tray icon while the panel is open first blurs (hides) the panel; the
/// click that follows must not re-open it.
const REOPEN_GUARD: Duration = Duration::from_millis(300);
/// Opening the panel briefly blurs it; ignore focus loss for this long.
const BLUR_GRACE: Duration = Duration::from_millis(500);

pub struct PanelState {
    visible: AtomicBool,
    /// PID of the app that was frontmost when the panel opened (0 = none / EcoPrompt itself).
    target_pid: AtomicI64,
    shown_at: Mutex<Instant>,
    hidden_at: Mutex<Instant>,
    source: Mutex<&'static str>,
}

impl PanelState {
    pub fn new() -> Self {
        let long_ago = Instant::now() - Duration::from_secs(3600);
        Self {
            visible: AtomicBool::new(false),
            target_pid: AtomicI64::new(0),
            shown_at: Mutex::new(long_ago),
            hidden_at: Mutex::new(long_ago),
            source: Mutex::new("menubar"),
        }
    }
}

// ── Geometry (pure, unit tested) ─────────────────────────────────────────────

#[derive(Debug, PartialEq, Clone, Copy)]
pub enum Edge {
    Top,
    Bottom,
    Left,
    Right,
}

/// Which edge of the work area the tray icon sits on or nearest to. The Mac menu bar is
/// above the work area (Top); a Windows taskbar is outside it on any edge.
pub fn nearest_edge(icon: Rect, work: Rect) -> Edge {
    let (cx, cy) = (icon.x + icon.w / 2.0, icon.y + icon.h / 2.0);
    let d = [
        (Edge::Top, cy - work.y),
        (Edge::Bottom, work.y + work.h - cy),
        (Edge::Left, cx - work.x),
        (Edge::Right, work.x + work.w - cx),
    ];
    // Smallest signed distance wins: negative means the icon is outside the work area on
    // that side, which is where its bar is.
    d.iter().min_by(|a, b| a.1.partial_cmp(&b.1).unwrap()).map(|x| x.0).unwrap_or(Edge::Top)
}

fn clamp(v: f64, lo: f64, hi: f64) -> f64 {
    if hi < lo { lo } else { v.max(lo).min(hi) }
}

/// Top-left of a `w` x `h` panel next to the tray icon, kept inside `work`.
pub fn place_at_icon(icon: Rect, w: f64, h: f64, work: Rect) -> (f64, f64) {
    let (cx, cy) = (icon.x + icon.w / 2.0, icon.y + icon.h / 2.0);
    let (x, y) = match nearest_edge(icon, work) {
        Edge::Top => (cx - w / 2.0, (icon.y + icon.h + GAP).max(work.y)),
        Edge::Bottom => (cx - w / 2.0, (icon.y - h - GAP).min(work.y + work.h - h)),
        Edge::Left => ((icon.x + icon.w + GAP).max(work.x), cy - h / 2.0),
        Edge::Right => ((icon.x - w - GAP).min(work.x + work.w - w), cy - h / 2.0),
    };
    // Along the bar keep a margin from the screen edge; across it stay adjacent to the bar.
    let (mx, my) = match nearest_edge(icon, work) {
        Edge::Top | Edge::Bottom => (EDGE, 0.0),
        Edge::Left | Edge::Right => (0.0, EDGE),
    };
    (
        clamp(x, work.x + mx, work.x + work.w - w - mx),
        clamp(y, work.y + my, work.y + work.h - h - my),
    )
}

/// Hotkey placement: horizontally centred, near the top of the work area.
pub fn place_top_center(work: Rect, w: f64, h: f64, scale: f64) -> (f64, f64) {
    (
        clamp(work.x + (work.w - w) / 2.0, work.x, work.x + work.w - w),
        clamp(work.y + TOP_OFFSET * scale, work.y, work.y + work.h - h),
    )
}

/// Tray click should open the panel unless it is open, or it was just closed by the blur
/// that this very click caused.
pub fn toggle_wants_open(visible: bool, since_hidden: Duration) -> bool {
    !visible && since_hidden > REOPEN_GUARD
}

/// Ignore a focus loss right after opening.
pub fn blur_should_hide(visible: bool, since_shown: Duration) -> bool {
    visible && since_shown > BLUR_GRACE
}

// ── Window ───────────────────────────────────────────────────────────────────

pub fn create(app: &AppHandle) -> tauri::Result<()> {
    let b = WebviewWindowBuilder::new(app, "panel", WebviewUrl::App("widget.html".into()))
        .title("EcoPrompt")
        .inner_size(SIZE.0, SIZE.1)
        .decorations(false)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible(false)
        .focused(false)
        .accept_first_mouse(true)
        .shadow(false)
        .visible_on_all_workspaces(true);
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    let b = b.transparent(true);
    #[cfg(target_os = "macos")]
    let b = b.focusable(false);
    let w = b.build()?;
    widget::init_panel_window(&w);
    app.manage(PanelState::new());
    Ok(())
}

fn work_rect_for(app: &AppHandle, p: (f64, f64)) -> (Rect, f64) {
    let mons = app.available_monitors().unwrap_or_default();
    let conv = |m: &tauri::Monitor| {
        let wa = m.work_area();
        (
            Rect { x: wa.position.x as f64, y: wa.position.y as f64, w: wa.size.width as f64, h: wa.size.height as f64 },
            m.scale_factor(),
        )
    };
    let full = |m: &tauri::Monitor| (m.position().x as f64, m.position().y as f64, m.size().width as f64, m.size().height as f64);
    mons.iter()
        .find(|m| {
            let (x, y, w, h) = full(m);
            p.0 >= x && p.0 < x + w && p.1 >= y && p.1 < y + h
        })
        .or(mons.first())
        .map(conv)
        .unwrap_or((Rect { x: 0.0, y: 0.0, w: 1920.0, h: 1080.0 }, 1.0))
}

fn rect_from_tauri(r: &tauri::Rect, scale: f64) -> Rect {
    let p = r.position.to_physical::<f64>(scale);
    let s = r.size.to_physical::<f64>(scale);
    Rect { x: p.x, y: p.y, w: s.width, h: s.height }
}

fn is_visible(app: &AppHandle) -> bool {
    app.state::<PanelState>().visible.load(Ordering::SeqCst)
}

/// Tray left-click.
pub fn toggle_at_icon(app: &AppHandle, icon: &tauri::Rect, click: (f64, f64)) {
    let st = app.state::<PanelState>();
    let since = st.hidden_at.lock().unwrap().elapsed();
    if !toggle_wants_open(is_visible(app), since) {
        if is_visible(app) {
            hide(app);
        }
        return;
    }
    let (work, scale) = work_rect_for(app, click);
    let icon = rect_from_tauri(icon, scale);
    let (w, h) = (SIZE.0 * scale, SIZE.1 * scale);
    show(app, place_at_icon(icon, w, h, work), "menubar");
}

/// Global shortcut.
pub fn toggle_hotkey(app: &AppHandle) {
    if is_visible(app) {
        hide(app);
        return;
    }
    let cursor = app.cursor_position().map(|p| (p.x, p.y)).unwrap_or((0.0, 0.0));
    let (work, scale) = work_rect_for(app, cursor);
    let (w, h) = (SIZE.0 * scale, SIZE.1 * scale);
    show(app, place_top_center(work, w, h, scale), "hotkey");
}

fn show(app: &AppHandle, pos: (f64, f64), source: &'static str) {
    let Some(win) = app.get_webview_window("panel") else { return };
    let st = app.state::<PanelState>();
    // Record the target BEFORE anything of ours is shown.
    let pid = widget::front_app_pid().filter(|p| *p as u32 != std::process::id()).unwrap_or(0);
    st.target_pid.store(pid as i64, Ordering::SeqCst);
    *st.source.lock().unwrap() = source;
    *st.shown_at.lock().unwrap() = Instant::now();
    st.visible.store(true, Ordering::SeqCst);
    let scale = win.scale_factor().unwrap_or(1.0);
    let _ = win.set_size(PhysicalSize::new((SIZE.0 * scale).round() as u32, (SIZE.1 * scale).round() as u32));
    let _ = win.set_position(PhysicalPosition::new(pos.0.round() as i32, pos.1.round() as i32));
    log::info!("panel opened via {source} (target app known: {})", pid != 0);
    crate::matrix::event("panel_open", json!({ "outcome": source, "usable": pid != 0 }));
    let _ = app.emit_to("panel", "panel-open", json!({ "insert": widget::insert_supported() }));
    let a = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(w) = a.get_webview_window("panel") {
            widget::panel_show(&w);
        }
    });
}

pub fn hide(app: &AppHandle) {
    let Some(win) = app.get_webview_window("panel") else { return };
    let st = app.state::<PanelState>();
    if !st.visible.swap(false, Ordering::SeqCst) {
        return;
    }
    *st.hidden_at.lock().unwrap() = Instant::now();
    let _ = app.emit_to("panel", "panel-close", ());
    let a = win.clone();
    let _ = app.run_on_main_thread(move || widget::panel_hide(&a));
}

/// Window focus lost (clicked elsewhere).
pub fn on_blur(app: &AppHandle) {
    let Some(st) = app.try_state::<PanelState>() else { return };
    let since = st.shown_at.lock().unwrap().elapsed();
    if blur_should_hide(st.visible.load(Ordering::SeqCst), since) {
        hide(app);
    }
}

// ── Commands ─────────────────────────────────────────────────────────────────

#[derive(Serialize)]
pub struct PanelInfo {
    insert: bool,
}

#[tauri::command]
pub fn panel_info() -> PanelInfo {
    PanelInfo { insert: widget::insert_supported() }
}

#[tauri::command]
pub fn panel_hide(app: AppHandle) {
    hide(&app);
}

/// Insert into the app that was in front when the panel opened, or copy when that is not
/// possible (no Accessibility, no known app, no focused text box).
#[tauri::command]
pub async fn panel_insert(app: AppHandle, text: String, replace: bool) -> Result<String, String> {
    let st = app.state::<PanelState>();
    let pid = st.target_pid.load(Ordering::SeqCst);
    hide(&app);
    if pid != 0 && widget::can_insert_into(pid as i32) {
        return widget::insert_into(&app, pid, text, replace, "menubar").await;
    }
    let chars = text.chars().count();
    app.clipboard().write_text(text).map_err(|_| "Couldn't use the clipboard.".to_string())?;
    log::info!("panel insert fell back to copy ({chars} chars)");
    crate::matrix::event("insert", json!({ "chars": chars, "replace": replace, "outcome": "copied" }));
    crate::toast(&app, "Copied. Paste where you want it.", false);
    Ok("copied".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn r(x: f64, y: f64, w: f64, h: f64) -> Rect { Rect { x, y, w, h } }
    const W: f64 = 404.0;
    const H: f64 = 508.0;

    #[test]
    fn mac_menu_bar_icon_puts_panel_directly_below_centered() {
        // 1440x900 screen, 24 px menu bar above the work area
        let work = r(0.0, 24.0, 1440.0, 876.0);
        let icon = r(1000.0, 0.0, 28.0, 24.0);
        let (x, y) = place_at_icon(icon, W, H, work);
        assert_eq!(nearest_edge(icon, work), Edge::Top);
        assert_eq!(y, 28.0);
        assert_eq!(x + W / 2.0, 1014.0);
    }

    #[test]
    fn icon_at_the_far_right_clamps_inside_the_screen() {
        let work = r(0.0, 24.0, 1440.0, 876.0);
        let (x, _) = place_at_icon(r(1420.0, 0.0, 20.0, 24.0), W, H, work);
        assert_eq!(x, 1440.0 - W - EDGE);
    }

    #[test]
    fn windows_bottom_taskbar_puts_panel_above_the_icon() {
        // 1920x1080 with a 48 px taskbar: work area ends at 1032, tray icon inside the bar
        let work = r(0.0, 0.0, 1920.0, 1032.0);
        let icon = r(1700.0, 1040.0, 24.0, 32.0);
        let (x, y) = place_at_icon(icon, W, H, work);
        assert_eq!(nearest_edge(icon, work), Edge::Bottom);
        assert_eq!(y, 1032.0 - H); // above the bar, flush with the work area bottom
        assert!(x >= EDGE && x + W <= 1920.0 - EDGE);
    }

    #[test]
    fn windows_top_taskbar_puts_panel_below() {
        let work = r(0.0, 48.0, 1920.0, 1032.0);
        let icon = r(1700.0, 8.0, 24.0, 32.0);
        let (_, y) = place_at_icon(icon, W, H, work);
        assert_eq!(nearest_edge(icon, work), Edge::Top);
        assert_eq!(y, 48.0); // icon bottom + gap is 44, which is under the bar, so start at the work area top
    }

    #[test]
    fn windows_left_taskbar_puts_panel_to_the_right_centered_on_icon() {
        let work = r(60.0, 0.0, 1860.0, 1080.0);
        let icon = r(20.0, 1000.0, 24.0, 32.0);
        let (x, y) = place_at_icon(icon, W, H, work);
        assert_eq!(nearest_edge(icon, work), Edge::Left);
        assert_eq!(x, 60.0);
        assert_eq!(y, 1080.0 - H - EDGE); // clamped: icon is near the bottom
    }

    #[test]
    fn windows_right_taskbar_puts_panel_to_the_left() {
        let work = r(0.0, 0.0, 1860.0, 1080.0);
        let icon = r(1880.0, 500.0, 24.0, 32.0);
        let (x, y) = place_at_icon(icon, W, H, work);
        assert_eq!(nearest_edge(icon, work), Edge::Right);
        assert_eq!(x, 1860.0 - W);
        assert_eq!(y, 516.0 - H / 2.0);
    }

    #[test]
    fn second_monitor_with_negative_origin_stays_on_that_monitor() {
        let work = r(-1920.0, 24.0, 1920.0, 1056.0);
        let icon = r(-100.0, 0.0, 28.0, 24.0);
        let (x, y) = place_at_icon(icon, W, H, work);
        assert!(x >= -1920.0 + EDGE && x + W <= -EDGE + 0.001);
        assert_eq!(y, 28.0);
    }

    #[test]
    fn hotkey_panel_is_centered_near_the_top_and_scaled() {
        let work = r(0.0, 48.0, 2880.0, 1752.0);
        let (x, y) = place_top_center(work, W * 2.0, H * 2.0, 2.0);
        assert_eq!(x, (2880.0 - W * 2.0) / 2.0);
        assert_eq!(y, 48.0 + 120.0);
    }

    #[test]
    fn hotkey_panel_never_leaves_a_tiny_screen() {
        let work = r(0.0, 0.0, 800.0, 460.0);
        let (_, y) = place_top_center(work, W, H, 1.0);
        assert_eq!(y, 0.0); // 460 - 508, kept on screen
    }

    #[test]
    fn tray_click_toggles_but_not_straight_after_a_blur_close() {
        assert!(toggle_wants_open(false, Duration::from_secs(5)));
        assert!(!toggle_wants_open(true, Duration::from_secs(5)));
        assert!(!toggle_wants_open(false, Duration::from_millis(100)));
    }

    #[test]
    fn blur_right_after_opening_is_ignored() {
        assert!(!blur_should_hide(true, Duration::from_millis(100)));
        assert!(blur_should_hide(true, Duration::from_secs(2)));
        assert!(!blur_should_hide(false, Duration::from_secs(2)));
    }
}
