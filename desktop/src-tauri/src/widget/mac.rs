//! macOS side of the floating widget: finds the focused text field of the frontmost
//! app through the Accessibility API, and pastes back with a synthetic Cmd+V.
//!
//! Needs the user to grant Accessibility permission (System Settings → Privacy &
//! Security → Accessibility). Nothing read here is ever logged.

use super::{Field, Rect};
use objc2::runtime::{AnyClass, AnyObject, Bool, ClassBuilder, Sel};
use objc2::{msg_send, sel};
use tauri::WebviewWindow;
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
use std::sync::{Mutex, OnceLock};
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
    fn AXUIElementCopyElementAtPosition(app: AXUIElementRef, x: f32, y: f32, out: *mut CFTypeRef) -> i32;
    fn AXValueGetValue(value: CFTypeRef, kind: u32, out: *mut c_void) -> bool;
    static kAXTrustedCheckOptionPrompt: CFStringRef;
}
#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGEventSourceSecondsSinceLastEventType(state: i32, event_type: u32) -> f64;
}
unsafe extern "C" {
    fn dlsym(handle: *mut c_void, name: *const std::ffi::c_char) -> *mut c_void;
    fn sysctlbyname(name: *const std::ffi::c_char, old: *mut c_void, old_len: *mut usize, new: *mut c_void, new_len: usize) -> i32;
}
const RTLD_DEFAULT: *mut c_void = -2isize as *mut c_void;
/// kAXErrorAPIDisabled: macOS does not let us control this particular app.
const AX_ERR_API_DISABLED: i32 = -25211;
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

/// Allowed to control at least one app. From macOS 27.3 this is also true when the user
/// allowed only some apps; see `trusted_everywhere`.
pub fn trusted() -> bool {
    unsafe { AXIsProcessTrusted() }
}

/// A CFString constant that only newer systems have. Looked up while running, because
/// linking to it would stop the app from starting on an older macOS.
fn system_string(name: &std::ffi::CStr) -> Option<CFString> {
    unsafe {
        let p = dlsym(RTLD_DEFAULT, name.as_ptr()) as *const CFStringRef;
        if p.is_null() || (*p).is_null() { None } else { Some(CFString::wrap_under_get_rule(*p)) }
    }
}

/// macOS 27.3+: the option that asks about every app, not just one.
fn all_apps_option() -> Option<(CFString, CFString)> {
    Some((
        system_string(c"kAXTrustedCheckOptionTargetBundleIdentifier")?,
        system_string(c"kAXTrustedCheckTargetAllApplications")?,
    ))
}

/// Allowed to control every app. Before macOS 27.3 there was no other kind of permission.
pub fn trusted_everywhere() -> bool {
    match all_apps_option() {
        None => trusted(),
        Some((key, all)) => {
            let opts = CFDictionary::from_CFType_pairs(&[(key.as_CFType(), all.as_CFType())]);
            unsafe { AXIsProcessTrustedWithOptions(opts.as_concrete_TypeRef() as *const c_void) }
        }
    }
}

/// The macOS version, such as "27.4".
pub fn os_version() -> String {
    let mut buf = [0u8; 32];
    let mut len = buf.len();
    let err = unsafe { sysctlbyname(c"kern.osproductversion".as_ptr(), buf.as_mut_ptr() as *mut c_void, &mut len, std::ptr::null_mut(), 0) };
    if err != 0 {
        return String::new();
    }
    String::from_utf8_lossy(&buf[..len.min(buf.len())]).trim_end_matches('\0').to_string()
}

/// Asks macOS for the permission. Up to macOS 27.2 this shows a system box that adds
/// EcoPrompt to the list. From 27.3 macOS may show nothing; the user adds the app by hand.
pub fn request_permission() {
    unsafe {
        let key = CFString::wrap_under_get_rule(kAXTrustedCheckOptionPrompt);
        let mut pairs = vec![(key.as_CFType(), CFBoolean::true_value().as_CFType())];
        if let Some((target, all)) = all_apps_option() {
            pairs.push((target.as_CFType(), all.as_CFType()));
        }
        let opts = CFDictionary::from_CFType_pairs(&pairs);
        AXIsProcessTrustedWithOptions(opts.as_concrete_TypeRef() as *const c_void);
    }
}

/// Removes EcoPrompt's own entry from the Accessibility list (no other app's).
pub fn clear_stale_permission(bundle_id: &str) {
    match std::process::Command::new("/usr/bin/tccutil").args(["reset", "Accessibility", bundle_id]).status() {
        Ok(s) => log::info!("widget: cleared old accessibility entry, ok={}", s.success()),
        Err(e) => log::warn!("widget: could not clear old accessibility entry: {e}"),
    }
}

/// Opens System Settings at the list EcoPrompt has to be in (only when the user asks for
/// it). This link leads to the right list on 27.3+ too, whatever Apple calls it there.
pub fn open_settings() {
    let _ = std::process::Command::new("open")
        .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
        .spawn();
}

pub fn app_name(pid: i32) -> Option<String> {
    NSRunningApplication::runningApplicationWithProcessIdentifier(pid)
        .and_then(|a| a.localizedName())
        .map(|n| n.to_string())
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
    if !set.contains(&pid) {
        let key = CFString::new("AXManualAccessibility");
        let err = unsafe { AXUIElementSetAttributeValue(app.0, key.as_concrete_TypeRef(), CFBoolean::true_value().as_CFTypeRef()) };
        // Not allowed in this app yet: ask again once the user has allowed it.
        if err != AX_ERR_API_DISABLED {
            set.insert(pid);
        }
    }
    app
}

/// macOS 27.3+: the user has not (yet) allowed EcoPrompt to control this app.
fn blocked(app: &Owned) -> bool {
    let key = CFString::new("AXRole");
    let mut out: CFTypeRef = std::ptr::null();
    let err = unsafe { AXUIElementCopyAttributeValue(app.0, key.as_concrete_TypeRef(), &mut out) };
    drop(Owned(out));
    err == AX_ERR_API_DISABLED
}

/// The text box `probe` last found (never a password field), kept so that reading it later
/// reads that exact box. Clicking the widget's own button is a click too: without this, the
/// next lookup hit-tests whatever is under the mouse, which in apps that do not report a
/// focused element is often not the text box, and the widget then opened empty.
static LAST_FIELD: Mutex<Option<(i32, Owned)>> = Mutex::new(None);

fn last_field(pid: i32) -> Option<Owned> {
    let guard = LAST_FIELD.lock().unwrap();
    match guard.as_ref() {
        Some((p, el)) if *p == pid => Some(el.clone()),
        _ => None,
    }
}

/// Drop the remembered text box (the widget was turned off).
pub fn forget_field() {
    *LAST_FIELD.lock().unwrap() = None;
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

/// Seconds since the user last pressed a mouse button.
fn secs_since_click() -> f64 {
    let l = unsafe { CGEventSourceSecondsSinceLastEventType(HID_SYSTEM_STATE, EV_LEFT_MOUSE_DOWN) };
    let r = unsafe { CGEventSourceSecondsSinceLastEventType(HID_SYSTEM_STATE, EV_RIGHT_MOUSE_DOWN) };
    l.min(r)
}

fn mouse_location() -> Option<(f64, f64)> {
    let src = CGEventSource::new(CGEventSourceStateID::HIDSystemState).ok()?;
    let p = CGEvent::new(src).ok()?.location();
    Some((p.x, p.y))
}

/// The text box under a screen point (or one of its ancestors), via the accessibility
/// hit-test. Works in apps that never report a focused element.
fn hit_text_element(app: &Owned, x: f64, y: f64) -> Option<Owned> {
    let mut out: CFTypeRef = std::ptr::null();
    let err = unsafe { AXUIElementCopyElementAtPosition(app.0, x as f32, y as f32, &mut out) };
    if err != 0 || out.is_null() {
        return None;
    }
    let mut el = Owned(out);
    for _ in 0..8 {
        if str_attr(&el, "AXRole").map(|r| is_text_role(&r)).unwrap_or(false) {
            return Some(el);
        }
        el = attr(&el, "AXParent")?;
    }
    None
}

/// Some apps (Chrome page content, the ChatGPT app, parts of VS Code) don't report their
/// focused element through `AXFocusedUIElement`, though the text box is in their window.
/// For those we search the window for a text box whose `AXFocused` is true. That costs
/// 60-90 ms, so it runs only just after the user clicked or typed (or switched app),
/// at most every 400 ms, and the result is cached and re-checked cheaply.
struct Search {
    pid: i32,
    /// When this app became the frontmost one we are tracking.
    switched_at: Instant,
    at: Instant,
    cached: Option<Owned>,
    cached_at: Instant,
    /// Found by the focus search (so `AXFocused` must stay true); hit-tested elements
    /// are kept until the next click instead.
    needs_focus: bool,
}
fn fresh(pid: i32) -> Search {
    Search { pid, switched_at: Instant::now(), at: Instant::now() - Duration::from_secs(60), cached: None, cached_at: Instant::now(), needs_focus: false }
}
static SEARCH: Mutex<Option<Search>> = Mutex::new(None);
const SEARCH_BUDGET_NODES: usize = 3000;
const SEARCH_DEADLINE: Duration = Duration::from_millis(250);

/// When to run the (80-100 ms) window search for an app that gave us no text box.
/// Measured on Claude and VS Code: the box is in the window tree but the search only
/// ran at app switch and after clicks, so a box that gained focus a moment later (or
/// whose tree was still being built) was missed until the next click.
///  - never more often than every 400 ms;
///  - right after a click or key press: yes;
///  - for the first 10 s after switching to the app: every 1.5 s;
///  - afterwards: every 5 s while the user is active (input in the last minute),
///    every 30 s when idle.
pub(crate) fn search_due(since_switch: Duration, since_last: Duration, input_2s: bool, input_60s: bool) -> bool {
    if since_last <= Duration::from_millis(400) {
        return false;
    }
    if input_2s {
        return true;
    }
    if since_switch < Duration::from_secs(10) {
        return since_last >= Duration::from_millis(1500);
    }
    since_last >= if input_60s { Duration::from_secs(5) } else { Duration::from_secs(30) }
}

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

fn same_element(a: &Owned, b: &Owned) -> bool {
    unsafe { core_foundation::base::CFEqual(a.0, b.0) != 0 }
}

fn search_window(app: &Owned) -> Option<Owned> {
    let deadline = Instant::now() + SEARCH_DEADLINE;
    let mut nodes = 0;
    // The focused window first, then the main window and every other window (some apps
    // keep their chat box in a window that is not reported as focused). A window already
    // searched is not searched again (that tripled the cost: 250 ms instead of ~90 ms).
    let mut done: Vec<Owned> = Vec::new();
    for name in ["AXFocusedWindow", "AXMainWindow"] {
        if let Some(win) = attr(app, name) {
            if done.iter().any(|d| same_element(d, &win)) {
                continue;
            }
            if let Some(f) = find_focused_text(&win, 0, &mut nodes, deadline) {
                return Some(f);
            }
            done.push(win);
        }
    }
    let wins = attr(app, "AXWindows")?;
    unsafe {
        use core_foundation::array::{CFArrayGetCount, CFArrayGetValueAtIndex};
        let arr = wins.0 as core_foundation::array::CFArrayRef;
        for i in 0..CFArrayGetCount(arr) {
            let w = CFArrayGetValueAtIndex(arr, i) as CFTypeRef;
            CFRetain(w);
            let w = Owned(w);
            if done.iter().any(|d| same_element(d, &w)) {
                continue;
            }
            if let Some(f) = find_focused_text(&w, 0, &mut nodes, deadline) {
                return Some(f);
            }
        }
    }
    None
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
    let st = guard.get_or_insert_with(|| fresh(pid));
    if st.pid != pid {
        *st = fresh(pid);
    }
    // A click since we cached: look again at what is under the mouse.
    let clicked_since_cache = secs_since_click() < st.cached_at.elapsed().as_secs_f64();
    if clicked_since_cache || (st.cached.is_none() && secs_since_click() < 2.0 && st.at.elapsed() > Duration::from_millis(250)) {
        st.at = Instant::now();
        st.cached_at = Instant::now();
        st.cached = mouse_location().and_then(|(x, y)| hit_text_element(app, x, y));
        st.needs_focus = false;
        if let Some(c) = &st.cached {
            return Ok(c.clone());
        }
    }
    if let Some(c) = &st.cached {
        let alive = point_attr(c, "AXPosition").is_some() && (!st.needs_focus || attr_true(c, "AXFocused"));
        if alive {
            return Ok(c.clone());
        }
        st.cached = None;
    }
    if search_due(st.switched_at.elapsed(), st.at.elapsed(), recent_input(2.0), recent_input(60.0)) {
        st.at = Instant::now();
        if let Some(f) = search_window(app) {
            st.cached = Some(f.clone());
            st.cached_at = Instant::now();
            st.needs_focus = true;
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
    if blocked(&app) {
        return Err(format!("{name}: macOS has not allowed EcoPrompt in this app"));
    }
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
    *LAST_FIELD.lock().unwrap() = if secure { None } else { Some((pid, el.clone())) };
    Ok(Field { rect: Rect { x: p.x, y: p.y, w: s.width, h: s.height }, secure, pid: pid as i64 })
}

/// Current contents of the focused field: to pre-fill the widget when the user opens it, and
/// to confirm an Insert. Never for secure fields, never logged. Order: the focused element
/// the app reports, the box `probe` last found, then a fresh search.
pub fn field_text(pid: i32) -> Option<String> {
    str_attr(&text_box(pid)?, "AXValue")
}

/// Puts text in the focused field without the keyboard. Needed when the user allowed only
/// some apps (macOS 27.3+), where macOS can drop simulated key presses. True means the app
/// accepted it, not that the text is there: check with `field_text`.
pub fn write_field(pid: i32, text: &str, replace: bool) -> bool {
    let Some(el) = text_box(pid) else { return false };
    let key = CFString::new(if replace { "AXValue" } else { "AXSelectedText" });
    let val = CFString::new(text);
    unsafe { AXUIElementSetAttributeValue(el.0, key.as_concrete_TypeRef(), val.as_CFTypeRef()) == 0 }
}

/// The focused text box of `pid`, never a password field.
fn text_box(pid: i32) -> Option<Owned> {
    let app = app_element(pid);
    let is_text = |el: &Owned| str_attr(el, "AXRole").map(|r| is_text_role(&r)).unwrap_or(false);
    let el = attr(&app, "AXFocusedUIElement")
        .filter(|e| is_text(e))
        .or_else(|| last_field(pid).filter(|e| is_text(e)))
        .or_else(|| focused_text_element(pid, &app).ok())?;
    if str_attr(&el, "AXSubrole").as_deref() == Some("AXSecureTextField") {
        return None;
    }
    Some(el)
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


// ── Non-activating panel ─────────────────────────────────────────────────────
// The widget window is converted to an NSPanel with the "non-activating" style, like
// Spotlight or Alfred. Typing into it then does not activate EcoPrompt, so the app you
// are working in stays frontmost (and EcoPrompt's main window never pops forward), and
// it can float over full-screen apps. All AppKit calls must run on the main thread.

extern "C-unwind" fn yes(_this: &AnyObject, _cmd: Sel) -> Bool {
    Bool::YES
}
extern "C-unwind" fn no(_this: &AnyObject, _cmd: Sel) -> Bool {
    Bool::NO
}

static PANEL_CLASS: OnceLock<Option<&'static AnyClass>> = OnceLock::new();

/// `target_size` is the instance size of the window class being converted. objc2 requires
/// the old and new class sizes to be equal, so the subclass is padded with spare ivars
/// when the window class (tao's) is larger than NSPanel.
fn panel_class(target_size: usize) -> Option<&'static AnyClass> {
    *PANEL_CLASS.get_or_init(|| {
        let ns_panel = AnyClass::get(c"NSPanel")?;
        let mut b = ClassBuilder::new(c"EcoWidgetPanel", ns_panel)?;
        let word = std::mem::size_of::<usize>();
        let base = ns_panel.instance_size();
        if target_size > base && (target_size - base) % word == 0 {
            for i in 0..(target_size - base) / word {
                let name = std::ffi::CString::new(format!("_ecoPad{i}")).ok()?;
                b.add_ivar::<usize>(&name);
            }
        }
        unsafe {
            b.add_method(sel!(canBecomeKeyWindow), yes as extern "C-unwind" fn(_, _) -> Bool);
            b.add_method(sel!(canBecomeMainWindow), no as extern "C-unwind" fn(_, _) -> Bool);
        }
        Some(b.register())
    })
}

fn raw(w: &WebviewWindow) -> Option<&'static AnyObject> {
    let p = w.ns_window().ok()? as *mut AnyObject;
    if p.is_null() { None } else { Some(unsafe { &*p }) }
}

/// Main thread only.
pub fn init_window(w: &WebviewWindow) {
    let Some(win) = raw(w) else { return };
    let Some(cls) = panel_class(win.class().instance_size()) else {
        log::warn!("widget: could not create panel class; falling back to a normal window");
        return;
    };
    if cls.instance_size() != win.class().instance_size() {
        log::warn!("widget: panel class size {} differs from window class size {}; not converting", cls.instance_size(), win.class().instance_size());
        return;
    }
    unsafe {
        AnyObject::set_class(win, cls);
        let mask: usize = msg_send![win, styleMask];
        let _: () = msg_send![win, setStyleMask: mask | (1usize << 7)]; // NSWindowStyleMaskNonactivatingPanel
        let _: () = msg_send![win, setFloatingPanel: Bool::YES];
        let _: () = msg_send![win, setBecomesKeyOnlyIfNeeded: Bool::YES];
        let _: () = msg_send![win, setHidesOnDeactivate: Bool::NO];
        let _: () = msg_send![win, setLevel: 25isize]; // NSStatusWindowLevel: above full-screen apps
        // CanJoinAllSpaces | IgnoresCycle | FullScreenAuxiliary
        let _: () = msg_send![win, setCollectionBehavior: (1usize << 0) | (1usize << 6) | (1usize << 8)];
    }
    log::info!("widget: window converted to a non-activating panel");
}

/// Main thread only. Shows without taking key or activating the app.
pub fn show(w: &WebviewWindow) {
    if let Some(win) = raw(w) {
        unsafe {
            let _: () = msg_send![win, orderFrontRegardless];
        }
    }
}

/// Main thread only.
pub fn hide(w: &WebviewWindow) {
    if let Some(win) = raw(w) {
        unsafe {
            let _: () = msg_send![win, orderOut: std::ptr::null::<AnyObject>()];
        }
    }
}

/// Main thread only. Gives the panel keyboard focus (without activating the app).
pub fn focus_for_input(w: &WebviewWindow) {
    if let Some(win) = raw(w) {
        unsafe {
            let _: () = msg_send![win, makeKeyWindow];
            let k: Bool = msg_send![win, isKeyWindow];
            log::debug!("widget: makeKeyWindow -> isKey={}", k.as_bool());
        }
    }
}

/// Main thread only.
pub fn is_key(w: &WebviewWindow) -> bool {
    raw(w)
        .map(|win| {
            let k: Bool = unsafe { msg_send![win, isKeyWindow] };
            k.as_bool()
        })
        .unwrap_or(false)
}

/// The panel never needs releasing: hiding and re-showing it hands key back to the app.
pub fn release_focus(_w: &WebviewWindow) {}

#[cfg(test)]
mod rules {
    use super::search_due;
    use std::time::Duration as D;

    #[test]
    fn search_never_runs_more_than_every_400ms() {
        assert!(!search_due(D::from_secs(1), D::from_millis(300), true, true));
        assert!(!search_due(D::from_secs(60), D::from_millis(400), true, true));
    }

    #[test]
    fn search_runs_right_after_a_click_or_key() {
        assert!(search_due(D::from_secs(60), D::from_millis(500), true, true));
    }

    #[test]
    fn search_retries_every_1500ms_for_10s_after_switching_app() {
        assert!(!search_due(D::from_secs(2), D::from_millis(1000), false, false));
        assert!(search_due(D::from_secs(2), D::from_millis(1500), false, false));
        assert!(search_due(D::from_secs(9), D::from_millis(1600), false, false));
    }

    #[test]
    fn search_backs_off_after_10s_and_when_idle() {
        assert!(!search_due(D::from_secs(11), D::from_millis(4900), false, true));
        assert!(search_due(D::from_secs(11), D::from_secs(5), false, true));
        assert!(!search_due(D::from_secs(11), D::from_secs(29), false, false));
        assert!(search_due(D::from_secs(11), D::from_secs(30), false, false));
    }
}

#[cfg(test)]
mod live {
    use super::*;

    fn all_text(el: &Owned, depth: usize, nodes: &mut usize, out: &mut Vec<Owned>) {
        if *nodes > 4000 || depth > 40 {
            return;
        }
        *nodes += 1;
        if str_attr(el, "AXRole").map(|r| is_text_role(&r)).unwrap_or(false) {
            out.push(el.clone());
        }
        if let Some(kids) = attr(el, "AXChildren") {
            unsafe {
                use core_foundation::array::{CFArrayGetCount, CFArrayGetValueAtIndex};
                let arr = kids.0 as core_foundation::array::CFArrayRef;
                for i in 0..CFArrayGetCount(arr) {
                    let c = CFArrayGetValueAtIndex(arr, i) as CFTypeRef;
                    CFRetain(c);
                    all_text(&Owned(c), depth + 1, nodes, out);
                }
            }
        }
    }

    /// Hit-test the center of every text box in the app's focused window.
    #[test]
    #[ignore]
    fn live_hit_all() {
        let pid: i32 = std::env::var("ECO_LIVE_PID").expect("set ECO_LIVE_PID").parse().unwrap();
        let app = app_element(pid);
        let Some(win) = attr(&app, "AXFocusedWindow").or_else(|| attr(&app, "AXMainWindow")) else { println!("no window"); return };
        let (mut nodes, mut found) = (0, vec![]);
        all_text(&win, 0, &mut nodes, &mut found);
        println!("text boxes found by tree walk: {}", found.len());
        for e in found {
            let (Some(p), Some(sz)) = (point_attr(&e, "AXPosition"), size_attr(&e, "AXSize")) else { continue };
            let (cx, cy) = (p.x + sz.width / 2.0, p.y + sz.height / 2.0);
            let hit = hit_text_element(&app, cx, cy).and_then(|h| Some((point_attr(&h, "AXPosition")?, size_attr(&h, "AXSize")?)));
            println!("  box {:.0},{:.0} {:.0}x{:.0} -> hit-test at center: {}", p.x, p.y, sz.width, sz.height,
                match hit { Some((hp, hs)) => format!("{:.0},{:.0} {:.0}x{:.0}", hp.x, hp.y, hs.width, hs.height), None => "NOTHING".into() });
        }
    }

    /// Dev diagnostic: walk the app's windows and list elements that look editable
    /// (have AXSelectedTextRange, or an AXEditableAncestor) with their role and size.
    /// Roles and sizes only. `ECO_LIVE_PID=<pid> cargo test live_dump -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn live_dump() {
        let pid: i32 = std::env::var("ECO_LIVE_PID").expect("set ECO_LIVE_PID").parse().unwrap();
        let app = app_element(pid);
        let mut seen = 0usize;
        let mut roles = std::collections::BTreeMap::<String, usize>::new();
        fn walk(el: &Owned, d: usize, seen: &mut usize, roles: &mut std::collections::BTreeMap<String, usize>) {
            if *seen > 6000 || d > 40 { return; }
            *seen += 1;
            let role = str_attr(el, "AXRole").unwrap_or_else(|| "?".into());
            *roles.entry(role.clone()).or_default() += 1;
            let sel = attr(el, "AXSelectedTextRange").is_some();
            let anc = attr(el, "AXEditableAncestor").is_some();
            if sel || anc || is_text_role(&role) {
                let sz = size_attr(el, "AXSize").map(|s| (s.width as i64, s.height as i64));
                println!("  d={d} role={role} subrole={} selRange={sel} editableAncestor={anc} focused={} size={sz:?}",
                    str_attr(el, "AXSubrole").unwrap_or_default(), attr_true(el, "AXFocused"));
            }
            if let Some(kids) = attr(el, "AXChildren") {
                unsafe {
                    use core_foundation::array::{CFArrayGetCount, CFArrayGetValueAtIndex};
                    let arr = kids.0 as core_foundation::array::CFArrayRef;
                    for i in 0..CFArrayGetCount(arr) {
                        let c = CFArrayGetValueAtIndex(arr, i) as CFTypeRef;
                        CFRetain(c);
                        walk(&Owned(c), d + 1, seen, roles);
                    }
                }
            }
        }
        for name in ["AXFocusedWindow", "AXMainWindow"] {
            if let Some(w) = attr(&app, name) { println!("{name}:"); walk(&w, 0, &mut seen, &mut roles); break; }
        }
        println!("nodes={seen} roles={roles:?}");
        let t = Instant::now();
        let r = search_window(&app);
        println!("search_window (250 ms budget): found={} in {} ms", r.is_some(), t.elapsed().as_millis());
        for name in ["AXFocusedWindow", "AXMainWindow"] {
            if let Some(w) = attr(&app, name) {
                let (t, mut n) = (Instant::now(), 0usize);
                let r = find_focused_text(&w, 0, &mut n, Instant::now() + Duration::from_secs(10));
                println!("{name}: unlimited-time search found={} nodes={n} in {} ms", r.is_some(), t.elapsed().as_millis());
            }
        }
    }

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
        println!("second probe, cached ({} ms): {:?}", t1.elapsed().as_millis(), second.as_ref().map(|f| (f.rect, f.secure)));
        if let Ok(f) = second {
            let app = app_element(pid);
            let (cx, cy) = (f.rect.x + f.rect.w / 2.0, f.rect.y + f.rect.h / 2.0);
            let hit = hit_text_element(&app, cx, cy).and_then(|e| Some((point_attr(&e, "AXPosition")?, size_attr(&e, "AXSize")?)));
            println!("hit-test at field center ({cx:.0},{cy:.0}): {:?}", hit.map(|(p, s)| (p.x, p.y, s.width, s.height)));
        }
    }
}
