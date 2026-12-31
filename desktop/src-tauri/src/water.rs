//! "Water saved": how much electricity each kind of saving avoided (an estimate, see
//! `extension/lib/water-saved.js`), and one short note when an AI session ends. A session ends
//! when an AI app that was open at the last saving quits, or 30 minutes after the last saving.
//! Numbers only, kept in water.json on this computer and never sent. No prompt text, and app
//! names are only compared in memory.

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

const KINDS: [&str; 4] = ["thinking", "local", "short", "trim"];
const IDLE: Duration = Duration::from_secs(30 * 60);
/// More than any single saving can be; the page sending us a bigger number is a bug.
const MAX_WH: f64 = 10.0;

type ByKind = BTreeMap<String, f64>;

#[derive(Serialize, Deserialize, Default)]
struct Saved {
    by_kind: ByKind,
}

#[derive(Default)]
struct Session {
    by_kind: ByKind,
    seen: HashSet<String>,
    last: Option<Instant>,
    /// AI apps running at the last look.
    apps: HashSet<String>,
}

pub struct Water {
    path: PathBuf,
    total: Mutex<ByKind>,
    session: Mutex<Session>,
}

impl Water {
    pub fn new(dir: &Path) -> Self {
        let path = dir.join("water.json");
        let saved: Saved = std::fs::read_to_string(&path).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
        Self { path, total: Mutex::new(saved.by_kind), session: Mutex::new(Session::default()) }
    }

    fn add(&self, savings: &ByKind, key: &str, now: Instant) {
        let mut s = self.session.lock().unwrap();
        let mut total = self.total.lock().unwrap();
        let mut changed = false;
        for (kind, &wh) in savings {
            if !KINDS.contains(&kind.as_str()) || !wh.is_finite() || wh <= 0.0 || wh > MAX_WH || !s.seen.insert(format!("{kind}:{key}")) {
                continue;
            }
            *s.by_kind.entry(kind.clone()).or_default() += wh;
            *total.entry(kind.clone()).or_default() += wh;
            changed = true;
        }
        if changed {
            s.last = Some(now);
            let json = serde_json::to_vec_pretty(&Saved { by_kind: total.clone() }).unwrap_or_default();
            if let Err(e) = crate::fsutil::write_atomic(&self.path, &json) {
                log::error!("water.json write failed: {e}");
            }
        }
    }

    /// Called at every sample with the AI apps running now. Returns the finished session's
    /// savings when it just ended; `take` empties it.
    fn ended(&self, apps: HashSet<String>, now: Instant) -> Option<ByKind> {
        let mut s = self.session.lock().unwrap();
        let quit = s.apps.iter().any(|a| !apps.contains(a));
        s.apps = apps;
        let idle = s.last.is_some_and(|t| now.duration_since(t) >= IDLE);
        if idle {
            s.last = None;
        }
        ((quit || idle) && !s.by_kind.is_empty()).then(|| s.by_kind.clone())
    }
}

/// From the monitor thread. The wording and the 1 mL limit are in the optimizer's
/// `water-saved.js`, so the main window's page decides whether there is something to show.
pub fn check(app: &AppHandle, ai_apps: HashSet<String>) {
    use tauri::Emitter;
    if let Some(by_kind) = app.state::<Water>().ended(ai_apps, Instant::now()) {
        let _ = app.emit_to("main", "water-session-end", by_kind);
    }
}

#[tauri::command]
pub fn water_save(water: tauri::State<Water>, savings: ByKind, key: String) {
    water.add(&savings, &key, Instant::now());
}

#[tauri::command]
pub fn water_total(water: tauri::State<Water>) -> ByKind {
    water.total.lock().unwrap().clone()
}

/// The page has a note worth showing: start the next session from zero, and show it unless the
/// user switched these notes off.
#[tauri::command]
pub fn water_note(app: AppHandle, water: tauri::State<Water>, message: String) {
    water.session.lock().unwrap().by_kind.clear();
    if crate::settings::load(&crate::settings_path(&app)).water_notes {
        crate::toast(&app, &message, false);
    }
}

#[tauri::command]
pub fn set_water_notes(app: AppHandle, enabled: bool) -> Result<(), String> {
    let path = crate::settings_path(&app);
    let mut s = crate::settings::load(&path);
    s.water_notes = enabled;
    crate::settings::save(&path, &s).map_err(|e| format!("Couldn't save settings: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn one(kind: &str, wh: f64) -> ByKind {
        ByKind::from([(kind.to_string(), wh)])
    }
    fn apps(names: &[&str]) -> HashSet<String> {
        names.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn counts_once_ignores_nonsense_and_survives_a_restart() {
        let dir = std::env::temp_dir().join(format!("eco-water-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let w = Water::new(&dir);
        let now = Instant::now();
        w.add(&one("thinking", 4.0), "a", now);
        w.add(&one("thinking", 4.0), "a", now); // same prompt again
        w.add(&one("local", 0.34), "a", now);
        for bad in [one("other", 1.0), one("trim", f64::NAN), one("trim", -1.0), one("trim", 99.0)] {
            w.add(&bad, "b", now);
        }
        assert_eq!(Water::new(&dir).total.lock().unwrap().values().sum::<f64>(), 4.34);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_session_ends_when_an_ai_app_quits_or_after_half_an_hour() {
        let dir = std::env::temp_dir().join(format!("eco-water-end-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let w = Water::new(&dir);
        let now = Instant::now();
        assert!(w.ended(apps(&["Claude"]), now).is_none());
        assert!(w.ended(apps(&[]), now).is_none()); // quit, but nothing was saved
        w.ended(apps(&["Claude", "Cursor"]), now);
        w.add(&one("thinking", 4.0), "a", now);
        assert!(w.ended(apps(&["Claude", "Cursor"]), now).is_none());
        assert!(w.ended(apps(&["Cursor"]), now).is_some());
        assert!(w.ended(apps(&["Cursor", "Claude"]), now).is_none()); // opening one ends nothing
        assert!(w.ended(apps(&["Cursor", "Claude"]), now + IDLE).is_some());
        assert!(w.ended(apps(&["Cursor", "Claude"]), now + IDLE * 2).is_none()); // once
        let _ = std::fs::remove_dir_all(&dir);
    }
}
