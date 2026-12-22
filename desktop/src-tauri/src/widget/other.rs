//! Platforms without a widget implementation (Linux): everything is a no-op.
use super::Field;

pub const PHYSICAL: bool = true;
pub fn trusted() -> bool { false }
pub fn request_permission() {}
pub fn open_settings() {}
pub fn clear_stale_permission(_bundle_id: &str) {}
pub fn trusted_everywhere() -> bool { trusted() }
pub fn os_version() -> String { String::new() }
pub fn write_field(_pid: i32, _text: &str, _replace: bool) -> bool { false }
pub fn app_name(_pid: i32) -> Option<String> { None }

pub fn front_pid() -> Option<i32> { None }
pub fn focused_field(_pid: i32) -> Option<Field> { None }
pub fn field_text(_pid: i32) -> Option<String> { None }
pub fn forget_field() {}
pub fn activate(_pid: i32) -> bool { false }
pub fn send_paste(_replace: bool) -> bool { false }

pub fn probe(_pid: i32) -> Result<Field, String> { Err("unsupported platform".into()) }

use tauri::WebviewWindow;
pub fn init_window(_w: &WebviewWindow) {}
pub fn show(w: &WebviewWindow) { let _ = w.show(); let _ = w.set_always_on_top(true); }
pub fn hide(w: &WebviewWindow) { let _ = w.hide(); }
pub fn focus_for_input(w: &WebviewWindow) { let _ = w.set_focusable(true); let _ = w.set_focus(); }
pub fn is_key(w: &WebviewWindow) -> bool { w.is_focused().unwrap_or(false) }
pub fn release_focus(w: &WebviewWindow) { let _ = w.set_focusable(false); }
