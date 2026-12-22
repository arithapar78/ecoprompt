//! Windows side of the floating widget, using UI Automation (no permission prompt).
//! Coordinates are physical pixels.

use super::{Field, Rect};
use std::sync::atomic::{AtomicIsize, Ordering};
use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx};
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationValuePattern, UIA_DocumentControlTypeId, UIA_EditControlTypeId, UIA_ValuePatternId,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    INPUT, INPUT_0, INPUT_KEYBOARD, KEYBD_EVENT_FLAGS, KEYBDINPUT, KEYEVENTF_KEYUP, SendInput, VIRTUAL_KEY, VK_A, VK_CONTROL, VK_V,
};
use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId, SetForegroundWindow};
use windows::Win32::System::Threading::GetCurrentProcessId;

pub const PHYSICAL: bool = true;

/// The last foreground window that is not ours: where Insert sends the paste.
static LAST_HWND: AtomicIsize = AtomicIsize::new(0);

thread_local! {
    static UIA: Option<IUIAutomation> = unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok()
    };
}

pub fn trusted() -> bool {
    true // UI Automation needs no permission
}

pub fn request_permission() {}
pub fn open_settings() {}
pub fn clear_stale_permission(_bundle_id: &str) {}
pub fn trusted_everywhere() -> bool { trusted() }
pub fn os_version() -> String { String::new() }
pub fn write_field(_pid: i32, _text: &str, _replace: bool) -> bool { false }

pub fn app_name(_pid: i32) -> Option<String> { None }

pub fn front_pid() -> Option<i32> {
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.0.is_null() {
            return None;
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid != GetCurrentProcessId() {
            LAST_HWND.store(hwnd.0 as isize, Ordering::SeqCst);
        }
        Some(pid as i32)
    }
}

pub fn focused_field(pid: i32) -> Option<Field> {
    UIA.with(|uia| unsafe {
        let uia = uia.as_ref()?;
        let el = uia.GetFocusedElement().ok()?;
        if el.CurrentProcessId().ok()? != pid {
            return None;
        }
        let ct = el.CurrentControlType().ok()?;
        if ct != UIA_EditControlTypeId && ct != UIA_DocumentControlTypeId {
            return None;
        }
        let name = el.CurrentName().map(|b| b.to_string().to_lowercase()).unwrap_or_default();
        if name.contains("address") || name.contains("search") {
            return None;
        }
        let secure = el.CurrentIsPassword().map(|b| b.as_bool()).unwrap_or(true);
        let r: RECT = el.CurrentBoundingRectangle().ok()?;
        Some(Field {
            rect: Rect { x: r.left as f64, y: r.top as f64, w: (r.right - r.left) as f64, h: (r.bottom - r.top) as f64 },
            secure,
            pid: pid as i64,
        })
    })
}

pub fn field_text(pid: i32) -> Option<String> {
    UIA.with(|uia| unsafe {
        let uia = uia.as_ref()?;
        let el = uia.GetFocusedElement().ok()?;
        if el.CurrentProcessId().ok()? != pid || el.CurrentIsPassword().map(|b| b.as_bool()).unwrap_or(true) {
            return None;
        }
        let vp: IUIAutomationValuePattern = el.GetCurrentPatternAs(UIA_ValuePatternId).ok()?;
        vp.CurrentValue().ok().map(|b| b.to_string())
    })
}

pub fn forget_field() {}

pub fn activate(_pid: i32) -> bool {
    let h = LAST_HWND.load(Ordering::SeqCst);
    h != 0 && unsafe { SetForegroundWindow(HWND(h as *mut _)).as_bool() }
}

fn key(vk: VIRTUAL_KEY, up: bool) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT { wVk: vk, wScan: 0, dwFlags: if up { KEYEVENTF_KEYUP } else { KEYBD_EVENT_FLAGS(0) }, time: 0, dwExtraInfo: 0 },
        },
    }
}

/// Ctrl+V, preceded by Ctrl+A when `replace`.
pub fn send_paste(replace: bool) -> bool {
    let mut seq = vec![key(VK_CONTROL, false)];
    if replace {
        seq.push(key(VK_A, false));
        seq.push(key(VK_A, true));
    }
    seq.push(key(VK_V, false));
    seq.push(key(VK_V, true));
    seq.push(key(VK_CONTROL, true));
    unsafe { SendInput(&seq, std::mem::size_of::<INPUT>() as i32) as usize == seq.len() }
}

pub fn probe(pid: i32) -> Result<Field, String> {
    focused_field(pid).ok_or_else(|| "no usable text field focused".to_string())
}

use tauri::WebviewWindow;
pub fn init_window(_w: &WebviewWindow) {}
pub fn show(w: &WebviewWindow) { let _ = w.show(); let _ = w.set_always_on_top(true); }
pub fn hide(w: &WebviewWindow) { let _ = w.hide(); }
pub fn focus_for_input(w: &WebviewWindow) { let _ = w.set_focusable(true); let _ = w.set_focus(); }
pub fn is_key(w: &WebviewWindow) -> bool { w.is_focused().unwrap_or(false) }
pub fn release_focus(w: &WebviewWindow) { let _ = w.set_focusable(false); }
