//! Platforms without a widget implementation (Linux): everything is a no-op.
use super::Field;

pub const PHYSICAL: bool = true;
pub fn trusted() -> bool { false }
pub fn request_permission() {}
pub fn front_pid() -> Option<i32> { None }
pub fn focused_field(_pid: i32) -> Option<Field> { None }
pub fn field_text(_pid: i32) -> Option<String> { None }
pub fn activate(_pid: i32) -> bool { false }
pub fn send_paste(_replace: bool) -> bool { false }

pub fn probe(_pid: i32) -> Result<Field, String> { Err("unsupported platform".into()) }
