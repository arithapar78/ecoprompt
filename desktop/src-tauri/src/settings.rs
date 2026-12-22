//! Small JSON settings file in the OS config dir (never sent anywhere).

use serde::{Deserialize, Serialize};
use std::{fs, path::Path};

pub const DEFAULT_SHORTCUT: &str = "CommandOrControl+Shift+E";
pub const DEFAULT_PANEL_SHORTCUT: &str = "CommandOrControl+Shift+O";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct Settings {
    pub shortcut: String,
    /// Energy model overrides; None = device-class default.
    pub energy_idle_w: Option<f64>,
    pub energy_max_w: Option<f64>,
    /// Verbose logging (also forced on by ECOPROMPT_DEBUG=1). Never logs prompt text.
    pub debug_logging: bool,
    /// The first-launch welcome toast has been shown.
    pub seen_welcome: bool,
    /// macOS: hide the Dock icon while the main window is closed (menu-bar only).
    /// Off by default so the app stays reachable if the menu-bar icon is hidden.
    pub hide_dock_when_closed: bool,
    /// Floating widget next to the focused text box (needs Accessibility on Mac).
    pub widget_enabled: bool,
    /// Opens the menu bar / tray optimizer panel (fallback when the menu bar icon is hidden).
    pub panel_shortcut: String,
    /// Share anonymous token counts (see telemetry.rs). None = not asked yet; nothing is sent until Some(true).
    pub share_token_counts: Option<bool>,
    /// Check for updates once a week (GET of latest.json only). Off by default.
    pub weekly_update_check: bool,
    /// Unix seconds of the last automatic update check.
    pub last_update_check: u64,
}

impl Default for Settings {
    fn default() -> Self {
        Self { shortcut: DEFAULT_SHORTCUT.into(), energy_idle_w: None, energy_max_w: None, debug_logging: false, seen_welcome: false, hide_dock_when_closed: false, widget_enabled: true, panel_shortcut: DEFAULT_PANEL_SHORTCUT.into(), share_token_counts: None, weekly_update_check: false, last_update_check: 0 }
    }
}

pub fn load(path: &Path) -> Settings {
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save(path: &Path, s: &Settings) -> std::io::Result<()> {
    crate::fsutil::write_atomic(path, &serde_json::to_vec_pretty(s)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_or_corrupt_file_gives_defaults() {
        let dir = std::env::temp_dir().join(format!("eco-settings-{}", std::process::id()));
        let p = dir.join("settings.json");
        assert_eq!(load(&p), Settings::default());
        fs::create_dir_all(&dir).unwrap();
        fs::write(&p, "{not json").unwrap();
        assert_eq!(load(&p), Settings::default());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn roundtrip() {
        let dir = std::env::temp_dir().join(format!("eco-settings-rt-{}", std::process::id()));
        let p = dir.join("settings.json");
        let s = Settings { shortcut: "Alt+Shift+O".into(), energy_idle_w: Some(5.0), energy_max_w: None, debug_logging: true, seen_welcome: true, hide_dock_when_closed: true, widget_enabled: false, panel_shortcut: "Alt+Shift+P".into(), share_token_counts: Some(true), weekly_update_check: true, last_update_check: 1_700_000_000 };
        save(&p, &s).unwrap();
        assert_eq!(load(&p), s);
        assert!(!dir.join("settings.json.tmp").exists());
        let _ = fs::remove_dir_all(&dir);
    }
}
