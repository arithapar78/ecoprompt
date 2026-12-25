# EcoPrompt Desktop

Mac + Windows app (Tauri 2). Separate product from the Chrome extension in `../extension/` (never edit the extension from here).

## Setup (Mac)

```sh
# Rust (once)
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
source "$HOME/.cargo/env"
rustup target add aarch64-apple-darwin x86_64-apple-darwin   # for universal builds

cd desktop
npm install
```

Requires Node 20+ and Xcode Command Line Tools (`xcode-select --install`).

## Run

```sh
npm run tauri dev        # first run compiles ~345 crates (about 1 min)
```

## Icons

```sh
npm run tauri icon -- ../design/logo/app-icon.svg   # then discard the ios/ and android/ folders
# extension icons and other single sizes: write to a scratch folder, then copy into place
npm run tauri icon -- ../design/logo/small.svg --png 16 -o /tmp/icons               # also 32
npm run tauri icon -- ../design/logo/extension-icon.svg --png 48 -o /tmp/icons      # 512 = extension/assets/logo.png
npm run tauri icon -- ../design/logo/extension-icon-128.svg --png 128 -o /tmp/icons
```

Windows builds run through GitHub Actions (added in Phase 4).

## Optimizer sync and tests

```sh
npm run sync:optimizer   # copy extension/lib optimizer into src/vendor/optimizer (never hand-edit)
npm test                 # parity test: vendored copy vs extension originals
node ../extension/test/optimizer-test.js   # extension's own tests (run from repo root: node extension/test/optimizer-test.js)
```

## Tray and quick optimize

- Runs from the menu bar / tray. Closing the window hides it; Quit is in the tray menu. On Mac the Dock icon stays by default so the app is always reachable (Settings can hide it).
- Light or dark: the sun and moon button at the top right of the window switches the whole app (window, widget, menu bar panel, toast). Until it is used, and again when "Match my computer's light or dark mode" is ticked in Settings, the app follows the computer.
- Default shortcut `Cmd+Shift+E` (Mac) / `Ctrl+Shift+E` (Windows); change it under Settings in the main window. Stored in `settings.json` in the app config dir.
- Flow: Rust reads the clipboard, asks the (hidden) webview to run the rules optimizer, writes the result back, shows a toast with Undo (30 s). Clipboard only: no keystroke simulation, so no Accessibility permission.
- Logs: `~/Library/Logs/com.learntav.ecoprompt/`. `ECOPROMPT_DEBUG=1` for debug level. Prompt text is never logged.
- Rust tests: `cd src-tauri && cargo test`. Tray icon source: `../design/logo/mark.svg` at 44 px (black on transparent).

## Menu bar panel and widget

- Click the EcoPrompt icon in the menu bar (Mac) or tray (Windows) to drop down a small optimizer; right-click for the menu. `Cmd/Ctrl+Shift+O` opens the same panel (Settings can change it). Insert pastes into the app that was in front; if that is not possible it copies instead.
- Closing the main window keeps EcoPrompt running in the menu bar. **Quit** stops it.
- Linux: the panel is Copy-only (no Insert, no floating widget; Wayland blocks reading and typing into other apps).

## Privacy: what the desktop app sends

- Your prompts and clipboard never leave your computer.
- **Opt-in anonymous token counts.** The first time the main window opens, the app asks once (Yes, share counts / No thanks). People who said yes in 0.3.3 or earlier are asked again, because the main window now counts too; until they answer, nothing is sent. Only if you say yes, each Optimize in the main window, and each Insert from the widget or menu bar panel, sends numbers: random anonymous ID, date and time, tokens and characters before and after, level, platform, source (main window, widget or menu bar), whether it was inserted or copied, app version. Never text, app names, window titles or URLs. Turn it off, or reset the anonymous ID, in Settings.
- Update checks: only when you click Check for updates (or, if you opt in, once a week): one GET of `latest.json` from GitHub.
- Policy: https://learntav.com/ai-tools/power-tracker/privacy.html#desktop

## Energy monitor

- `src-tauri/src/energy_model.rs` holds every constant and the formulas (header comment). Estimate only: `P_idle + cpu_util × (P_max − P_idle)`; apps get a share of the dynamic part by CPU share.
- `ai_apps.rs` maps process names to groups (exact match on the normalized name; macOS `… Helper (…)` processes roll up to the parent).
- `monitor.rs` samples every 30 s (CPU + process list only). Window hidden → still samples, doesn't push to the webview.
- History: `history.json` (2,880-entry ring, extension-compatible `{ts, watts, site}` + `apps`) and `daily.json` (90 days, Wh per group) in the app data dir (Mac: `~/Library/Application Support/com.learntav.ecoprompt/`). Flushed at most once a minute and on quit, always atomically (temp + rename).
- Mac laptops on battery also show "measured (battery)" from `ioreg` (no sudo). macOS refreshes that reading roughly once a minute, so it repeats across 30 s samples.
- Idle/Max watts are editable under Settings.

## Build and release

```sh
npm run check:versions                       # package.json / tauri.conf.json / Cargo.toml / Cargo.lock must agree
npm run version:set -- 0.2.0                 # change the version everywhere (package.json is the source)
npm run tauri build -- --target universal-apple-darwin
# -> src-tauri/target/universal-apple-darwin/release/bundle/dmg/EcoPrompt_<version>_universal.dmg
```

- Building the DMG from a terminal that cannot control Finder fails at "AppleEvent timed out". Run with `CI=true npm run tauri build -- …`; this only skips the DMG window layout.
- Windows builds only through GitHub Actions: `.github/workflows/desktop-release.yml` (repo root).
- **Release flow:** bump the version (`npm run version:set -- X.Y.Z`), `npm run check:versions`, commit, then `git tag desktop-vX.Y.Z && git push origin desktop-vX.Y.Z`. The workflow creates a draft release, builds the Mac `.dmg` and Windows `-setup.exe` (NSIS; no `.msi`, WiX rejects versions like `0.3.0-beta`), uploads `SHA256SUMS.txt`, checks the assets, and **publishes** the release. A version with a hyphen (e.g. `0.2.0-beta`) is published as a prerelease, which the website ignores. Re-pushing the same tag cleans up any stale draft first.
- Builds are unsigned: see [docs/INSTALL-UNSIGNED.md](docs/INSTALL-UNSIGNED.md).

## Tests

```sh
npm test                        # optimizer parity (vendored vs extension) + log-privacy
(cd src-tauri && cargo test)    # energy model, apps, history, atomic write, battery parser, quick-optimize
node ../extension/test/optimizer-test.js   # from the repo root: node extension/test/optimizer-test.js
```

## Debugging

Hidden diagnostics panel: **Cmd/Ctrl+Shift+D** (version, optimizer commit, energy constants, last 10 samples, own CPU, last 20 log lines, "Copy diagnostics"). Full guide, log paths and a symptom table: [docs/DEBUGGING.md](docs/DEBUGGING.md).
