//! macOS side of the floating widget: finds the focused text field of the frontmost
//! app through the Accessibility API, and pastes back with a synthetic Cmd+V.
//!
//! Needs the user to grant Accessibility permission (System Settings → Privacy &
//! Security → Accessibility). Nothing read here is ever logged.

use super::{Field, Rect};
use core_foundation::base::{CFGetTypeID, CFRelease, CFTypeRef, TCFType};
use core_foundation::boolean::CFBoolean;
use core_foundation::dictionary::CFDictionary;
use core_foundation::string::{CFString, CFStringRef};
use core_graphics::event::{CGEvent, CGEventFlags, CGEventTapLocation};
use core_graphics::event_source::{CGEventSource, CGEventSourceStateID};
use core_graphics::geometry::{CGPoint, CGSize};
use objc2_app_kit::{NSApplicationActivationOptions, NSRunningApplication, NSWorkspace};
use std::collections::HashSet;
use std::ffi::c_void;
use std::sync::Mutex;

pub const PHYSICAL: bool = false; // AX coordinates are points

type AXUIElementRef = CFTypeRef;

#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXIsProcessTrusted() -> bool;
    fn AXIsProcessTrustedWithOptions(options: *const c_void) -> bool;
    fn AXUIElementCreateApplication(pid: i32) -> AXUIElementRef;
    fn AXUIElementCopyAttributeValue(el: AXUIElementRef, attr: CFStringRef, value: *mut CFTypeRef) -> i32;
    fn AXUIElementSetAttributeValue(el: AXUIElementRef, attr: CFStringRef, value: CFTypeRef) -> i32;
    fn AXUIElementSetMessagingTimeout(el: AXUIElementRef, seconds: f32) -> i32;
    fn AXValueGetValue(value: CFTypeRef, kind: u32, out: *mut c_void) -> bool;
    static kAXTrustedCheckOptionPrompt: CFStringRef;
}
const AX_VALUE_CGPOINT: u32 = 1;
const AX_VALUE_CGSIZE: u32 = 2;

/// Owns one +1 CoreFoundation reference.
struct Owned(CFTypeRef);
impl Drop for Owned {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { CFRelease(self.0) }
        }
    }
}

fn attr(el: &Owned, name: &str) -> Option<Owned> {
    let key = CFString::new(name);
    let mut out: CFTypeRef = std::ptr::null();
    let err = unsafe { AXUIElementCopyAttributeValue(el.0, key.as_concrete_TypeRef(), &mut out) };
    if err == 0 && !out.is_null() { Some(Owned(out)) } else { None }
}

fn as_string(v: &Owned) -> Option<String> {
    unsafe {
        if CFGetTypeID(v.0) == CFString::type_id() {
            Some(CFString::wrap_under_get_rule(v.0 as CFStringRef).to_string())
        } else {
            None
        }
    }
}

fn str_attr(el: &Owned, name: &str) -> Option<String> {
    attr(el, name).and_then(|v| as_string(&v))
}

fn point_attr(el: &Owned, name: &str) -> Option<CGPoint> {
    let v = attr(el, name)?;
    let mut p = CGPoint::new(0.0, 0.0);
    unsafe { AXValueGetValue(v.0, AX_VALUE_CGPOINT, &mut p as *mut _ as *mut c_void) }.then_some(p)
}

fn size_attr(el: &Owned, name: &str) -> Option<CGSize> {
    let v = attr(el, name)?;
    let mut s = CGSize::new(0.0, 0.0);
    unsafe { AXValueGetValue(v.0, AX_VALUE_CGSIZE, &mut s as *mut _ as *mut c_void) }.then_some(s)
}

pub fn trusted() -> bool {
    unsafe { AXIsProcessTrusted() }
}

/// Shows the system "would like to control this computer" prompt and opens the pane.
pub fn request_permission() {
    unsafe {
        let key = CFString::wrap_under_get_rule(kAXTrustedCheckOptionPrompt);
        let opts = CFDictionary::from_CFType_pairs(&[(key.as_CFType(), CFBoolean::true_value().as_CFType())]);
        AXIsProcessTrustedWithOptions(opts.as_concrete_TypeRef() as *const c_void);
    }
    let _ = std::process::Command::new("open")
        .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
        .spawn();
}

pub fn front_pid() -> Option<i32> {
    let ws = NSWorkspace::sharedWorkspace();
    ws.frontmostApplication().map(|a| a.processIdentifier())
}

static MANUAL_AX: Mutex<Option<HashSet<i32>>> = Mutex::new(None);

fn app_element(pid: i32) -> Owned {
    let app = Owned(unsafe { AXUIElementCreateApplication(pid) });
    unsafe { AXUIElementSetMessagingTimeout(app.0, 0.15) };
    // Chromium and Electron apps only build their accessibility tree for web content
    // when asked. Done once per app.
    let mut guard = MANUAL_AX.lock().unwrap();
    let set = guard.get_or_insert_with(HashSet::new);
    if set.insert(pid) {
        let key = CFString::new("AXManualAccessibility");
        unsafe { AXUIElementSetAttributeValue(app.0, key.as_concrete_TypeRef(), CFBoolean::true_value().as_CFTypeRef()) };
    }
    app
}

fn focused_element(pid: i32) -> Option<Owned> {
    attr(&app_element(pid), "AXFocusedUIElement")
}

/// Why the widget does or doesn't show for `pid`: the field, or a short reason (roles and
/// sizes only, never text). Used for the debug log.
pub fn probe(pid: i32) -> Result<Field, String> {
    let app = app_element(pid);
    let name = NSRunningApplication::runningApplicationWithProcessIdentifier(pid)
        .and_then(|a| a.localizedName())
        .map(|n| n.to_string())
        .unwrap_or_else(|| "?".into());
    let Some(el) = attr(&app, "AXFocusedUIElement") else {
        return Err(format!("{name}: no focused element exposed (app may not expose accessibility)"));
    };
    let role = str_attr(&el, "AXRole").unwrap_or_else(|| "?".into());
    let subrole = str_attr(&el, "AXSubrole").unwrap_or_default();
    let desc = str_attr(&el, "AXDescription").unwrap_or_default();
    let desc_short: String = desc.chars().take(40).collect();
    let size = size_attr(&el, "AXSize");
    let ctx = format!("{name}: role={role} subrole={subrole} desc={desc_short:?} size={:?}", size.map(|s| (s.width as i64, s.height as i64)));
    if !matches!(role.as_str(), "AXTextField" | "AXTextArea" | "AXComboBox") {
        return Err(format!("{ctx} -> not a text role"));
    }
    let secure = subrole == "AXSecureTextField" || role == "AXSecureTextField";
    if subrole == "AXSearchField" {
        return Err(format!("{ctx} -> search field skipped"));
    }
    let dl = desc.to_lowercase();
    if dl.contains("address") || dl.contains("search") {
        return Err(format!("{ctx} -> address/search box skipped"));
    }
    let (Some(p), Some(s)) = (point_attr(&el, "AXPosition"), size) else {
        return Err(format!("{ctx} -> no position/size"));
    };
    Ok(Field { rect: Rect { x: p.x, y: p.y, w: s.width, h: s.height }, secure, pid: pid as i64 })
}

/// Current contents of the focused field, to pre-fill the widget. Only called when the
/// user opens the widget; never for secure fields, never logged.
pub fn field_text(pid: i32) -> Option<String> {
    let el = focused_element(pid)?;
    if str_attr(&el, "AXSubrole").as_deref() == Some("AXSecureTextField") {
        return None;
    }
    str_attr(&el, "AXValue")
}

pub fn activate(pid: i32) -> bool {
    match NSRunningApplication::runningApplicationWithProcessIdentifier(pid) {
        Some(app) => app.activateWithOptions(NSApplicationActivationOptions::ActivateAllWindows),
        None => false,
    }
}

fn key(code: u16, down: bool, flags: CGEventFlags) -> bool {
    let Ok(src) = CGEventSource::new(CGEventSourceStateID::HIDSystemState) else { return false };
    let Ok(ev) = CGEvent::new_keyboard_event(src, code, down) else { return false };
    ev.set_flags(flags);
    ev.post(CGEventTapLocation::HID);
    true
}

/// Cmd+V, preceded by Cmd+A when `replace` (to overwrite what is in the field).
pub fn send_paste(replace: bool) -> bool {
    const KEY_A: u16 = 0;
    const KEY_V: u16 = 9;
    let cmd = CGEventFlags::CGEventFlagCommand;
    let mut ok = true;
    if replace {
        ok &= key(KEY_A, true, cmd) && key(KEY_A, false, cmd);
        std::thread::sleep(std::time::Duration::from_millis(40));
    }
    ok & key(KEY_V, true, cmd) & key(KEY_V, false, cmd)
}
