mod ai_apps;
mod battery;
mod energy_model;
mod fsutil;
mod history;
mod matrix;
mod monitor;
mod panel;
mod quick;
mod settings;
mod telemetry;
mod widget;

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::json;
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, PhysicalPosition, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_autostart::ManagerExt as _;
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

const TOAST_MS: u64 = 6_000;
/// If the webview doesn't answer a quick-optimize request in this long, give up.
const OPTIMIZER_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Default)]
struct AppState {
    undo: Mutex<quick::UndoSlot>,
    /// (request id, original text) of the quick-optimize awaiting the webview.
    pending: Mutex<Option<(u64, String)>>,
    next_id: AtomicU64,
    toast_gen: AtomicU64,
    /// The "still running in the menu bar" hint is shown once per session.
    close_hint_shown: AtomicBool,
    shortcut: Mutex<String>,
    panel_shortcut: Mutex<String>,
}

// ── Windows ──────────────────────────────────────────────────────────────────

fn show_main(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn hide_dock_wanted(app: &AppHandle) -> bool {
    cfg!(target_os = "macos") && settings::load(&settings_path(app)).hide_dock_when_closed
}

fn hide_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.hide();
    }
    // By default the Dock icon stays, so the app is always reachable (a crowded menu
    // bar can hide the tray icon behind the notch). Opt-in: hide it while only the
    // tray is visible.
    #[cfg(target_os = "macos")]
    if hide_dock_wanted(app) {
        let _ = app.set_activation_policy(tauri::ActivationPolicy::Accessory);
    }
}

fn create_toast_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    WebviewWindowBuilder::new(app, "toast", WebviewUrl::App("toast.html".into()))
        .title("EcoPrompt toast")
        .inner_size(340.0, 84.0)
        .decorations(false)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible(false)
        .focused(false)
        .focusable(false)
        .shadow(true)
        .build()
}

/// The Share / No thanks card: a sticky toast (stays until the user chooses).
pub(crate) fn consent_card(app: &AppHandle) {
    let Some(w) = app.get_webview_window("toast") else { return };
    let _ = app.emit_to("toast", "toast", json!({
        "message": "Share anonymous token-savings counts? Only numbers, never your text.",
        "undo": false,
        "consent": true,
    }));
    if let Ok(Some(m)) = w.primary_monitor() {
        let scale = m.scale_factor();
        let _ = w.set_size(tauri::PhysicalSize::new((340.0 * scale) as u32, (128.0 * scale) as u32));
        let x = m.position().x + m.size().width as i32 - ((340.0 + 16.0) * scale) as i32;
        let y = m.position().y + (40.0 * scale) as i32;
        let _ = w.set_position(PhysicalPosition::new(x, y));
    }
    // A newer generation keeps earlier auto-hide timers from closing it.
    app.state::<AppState>().toast_gen.fetch_add(1, Ordering::SeqCst);
    let _ = w.show();
}

pub(crate) fn hide_toast(app: &AppHandle) {
    app.state::<AppState>().toast_gen.fetch_add(1, Ordering::SeqCst);
    if let Some(w) = app.get_webview_window("toast") {
        let _ = w.hide();
        let _ = w.set_size(tauri::PhysicalSize::new((340.0 * w.scale_factor().unwrap_or(1.0)) as u32, (84.0 * w.scale_factor().unwrap_or(1.0)) as u32));
    }
}

/// Show a small toast near the top-right of the primary monitor.
pub(crate) fn toast(app: &AppHandle, message: &str, undo: bool) {
    let Some(w) = app.get_webview_window("toast") else {
        log::warn!("toast window missing; message dropped");
        return;
    };
    let _ = app.emit_to("toast", "toast", json!({ "message": message, "undo": undo, "consent": false }));
    if let Ok(Some(m)) = w.primary_monitor() {
        let scale = m.scale_factor();
        let _ = w.set_size(tauri::PhysicalSize::new((340.0 * scale) as u32, (84.0 * scale) as u32));
        let (mx, my) = (m.position().x, m.position().y);
        let x = mx + m.size().width as i32 - ((340.0 + 16.0) * scale) as i32;
        let y = my + (40.0 * scale) as i32;
        let _ = w.set_position(PhysicalPosition::new(x, y));
    }
    let _ = w.show();

    let state = app.state::<AppState>();
    let generation = state.toast_gen.fetch_add(1, Ordering::SeqCst) + 1;
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(TOAST_MS));
        // A newer toast owns the window now: leave it.
        if app.state::<AppState>().toast_gen.load(Ordering::SeqCst) == generation {
            if let Some(w) = app.get_webview_window("toast") {
                let _ = w.hide();
            }
        }
    });
}

// ── Quick optimize ───────────────────────────────────────────────────────────
// Rust owns clipboard + hotkey + toast. The optimizer is JS, so the hidden main
// webview does the actual text work and reports back via
// `quick_optimize_result`. Future input methods only need to call this flow.

fn quick_optimize(app: &AppHandle) {
    let clip = app.clipboard().read_text().ok();
    let text = match quick::classify(clip.as_deref()) {
        Ok(t) => t.to_string(),
        Err(msg) => {
            log::info!("quick-optimize skipped: {}", msg);
            toast(app, &msg, false);
            return;
        }
    };
    let state = app.state::<AppState>();
    let id = state.next_id.fetch_add(1, Ordering::SeqCst) + 1;
    log::debug!("{}", quick::describe_request(id, &text));
    *state.pending.lock().unwrap() = Some((id, text.clone()));

    if app.emit_to("main", "quick-optimize", json!({ "id": id, "text": text })).is_err() {
        log::error!("could not reach the optimizer webview");
    }

    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(OPTIMIZER_TIMEOUT);
        let state = app.state::<AppState>();
        let mut pending = state.pending.lock().unwrap();
        if matches!(*pending, Some((pid, _)) if pid == id) {
            *pending = None;
            drop(pending);
            log::error!("optimizer webview did not answer request {}", id);
            toast(&app, "Optimizer didn't respond. Open EcoPrompt and try again.", false);
        }
    });
}

#[tauri::command]
fn quick_optimize_result(
    app: AppHandle,
    state: tauri::State<AppState>,
    id: u64,
    optimized: String,
    tokens_saved: u32,
    percent: u32,
) {
    let original = match state.pending.lock().unwrap().take() {
        Some((pid, original)) if pid == id => original,
        other => {
            // Stale or timed-out request: put back whatever was pending.
            *state.pending.lock().unwrap() = other;
            return;
        }
    };
    log::debug!("{}", quick::describe_result(id, &original, &optimized, tokens_saved));
    match quick::decide(&original, &optimized, tokens_saved, percent) {
        quick::Outcome::AlreadyLean => toast(&app, "Already lean", false),
        quick::Outcome::Replace { message } => {
            if let Err(e) = app.clipboard().write_text(optimized) {
                log::error!("clipboard write failed: {}", e);
                toast(&app, "Couldn't write to the clipboard.", false);
                return;
            }
            state.undo.lock().unwrap().store(original, Instant::now());
            toast(&app, &message, true);
        }
    }
}

#[tauri::command]
fn undo_quick(app: AppHandle, state: tauri::State<AppState>) {
    let restored = state.undo.lock().unwrap().take_fresh(Instant::now());
    match restored {
        Some(original) => match app.clipboard().write_text(original) {
            Ok(()) => toast(&app, "Restored your original text.", false),
            Err(e) => {
                log::error!("undo clipboard write failed: {}", e);
                toast(&app, "Couldn't restore the clipboard.", false);
            }
        },
        None => toast(&app, "Nothing to undo (30 s window passed).", false),
    }
}

// ── Shortcut ─────────────────────────────────────────────────────────────────

fn register_shortcut(app: &AppHandle, accel: &str) -> Result<(), String> {
    let new: Shortcut = accel.parse().map_err(|e| format!("Invalid shortcut: {e}"))?;
    let gs = app.global_shortcut();
    let state = app.state::<AppState>();
    let old = state.shortcut.lock().unwrap().clone();
    if !old.is_empty() {
        if let Ok(old_sc) = old.parse::<Shortcut>() {
            let _ = gs.unregister(old_sc);
        }
    }
    match gs.register(new) {
        Ok(()) => {
            *state.shortcut.lock().unwrap() = accel.to_string();
            log::info!("registered global shortcut {}", accel);
            Ok(())
        }
        Err(e) => {
            log::error!("could not register shortcut {}: {}", accel, e);
            // Put the previous one back so the user isn't left with none.
            if let Ok(old_sc) = old.parse::<Shortcut>() {
                if gs.register(old_sc).is_err() {
                    state.shortcut.lock().unwrap().clear();
                }
            }
            Err(format!("{accel} is already in use by another app. Pick a different shortcut."))
        }
    }
}

fn register_panel_shortcut(app: &AppHandle, accel: &str) -> Result<(), String> {
    let new: Shortcut = accel.parse().map_err(|e| format!("Invalid shortcut: {e}"))?;
    let state = app.state::<AppState>();
    if *state.shortcut.lock().unwrap() == accel {
        return Err("That is already the quick-optimize shortcut. Pick a different one.".into());
    }
    let gs = app.global_shortcut();
    let old = state.panel_shortcut.lock().unwrap().clone();
    if !old.is_empty() {
        if let Ok(old_sc) = old.parse::<Shortcut>() {
            let _ = gs.unregister(old_sc);
        }
    }
    match gs.register(new) {
        Ok(()) => {
            *state.panel_shortcut.lock().unwrap() = accel.to_string();
            log::info!("registered panel shortcut {}", accel);
            Ok(())
        }
        Err(e) => {
            log::error!("could not register panel shortcut {}: {}", accel, e);
            if let Ok(old_sc) = old.parse::<Shortcut>() {
                if gs.register(old_sc).is_err() {
                    state.panel_shortcut.lock().unwrap().clear();
                }
            }
            Err(format!("{accel} is already in use by another app. Pick a different shortcut."))
        }
    }
}

pub(crate) fn settings_path(app: &AppHandle) -> std::path::PathBuf {
    app.path()
        .app_config_dir()
        .unwrap_or_else(|_| std::env::temp_dir())
        .join("settings.json")
}

#[tauri::command]
fn get_settings(app: AppHandle) -> settings::Settings {
    settings::load(&settings_path(&app))
}

/// macOS: whether to hide the Dock icon while the main window is closed.
#[tauri::command]
fn set_hide_dock(app: AppHandle, enabled: bool) -> Result<(), String> {
    let path = settings_path(&app);
    let mut s = settings::load(&path);
    s.hide_dock_when_closed = enabled;
    settings::save(&path, &s).map_err(|e| format!("Couldn't save settings: {e}"))?;
    #[cfg(target_os = "macos")]
    {
        let window_hidden = app
            .get_webview_window("main")
            .and_then(|w| w.is_visible().ok())
            .map(|v| !v)
            .unwrap_or(false);
        let policy = if enabled && window_hidden {
            tauri::ActivationPolicy::Accessory
        } else {
            tauri::ActivationPolicy::Regular
        };
        let _ = app.set_activation_policy(policy);
    }
    log::info!("hide Dock icon when closed: {}", enabled);
    Ok(())
}

#[tauri::command]
fn set_panel_shortcut(app: AppHandle, accelerator: String) -> Result<(), String> {
    register_panel_shortcut(&app, &accelerator)?;
    let path = settings_path(&app);
    let mut s = settings::load(&path);
    s.panel_shortcut = accelerator;
    settings::save(&path, &s).map_err(|e| format!("Couldn't save settings: {e}"))
}

#[tauri::command]
fn get_autostart(app: AppHandle) -> bool {
    app.autolaunch().is_enabled().unwrap_or(false)
}

#[tauri::command]
fn set_autostart(app: AppHandle, enabled: bool) -> Result<bool, String> {
    let r = if enabled { app.autolaunch().enable() } else { app.autolaunch().disable() };
    r.map_err(|e| format!("Couldn't change start at login: {e}"))?;
    Ok(app.autolaunch().is_enabled().unwrap_or(enabled))
}

#[tauri::command]
fn set_shortcut(app: AppHandle, accelerator: String) -> Result<(), String> {
    register_shortcut(&app, &accelerator)?;
    let path = settings_path(&app);
    let mut s = settings::load(&path);
    s.shortcut = accelerator;
    settings::save(&path, &s).map_err(|e| format!("Couldn't save settings: {e}"))
}

// ── Energy commands ──────────────────────────────────────────────────────────

#[tauri::command]
fn get_energy_snapshot(mon: tauri::State<monitor::Monitor>) -> Option<monitor::Snapshot> {
    mon.latest()
}

#[tauri::command]
fn get_history(mon: tauri::State<monitor::Monitor>) -> Vec<history::Entry> {
    mon.history()
}

/// `None` for either value = back to the device-class default.
#[tauri::command]
fn set_energy_params(
    app: AppHandle,
    mon: tauri::State<monitor::Monitor>,
    idle: Option<f64>,
    max: Option<f64>,
) -> Result<energy_model::Params, String> {
    let d = energy_model::defaults(mon.class());
    energy_model::validate(energy_model::Params { idle: idle.unwrap_or(d.idle), max: max.unwrap_or(d.max) })?;
    let path = settings_path(&app);
    let mut s = settings::load(&path);
    s.energy_idle_w = idle;
    s.energy_max_w = max;
    settings::save(&path, &s).map_err(|e| format!("Couldn't save settings: {e}"))?;
    Ok(energy_model::resolve(mon.class(), idle, max))
}

// ── Debug panel ──────────────────────────────────────────────────────────────

fn debug_wanted(app: &AppHandle) -> bool {
    std::env::var("ECOPROMPT_DEBUG").map(|v| v == "1").unwrap_or(false)
        || settings::load(&settings_path(app)).debug_logging
}

/// The logger is built at Debug; this global max level is what actually gates it,
/// so it can be flipped at runtime.
fn apply_log_level(debug: bool) {
    log::set_max_level(if debug { log::LevelFilter::Debug } else { log::LevelFilter::Info });
}

#[tauri::command]
fn set_debug_logging(app: AppHandle, enabled: bool) -> Result<(), String> {
    let path = settings_path(&app);
    let mut s = settings::load(&path);
    s.debug_logging = enabled;
    settings::save(&path, &s).map_err(|e| format!("Couldn't save settings: {e}"))?;
    apply_log_level(debug_wanted(&app));
    log::info!("debug logging {}", if enabled { "on" } else { "off" });
    Ok(())
}

fn tail_lines(text: &str, n: usize) -> Vec<String> {
    let lines: Vec<&str> = text.lines().collect();
    lines[lines.len().saturating_sub(n)..].iter().map(|l| l.to_string()).collect()
}

/// Everything the debug panel shows, as JSON. Never contains prompts or clipboard text.
#[tauri::command]
fn get_diagnostics(app: AppHandle, mon: tauri::State<monitor::Monitor>) -> serde_json::Value {
    let log_dir = app.path().app_log_dir().ok();
    let log_tail = log_dir
        .as_ref()
        .and_then(|d| std::fs::read_to_string(d.join(format!("{}.log", app.package_info().name))).ok())
        .map(|t| tail_lines(&t, 20))
        .unwrap_or_default();
    let class = mon.class();
    let s = settings::load(&settings_path(&app));
    let latest = mon.latest();
    json!({
        "app_version": app.package_info().version.to_string(),
        "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "device_class": class,
        "energy_model": {
            "in_use": energy_model::resolve(class, s.energy_idle_w, s.energy_max_w),
            "defaults": energy_model::defaults(class),
            "sample_interval_s": energy_model::SAMPLE_INTERVAL_S,
            "max_sane_watts": energy_model::MAX_SANE_WATTS,
            "user_override": { "idle": s.energy_idle_w, "max": s.energy_max_w },
        },
        "debug_logging": debug_wanted(&app),
        "shortcut": s.shortcut,
        "own_cpu_pct": latest.as_ref().map(|l| l.own_cpu_pct),
        "own_cpu_avg_pct": latest.as_ref().map(|l| l.own_cpu_avg_pct),
        "battery_raw": battery::raw_reading(),
        "raw_samples": mon.raw_samples(),
        "log_dir": log_dir.map(|d| d.display().to_string()),
        "log_tail": log_tail,
    })
}

/// Opens a save dialog and writes the history as JSON. Returns the chosen path,
/// or None if the user cancelled.
#[tauri::command]
async fn export_history(app: AppHandle, mon: tauri::State<'_, monitor::Monitor>) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let Some(path) = app
        .dialog()
        .file()
        .set_file_name("ecoprompt-history.json")
        .add_filter("JSON", &["json"])
        .blocking_save_file()
    else {
        return Ok(None);
    };
    let path = path.into_path().map_err(|e| e.to_string())?;
    let json = serde_json::to_vec_pretty(&mon.history()).map_err(|e| e.to_string())?;
    fsutil::write_atomic(&path, &json).map_err(|e| format!("Couldn't write the file: {e}"))?;
    Ok(Some(path.display().to_string()))
}

// ── Tray ─────────────────────────────────────────────────────────────────────

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open EcoPrompt", true, None::<&str>)?;
    let quick = MenuItem::with_id(app, "quick", "Quick optimize clipboard", true, None::<&str>)?;
    let undo = MenuItem::with_id(app, "undo", "Undo last quick optimize", true, None::<&str>)?;
    let login = CheckMenuItem::with_id(
        app,
        "login",
        "Start at login",
        true,
        app.autolaunch().is_enabled().unwrap_or(false),
        None::<&str>,
    )?;
    let panel_item = MenuItem::with_id(app, "panel", "Optimizer panel", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit EcoPrompt (stops it)", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[&open, &panel_item, &quick, &undo, &login, &PredefinedMenuItem::separator(app)?, &quit],
    )?;

    // macOS: a monochrome TEMPLATE image, recolored by the system for light/dark
    // menu bars. Windows (and others): the colored app icon, because a black
    // template glyph would be nearly invisible on a dark taskbar.
    #[cfg(target_os = "macos")]
    let icon = tauri::image::Image::from_bytes(include_bytes!("../icons/tray/tray-template.png"))?;
    #[cfg(not(target_os = "macos"))]
    let icon = app
        .default_window_icon()
        .cloned()
        .ok_or_else(|| tauri::Error::AssetNotFound("default window icon".into()))?;
    let builder = TrayIconBuilder::with_id("main").icon(icon);
    #[cfg(target_os = "macos")]
    let builder = builder.icon_as_template(true);
    builder
        .tooltip("EcoPrompt: click to optimize. Closing the window keeps it here; Quit stops it.")
        .menu(&menu)
        // Left-click opens the optimizer panel (right-click shows the menu). Linux tray
        // icons give no click events, so there the menu opens on click instead.
        .show_menu_on_left_click(cfg!(target_os = "linux"))
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, rect, position, .. } = event {
                panel::toggle_at_icon(tray.app_handle(), &rect, (position.x, position.y));
            }
        })
        .on_menu_event(move |app, event| match event.id().as_ref() {
            "open" => show_main(app),
            "panel" => panel::toggle_hotkey(app),
            "quick" => quick_optimize(app),
            "undo" => undo_quick(app.clone(), app.state::<AppState>()),
            "login" => {
                let want = !app.autolaunch().is_enabled().unwrap_or(false);
                let res = if want { app.autolaunch().enable() } else { app.autolaunch().disable() };
                if let Err(e) = res {
                    log::error!("autostart change failed: {}", e);
                }
                let _ = login.set_checked(app.autolaunch().is_enabled().unwrap_or(false));
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .build(app)?;
    Ok(())
}

// ── App ──────────────────────────────────────────────────────────────────────

// ── Updates (user-triggered only) ────────────────────────────────────────────
// The app never checks for updates by itself. These run only when the user clicks
// "Check for updates" in Settings. The only request is a GET of latest.json from the
// GitHub release; no prompt text, usage data or identifiers are sent.

#[derive(serde::Serialize)]
struct UpdateInfo {
    version: String,
    notes: Option<String>,
}

#[cfg(desktop)]
#[tauri::command]
async fn check_update(app: tauri::AppHandle) -> Result<Option<UpdateInfo>, String> {
    use tauri_plugin_updater::UpdaterExt;
    let updater = app.updater().map_err(|e| e.to_string())?;
    match updater.check().await {
        Ok(Some(u)) => {
            log::info!("update available: {}", u.version);
            Ok(Some(UpdateInfo { version: u.version.clone(), notes: u.body.clone() }))
        }
        Ok(None) => {
            log::info!("no update available");
            Ok(None)
        }
        Err(e) => {
            log::warn!("update check failed: {e}");
            Err(e.to_string())
        }
    }
}

/// Seconds in a week; the opt-in automatic check runs at most this often.
const WEEK_SECS: u64 = 7 * 24 * 3600;

/// Is the opt-in weekly update check due? Pure so it can be tested.
pub(crate) fn weekly_due(enabled: bool, last_check: u64, now: u64) -> bool {
    enabled && now.saturating_sub(last_check) >= WEEK_SECS
}

/// Compact mode: shrink the main window to a small always-on-top strip so it stays out of
/// the way while editing elsewhere; turning it off restores the previous size and position.
#[tauri::command]
fn set_compact(app: AppHandle, compact: bool) -> Result<(), String> {
    use std::sync::{Mutex, OnceLock};
    static SAVED: OnceLock<Mutex<Option<(tauri::PhysicalSize<u32>, tauri::PhysicalPosition<i32>)>>> = OnceLock::new();
    let saved = SAVED.get_or_init(|| Mutex::new(None));
    let w = app.get_webview_window("main").ok_or("no main window")?;
    let mut slot = saved.lock().unwrap();
    if compact {
        if slot.is_none() {
            if let (Ok(sz), Ok(pos)) = (w.outer_size(), w.outer_position()) {
                *slot = Some((sz, pos));
            }
        }
        let _ = w.set_min_size(Some(tauri::LogicalSize::new(300.0, 240.0)));
        let _ = w.set_size(tauri::LogicalSize::new(340.0, 300.0));
        let _ = w.set_always_on_top(true);
    } else {
        let _ = w.set_always_on_top(false);
        let _ = w.set_min_size(Some(tauri::LogicalSize::new(760.0, 560.0)));
        if let Some((sz, pos)) = slot.take() {
            let _ = w.set_size(sz);
            let _ = w.set_position(pos);
        } else {
            let _ = w.set_size(tauri::LogicalSize::new(1040.0, 720.0));
        }
    }
    Ok(())
}

#[tauri::command]
fn set_weekly_update_check(app: AppHandle, enabled: bool) -> Result<(), String> {
    let path = settings_path(&app);
    let mut s = settings::load(&path);
    s.weekly_update_check = enabled;
    settings::save(&path, &s).map_err(|e| format!("Couldn't save settings: {e}"))?;
    log::info!("weekly update check: {}", if enabled { "on" } else { "off" });
    Ok(())
}

/// Opt-in only. One GET of latest.json (the updater's check), at most weekly. It never
/// downloads or installs; it only tells the user an update exists.
#[cfg(desktop)]
fn spawn_weekly_update_check(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        use tauri_plugin_updater::UpdaterExt;
        loop {
            let path = settings_path(&app);
            let s = settings::load(&path);
            let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
            if weekly_due(s.weekly_update_check, s.last_update_check, now) {
                let found = match app.updater() {
                    Ok(u) => u.check().await.map(|r| r.map(|x| x.version)).map_err(|e| e.to_string()),
                    Err(e) => Err(e.to_string()),
                };
                let mut s = settings::load(&path);
                s.last_update_check = now; // also after a failure: try again next week, not every hour
                let _ = settings::save(&path, &s);
                match found {
                    Ok(Some(v)) => {
                        log::info!("weekly update check: {v} is available");
                        toast(&app, &format!("EcoPrompt {v} is available. Open Settings, then Updates, to install it."), false);
                    }
                    Ok(None) => log::info!("weekly update check: up to date"),
                    Err(e) => log::warn!("weekly update check failed: {e}"),
                }
            }
            let _ = tauri::async_runtime::spawn_blocking(|| std::thread::sleep(Duration::from_secs(6 * 3600))).await;
        }
    });
}

#[cfg(desktop)]
#[tauri::command]
async fn install_update(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_updater::UpdaterExt;
    let updater = app.updater().map_err(|e| e.to_string())?;
    let Some(update) = updater.check().await.map_err(|e| e.to_string())? else {
        return Err("No update available".into());
    };
    log::info!("installing update {}", update.version);
    update.download_and_install(|_, _| {}, || {}).await.map_err(|e| e.to_string())?;
    app.restart();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {

    tauri::Builder::default()
        // Must be first. A second launch (double-click in Finder, a second shortcut,
        // autostart racing a manual start) shows the running app instead of starting a copy.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            log::info!("second launch: showing the running app");
            show_main(app);
        }))
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Debug)
                .max_file_size(1_000_000)
                .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepSome(5))
                .build(),
        )
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--hidden"]),
        ))
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        let is_panel = app
                            .state::<AppState>()
                            .panel_shortcut
                            .lock()
                            .unwrap()
                            .parse::<Shortcut>()
                            .map(|p| &p == shortcut)
                            .unwrap_or(false);
                        if is_panel { panel::toggle_hotkey(app) } else { quick_optimize(app) }
                    }
                })
                .build(),
        )
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![
            quick_optimize_result,
            undo_quick,
            get_settings,
            set_shortcut,
            set_panel_shortcut,
            get_autostart,
            set_autostart,
            panel::panel_info,
            panel::panel_hide,
            panel::panel_insert,
            telemetry::telemetry_status,
            telemetry::telemetry_record,
            telemetry::telemetry_set_consent,
            telemetry::telemetry_reset_id,
            set_hide_dock,
            get_energy_snapshot,
            get_history,
            get_diagnostics,
            set_debug_logging,
            set_energy_params,
            export_history,
            widget::widget_status,
            widget::set_widget_enabled,
            widget::request_accessibility,
            widget::open_accessibility_settings,
            widget::widget_expand,
            widget::widget_collapse,
            widget::widget_field_text,
            widget::widget_insert,
            check_update,
            install_update,
            set_weekly_update_check,
            set_compact
        ])
        .on_window_event(|window, event| {
            // Closing the main window hides it; the app keeps running in the tray.
            if window.label() == "widget" {
                if let WindowEvent::Focused(false) = event {
                    widget::on_blur(window.app_handle());
                }
            }
            if window.label() == "panel" {
                if let WindowEvent::Focused(false) = event {
                    panel::on_blur(window.app_handle());
                }
            }
            if window.label() == "main" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let app = window.app_handle();
                    hide_main(app);
                    // Without this the app looks like it quit.
                    if !app.state::<AppState>().close_hint_shown.swap(true, Ordering::SeqCst) {
                        toast(app, &quick::close_hint(cfg!(target_os = "macos"), !hide_dock_wanted(app)), false);
                    }
                }
            }
        })
        .setup(|app| {
            let handle = app.handle().clone();
            apply_log_level(debug_wanted(&handle));
            let data_dir = handle.path().app_data_dir().unwrap_or_else(|_| std::env::temp_dir().join("ecoprompt"));
            app.manage(monitor::Monitor::new(&data_dir));
            app.manage(telemetry::Telemetry::new(&data_dir));
            telemetry::spawn_retry_loop(handle.clone());
            spawn_weekly_update_check(handle.clone());
            monitor::spawn(handle.clone());
            create_toast_window(&handle)?;
            panel::create(&handle)?;
            matrix::init(handle.path().app_log_dir().ok());
            widget::init(&handle, settings::load(&settings_path(&handle)).widget_enabled)?;
            build_tray(&handle)?;

            let accel = settings::load(&settings_path(&handle)).shortcut;
            if let Err(msg) = register_shortcut(&handle, &accel) {
                toast(&handle, &msg, false);
                show_main(&handle);
                let _ = handle.emit_to("main", "shortcut-error", msg);
            }

            let psc = settings::load(&settings_path(&handle)).panel_shortcut;
            if let Err(msg) = register_panel_shortcut(&handle, &psc) {
                log::warn!("panel shortcut not registered: {msg}");
                let _ = handle.emit_to("main", "panel-shortcut-error", msg);
            }

            let hidden = std::env::args().any(|a| a == "--hidden");
            if hidden {
                hide_main(&handle);
            }

            // First launch: say where the app lives and what the hotkey is. The toast
            // page needs a moment to load before it can receive the message.
            if !hidden {
                let path = settings_path(&handle);
                let mut st = settings::load(&path);
                if !st.seen_welcome {
                    let msg = quick::welcome_message(&st.shortcut, cfg!(target_os = "macos"));
                    st.seen_welcome = true;
                    let _ = settings::save(&path, &st);
                    let h = handle.clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(Duration::from_millis(2500));
                        toast(&h, &msg, false);
                    });
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            match event {
                // Flush buffered history on quit (it is otherwise written once a minute).
                tauri::RunEvent::Exit => {
                    if let Some(mon) = app.try_state::<monitor::Monitor>() {
                        mon.flush();
                    }
                }
                // macOS "reopen": the Dock icon was clicked, or the app was opened again
                // from Finder while it runs in the menu bar with no window.
                #[cfg(target_os = "macos")]
                tauri::RunEvent::Reopen { has_visible_windows, .. } => {
                    log::info!("reopen requested (visible windows: {})", has_visible_windows);
                    if !has_visible_windows && !widget::engaged(app) {
                        show_main(app);
                    }
                }
                _ => {}
            }
        });
}

#[cfg(test)]
mod tests {
    use super::{tail_lines, weekly_due, WEEK_SECS};

    #[test]
    fn weekly_check_only_when_opted_in_and_a_week_has_passed() {
        assert!(!weekly_due(false, 0, 10 * WEEK_SECS));
        assert!(!weekly_due(true, 1000, 1000 + WEEK_SECS - 1));
        assert!(weekly_due(true, 1000, 1000 + WEEK_SECS));
        assert!(weekly_due(true, 0, WEEK_SECS));
        assert!(!weekly_due(true, 5000, 100)); // clock went backwards: do not spam
    }

    #[test]
    fn tail_returns_last_n_lines() {
        let t = (1..=30).map(|i| format!("l{i}")).collect::<Vec<_>>().join("\n");
        let v = tail_lines(&t, 20);
        assert_eq!((v.len(), v[0].as_str(), v[19].as_str()), (20, "l11", "l30"));
        assert_eq!(tail_lines("a\nb", 20), vec!["a", "b"]);
        assert!(tail_lines("", 20).is_empty());
    }
}
