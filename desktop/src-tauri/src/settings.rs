//! Small JSON settings file in the OS config dir (never sent anywhere).

use serde::{Deserialize, Serialize};
use std::{fs, path::Path};

pub const DEFAULT_SHORTCUT: &str = "CommandOrControl+Shift+E";
pub const DEFAULT_PANEL_SHORTCUT: &str = "CommandOrControl+Shift+O";

/// Version of the sharing question (`#share-ask`). Raise it whenever more is sent, or sent more
/// often, than the last wording said: everyone who said yes is then asked again.
/// 1 = Insert only (0.3.3 and earlier, saved without a version). 2 = also Optimize in the main window.
pub const SHARE_QUESTION: u32 = 2;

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
    /// The saved answer about sharing anonymous token counts. Read it through `sharing()`.
    pub share_token_counts: Option<bool>,
    /// Which `SHARE_QUESTION` that answer was given to; 0 in files from before it existed.
    pub share_question: u32,
    /// Check for updates once a week (GET of latest.json only). Off by default.
    pub weekly_update_check: bool,
    /// Unix seconds of the last automatic update check.
    pub last_update_check: u64,
    /// Show what was saved when an AI session ends (water.rs).
    pub water_notes: bool,
    /// Light or dark, picked with the switch in the top bar. None = follow the computer.
    pub theme: Option<tauri::Theme>,
}

impl Default for Settings {
    fn default() -> Self {
        Self { shortcut: DEFAULT_SHORTCUT.into(), energy_idle_w: None, energy_max_w: None, debug_logging: false, seen_welcome: false, hide_dock_when_closed: false, widget_enabled: true, panel_shortcut: DEFAULT_PANEL_SHORTCUT.into(), share_token_counts: None, share_question: 0, weekly_update_check: false, last_update_check: 0, water_notes: true, theme: None }
    }
}

impl Settings {
    /// The answer that counts today. None = ask, and send nothing. A yes to an older question
    /// does not cover this one; a no always stands.
    pub fn sharing(&self) -> Option<bool> {
        match self.share_token_counts {
            Some(true) if self.share_question < SHARE_QUESTION => None,
            answer => answer,
        }
    }

    pub fn set_sharing(&mut self, share: bool) {
        self.share_token_counts = Some(share);
        self.share_question = SHARE_QUESTION;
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
    fn a_yes_from_before_the_new_question_is_asked_again_but_a_no_stands() {
        let old = |json: &str| serde_json::from_str::<Settings>(json).unwrap().sharing();
        assert_eq!(old(r#"{"share_token_counts": true}"#), None);
        assert_eq!(old(r#"{"share_token_counts": false}"#), Some(false));
        assert_eq!(old("{}"), None);
        let mut s: Settings = serde_json::from_str(r#"{"share_token_counts": true}"#).unwrap();
        s.set_sharing(true);
        let again: Settings = serde_json::from_str(&serde_json::to_string(&s).unwrap()).unwrap();
        assert_eq!(again.sharing(), Some(true));
        s.set_sharing(false);
        assert_eq!(s.sharing(), Some(false));
    }

    #[test]
    fn roundtrip() {
        let dir = std::env::temp_dir().join(format!("eco-settings-rt-{}", std::process::id()));
        let p = dir.join("settings.json");
        let s = Settings { shortcut: "Alt+Shift+O".into(), energy_idle_w: Some(5.0), energy_max_w: None, debug_logging: true, seen_welcome: true, hide_dock_when_closed: true, widget_enabled: false, panel_shortcut: "Alt+Shift+P".into(), share_token_counts: Some(true), share_question: SHARE_QUESTION, weekly_update_check: true, last_update_check: 1_700_000_000, water_notes: false, theme: Some(tauri::Theme::Dark) };
        save(&p, &s).unwrap();
        assert_eq!(load(&p), s);
        assert!(!dir.join("settings.json.tmp").exists());
        let _ = fs::remove_dir_all(&dir);
    }
}
