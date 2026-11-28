//! macOS side of the floating widget: finds the focused text field of the frontmost
//! app through the Accessibility API, and pastes back with a synthetic Cmd+V.
//!
//! Needs the user to grant Accessibility permission (System Settings → Privacy &
//! Security → Accessibility). Nothing read here is ever logged.

use super::{Field, Rect};
use core_foundation::base::{CFGetTypeID, CFRelease, CFRetain, CFTypeRef, TCFType};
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
use std::time::{Duration, Instant};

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
#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGEventSourceSecondsSinceLastEventType(state: i32, event_type: u32) -> f64;
}
const HID_SYSTEM_STATE: i32 = 1;
const EV_LEFT_MOUSE_DOWN: u32 = 1;
const EV_RIGHT_MOUSE_DOWN: u32 = 3;
const EV_KEY_DOWN: u32 = 10;
const AX_VALUE_CGPOINT: u32 = 1;
const AX_VALUE_CGSIZE: u32 = 2;

/// Owns one +1 CoreFoundation reference.
struct Owned(CFTypeRef);
unsafe impl Send for Owned {}
impl Clone for Owned {
    fn clone(&self) -> Self {
        if !self.0.is_null() {
            unsafe { CFRetain(self.0) };
        }
        Owned(self.0)
    }
}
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

fn is_text_role(role: &str) -> bool {
    matches!(role, "AXTextField" | "AXTextArea" | "AXComboBox")
}

fn attr_true(el: &Owned, name: &str) -> bool {
    attr(el, name).map(|v| v.0 == core_foundation::boolean::CFBoolean::true_value().as_CFTypeRef()).unwrap_or(false)
}

/// The user clicked or typed very recently (no permission needed to ask this).
fn recent_input(within: f64) -> bool {
    [EV_LEFT_MOUSE_DOWN, EV_RIGHT_MOUSE_DOWN, EV_KEY_DOWN]
        .iter()
        .any(|t| unsafe { CGEventSourceSecondsSinceLastEventType(HID_SYSTEM_STATE, *t) } < within)
}

/// Some apps (Chrome page content, the ChatGPT app, parts of VS Code) don't report their
/// focused element through `AXFocusedUIElement`, though the text box is in their window.
/// For those we search the window for a text box whose `AXFocused` is true. That costs
/// 60-90 ms, so it runs only just after the user clicked or typed (or switched app),
/// at most every 400 ms, and the result is cached and re-checked cheaply.
struct Search {
    pid: i32,
    at: Instant,
    cached: Option<Owned>,
}
static SEARCH: Mutex<Option<Search>> = Mutex::new(None);
const SEARCH_BUDGET_NODES: usize = 3000;
const SEARCH_DEADLINE: Duration = Duration::from_millis(250);

fn find_focused_text(el: &Owned, depth: usize, nodes: &mut usize, deadline: Instant) -> Option<Owned> {
    if *nodes >= SEARCH_BUDGET_NODES || depth > 40 || Instant::now() > deadline {
        return None;
    }
    *nodes += 1;
    if let Some(role) = str_attr(el, "AXRole") {
        if is_text_role(&role) && attr_true(el, "AXFocused") {
            return Some(el.clone());
        }
    }
    let kids = attr(el, "AXChildren")?;
    unsafe {
        use core_foundation::array::{CFArrayGetCount, CFArrayGetValueAtIndex};
        let arr = kids.0 as core_foundation::array::CFArrayRef;
        for i in 0..CFArrayGetCount(arr) {
            let child = CFArrayGetValueAtIndex(arr, i) as CFTypeRef;
            CFRetain(child);
            let child = Owned(child);
            if let Some(f) = find_focused_text(&child, depth + 1, nodes, deadline) {
                return Some(f);
            }
        }
    }
    None
}

fn search_window(app: &Owned) -> Option<Owned> {
    let win = attr(app, "AXFocusedWindow")?;
    let mut nodes = 0;
    find_focused_text(&win, 0, &mut nodes, Instant::now() + SEARCH_DEADLINE)
}

/// The focused text element of `pid`: the cheap answer when the app gives one, else the
/// cached / searched one. Err carries a short reason for the debug log.
fn focused_text_element(pid: i32, app: &Owned) -> Result<Owned, String> {
    let primary = attr(app, "AXFocusedUIElement");
    if let Some(el) = &primary {
        if str_attr(el, "AXRole").map(|r| is_text_role(&r)).unwrap_or(false) {
            return Ok(primary.unwrap());
        }
    }
    let mut guard = SEARCH.lock().unwrap();
    let st = guard.get_or_insert(Search { pid, at: Instant::now() - Duration::from_secs(60), cached: None });
    let app_changed = st.pid != pid;
    if app_changed {
        *st = Search { pid, at: Instant::now() - Duration::from_secs(60), cached: None };
    }
    if let Some(c) = &st.cached {
        if attr_true(c, "AXFocused") && point_attr(c, "AXPosition").is_some() {
            return Ok(c.clone());
        }
        st.cached = None;
    }
    let first_look = app_changed || st.at.elapsed() > Duration::from_secs(30);
    if (first_look || recent_input(2.0)) && st.at.elapsed() > Duration::from_millis(400) {
        st.at = Instant::now();
        if let Some(f) = search_window(app) {
            st.cached = Some(f.clone());
            return Ok(f);
        }
    }
    match primary {
        Some(el) => Err(format!("focused element is {} (no text box found in the window)", str_attr(&el, "AXRole").unwrap_or_else(|| "?".into()))),
        None => Err("no focused element exposed and no focused text box found".into()),
    }
}

/// Why the widget does or doesn't show for `pid`: the field, or a short reason (roles and
/// sizes only, never text). Used for the debug log.
pub fn probe(pid: i32) -> Result<Field, String> {
    let app = app_element(pid);
    let name = NSRunningApplication::runningApplicationWithProcessIdentifier(pid)
        .and_then(|a| a.localizedName())
        .map(|n| n.to_string())
        .unwrap_or_else(|| "?".into());
    let el = focused_text_element(pid, &app).map_err(|e| format!("{name}: {e}"))?;
    let role = str_attr(&el, "AXRole").unwrap_or_else(|| "?".into());
    let subrole = str_attr(&el, "AXSubrole").unwrap_or_default();
    let desc = str_attr(&el, "AXDescription").unwrap_or_default();
    let desc_short: String = desc.chars().take(40).collect();
    let size = size_attr(&el, "AXSize");
    let ctx = format!("{name}: role={role} subrole={subrole} desc={desc_short:?} size={:?}", size.map(|s| (s.width as i64, s.height as i64)));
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
    let app = app_element(pid);
    let el = focused_text_element(pid, &app).ok()?;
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

#[cfg(test)]
mod live {
    use super::*;

    /// Manual check against a running app: `ECO_LIVE_PID=<pid> cargo test live_probe -- --ignored --nocapture`.
    /// Needs Accessibility for the terminal. Prints roles and sizes only.
    #[test]
    #[ignore]
    fn live_probe() {
        let pid: i32 = std::env::var("ECO_LIVE_PID").expect("set ECO_LIVE_PID").parse().unwrap();
        let t0 = Instant::now();
        let first = probe(pid);
        println!("first probe ({} ms): {:?}", t0.elapsed().as_millis(), first.map(|f| (f.rect, f.secure)));
        let t1 = Instant::now();
        let second = probe(pid);
        println!("second probe, cached ({} ms): {:?}", t1.elapsed().as_millis(), second.map(|f| (f.rect, f.secure)));
    }
}
