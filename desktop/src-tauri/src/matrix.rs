//! Dev-only trace for the widget test matrix (`desktop/docs/WIDGET-MATRIX.md`).
//!
//! Off unless `ECOPROMPT_MATRIX=1`. When on, appends one JSON object per line to
//! `matrix.jsonl` in the app log dir. `scripts/matrix.mjs` adds row markers to the same
//! file and turns the whole thing into a table.
//!
//! Privacy: this module only accepts typed, closed-shape fields (numbers, booleans, short
//! role/size/outcome strings, the app's display name). It never takes prompt, clipboard
//! or field text. Free-form reason strings go through `scrub_reason`, which drops the
//! accessibility description of the field (the only free text in them).

use serde_json::{json, Map, Value};
use std::io::Write;
use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

static PATH: OnceLock<Option<PathBuf>> = OnceLock::new();

/// Call once at startup with the app log dir.
pub fn init(log_dir: Option<PathBuf>) {
    let on = std::env::var("ECOPROMPT_MATRIX").map(|v| v == "1").unwrap_or(false);
    let path = if on { log_dir.map(|d| d.join("matrix.jsonl")) } else { None };
    if let Some(p) = &path {
        log::info!("widget matrix trace on: {}", p.display());
    }
    let _ = PATH.set(path);
}

pub fn enabled() -> bool {
    matches!(PATH.get(), Some(Some(_)))
}

/// Append `{"t":<epoch ms>,"ev":kind, ...fields}`. `fields` must be a JSON object.
pub fn event(kind: &str, fields: Value) {
    let Some(Some(path)) = PATH.get() else { return };
    let mut obj = Map::new();
    obj.insert("t".into(), json!(now_ms()));
    obj.insert("ev".into(), json!(kind));
    if let Value::Object(m) = fields {
        for (k, v) in m {
            obj.insert(k, v);
        }
    }
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(f, "{}", Value::Object(obj));
    }
}

fn now_ms() -> u128 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
}

/// Drop the `desc="..."` part of a probe reason (it is the field's accessibility label,
/// the one piece of free text in those strings), keep app, role, subrole, size, verdict.
pub fn scrub_reason(why: &str) -> String {
    match why.find(" desc=") {
        Some(i) => match why[i..].find(" size=") {
            Some(j) => format!("{}{}", &why[..i], &why[i + j..]),
            None => why[..i].to_string(),
        },
        None => why.to_string(),
    }
}

/// The same reason without the app's name, for the normal app log, which must never name
/// the apps the user has open.
pub fn log_reason(why: &str) -> String {
    let s = scrub_reason(why);
    match s.split_once(": ") {
        Some((_, rest)) => rest.to_string(),
        None => s,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn log_reason_has_no_app_name_or_label() {
        assert_eq!(log_reason("Claude: focused element is AXWebArea"), "focused element is AXWebArea");
        assert_eq!(log_reason(r#"Notes: role=AXTextArea subrole= desc="Message Jo" size=None -> no position/size"#), "role=AXTextArea subrole= size=None -> no position/size");
        assert_eq!(log_reason("unsupported platform"), "unsupported platform");
    }

    #[test]
    fn scrub_removes_description_keeps_roles_and_size() {
        let s = scrub_reason(r#"Claude: role=AXTextField subrole=AXSearchField desc="my secret label" size=Some((249, 46)) -> search field skipped"#);
        assert_eq!(s, "Claude: role=AXTextField subrole=AXSearchField size=Some((249, 46)) -> search field skipped");
        assert!(!s.contains("secret"));
    }

    #[test]
    fn scrub_passes_plain_reasons_and_cuts_unterminated_desc() {
        assert_eq!(scrub_reason("Code: focused element is AXWebArea (no text box found in the window)"), "Code: focused element is AXWebArea (no text box found in the window)");
        assert_eq!(scrub_reason(r#"X: role=AXGroup desc="oops"#), "X: role=AXGroup");
    }

    #[test]
    fn off_by_default_writes_nothing() {
        // PATH is never set in unit tests, so event() must be a silent no-op.
        event("probe", json!({"app": "x"}));
        assert!(!enabled());
    }
}
