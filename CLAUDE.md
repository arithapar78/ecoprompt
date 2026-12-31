# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Loading the Extension

There is no build step. Load `extension/` directly as an unpacked extension in Chrome at `chrome://extensions` → "Load unpacked". After any file change, click the refresh icon on the extension card.

## Architecture

This is a Manifest V3 Chrome extension with no external dependencies or bundler.

**Data flow for energy display:**
1. `content/content-script.js` runs on every page and samples DOM/network/media metrics, then posts them to the service worker via `chrome.runtime.sendMessage`. Reporting is **visibility-gated**: nothing is sent unless the tab is visible AND focused (or was visible in the last 60s), and both the sampler and the report timer stop entirely while the tab is hidden. Background tabs generate zero messages and zero timers.
2. `background/service-worker.js` receives metrics, calls `estimateWatts()` for frontend cost, then calls `resolveAIWatts()` to detect the AI platform and compute backend inference cost. Tab URL/title come from an in-memory cache fed by `tabs.onUpdated`/`onActivated`, not a `chrome.tabs.get` per message. The sum (`totalWatts`) is stored in `tabTotalWatts[tabId]` and appended via `appendWatts()`.
3. `app/energy.js` (the Energy tab, in the popup and the full page) polls `GET_METRICS` every 5s and shows `totalWatts` as is: the service worker's number, never its own estimate.
4. The same tab requests `GET_HISTORY` and `GET_DAILY` for the chart, today's totals, the donut and the top sites.

**One page, two sizes.** `app/index.html` is both the toolbar popup (`?popup`) and the full page (`options_page`). It mirrors the desktop app: same element ids, same optimizer markup, same component styles.

**In-page widget.** `content/widget.js` runs on every page and shows a button next to the focused text box (textarea, text input, rich editor). A click opens `widget/widget.html` in a frame inside a closed shadow root. The text box is read only after that click and a yes to a question the panel asks once (`ECO_WIDGET_QUESTION`; Chrome Web Store rule: consent inside the product before reading); text travels over a `chrome.runtime` port guarded by a one-time token, never `postMessage`. It skips password fields and fields the page marks as payment, one-time code or search. On by default (`ecoPromptWidget`), switch in Settings. `widget.html` and `logo.svg` must stay in `web_accessible_resources` without `use_dynamic_url`: with it, the frame is blocked on pages that send `Cross-Origin-Embedder-Policy`.

**Storage writes are buffered.** `appendWatts` does NOT read-modify-write `chrome.storage.local`. The ring buffer lives in memory in the worker, mirrors to `chrome.storage.session` on every append (cheap, survives worker restarts), and is flushed to `chrome.storage.local` at most once per minute by the `ecoFlushHistory` alarm, plus once on `runtime.onSuspend`. On startup it hydrates from `session` if present, else `local`. This is what lets the service worker sleep between reports.

**Key coupling:** The popup's displayed watts and the history graph must show the same number. The graph reads from `wattsHistory` in storage, which is written by the service worker using the same `totalWatts` value the popup shows.

**AI watts calculation:** `AIEnergyManager.energyToWatts()` converts accumulated Wh to an instantaneous watt figure by dividing by session duration. This value grows small as the session lengthens (energy is spread over more hours). If the tab has been open a long time, `aiWatts` will approach 0 even for active AI sites — this is intentional.

## File Roles

| File | Role |
|---|---|
| `background/service-worker.js` | Receives metrics, computes totals, owns storage writes, tab metadata cache |
| `content/content-script.js` | Passive metric collection only — no energy math. Duty-cycled sampler; see "Sampling" below |
| `lib/energy-estimator.js` | Frontend heuristic: DOM + mutations + network + media → watts (0.1–5 W range) |
| `lib/ai-energy-database.js` | AI site detection patterns + `AIEnergyManager` class |
| `lib/storage.js` | `appendWatts` / `readHistory` / `clearHistory` against `chrome.storage.local` |
| `lib/consent.js` | The two questions asked once (energy estimates, sharing counts), the answers, and `ECO_SHARE_QUESTION`. Sending more, or more often, needs a higher number, which asks everyone again. `ecoPromptEnergy` must be `true` before anything about the user's pages is measured or kept (checked by the content script and the service worker; the Chrome Web Store requires it): never set it from code |
| `lib/short-answers.js` | "Short answers" (Ari, 2026-12-30; on for simple questions since 2026-12-31): adds one line to the optimized prompt. Setting `ecoPromptShortAnswers` (desktop: `localStorage`): simple, always or never. Kept out of `optimizePrompt()`, the token savings and the shared counts. Skips code, writing, detail, already-short and non-English prompts. Not used by the desktop hotkey. Test: `test/short-answers.js` |
| `lib/advice.js` | At most one line of advice under the result, most useful first: `local-answer.js` (sums and unit conversions answered here), `task-check.js` (big job, or one missing detail), `light-tip.js` (simple question: turn thinking off). Never changes the prompt. When unsure, say nothing. Test: `test/advice.js` |
| `lib/water-saved.js`, `lib/water-ledger.js` | Water saved. `EcoWater` holds the figures and sources (shared with desktop); the ledger (service worker only) keeps totals and shows the note when the user leaves the AI tab they saved in, or after 30 idle minutes. Rules: advice alone is **never counted**, only what the user did or the page shows; no note under 1 mL; numbers stay on this computer |
| `lib/thinking-mode.js` | Extension only. Reads the names of the buttons around the text box on AI sites, only after the widget question. Unclear means `unknown`. A change to what the widget reads needs a higher `ECO_WIDGET_READS` in `lib/consent.js` (asks everyone again) and a new privacy page first |
| `lib/whats-new.js` | The "What's new" list (window after an update, About page). For the next release, change the list and raise `ID`. learntav.com repeats the list and the water story by hand |
| `lib/record-use.js` | Passes the numbers of an Optimize or widget Insert to the service worker. No text |
| `lib/footprint.js` | Everyday comparisons; classic-script copy of `desktop/src/footprint.js` |
| `lib/theme.js` | Light, dark or match the computer; marks the popup |
| `lib/theme.css` | The look: Recursive font (bundled in `assets/fonts/`), every color and corner shape as an `--eco-*` token, wordmark, titles, trim bar. Loaded first by the app page and the widget. never put a color in `app.css` or `widget.css` |
| `app/app.css` | Component styles. The first part is copied from `desktop/src/styles.css`: change both |
| `lib/analytics-tracker.js` | Service worker only. Running total, and anonymous counts, **opt-in only**: Optimize on EcoPrompt's page and Insert in the widget, same prompt once per browser run, queue of 500 with retry. Never set `ecoPromptShareCounts` from code |
| `app/main.js` | Tabs, optimizer, theme button, desktop-app banner, Settings |
| `app/energy.js`, `app/chart.js` | Energy tab and its chart math |
| `content/widget.js`, `widget/` | In-page widget: finds the text box, places the button, inserts / the panel |
| `test/desktop-parity.js` | Fails when the optimizer, optimizer screen, widget panel, shared styles, colours or comparison wording differ from the desktop app |
| `test/sampling-fidelity.js` | Proves the duty-cycled sampler tracks ground truth within ±10% across 5 page profiles |
| `perf/BASELINE.md` | Performance measurement protocol + results table (browser numbers must be filled in by hand) |

## Constants to Know

- Light bulb comparison: **6 W** (not 60 W)
- History cap: `MAX_ENTRIES` = 2880 entries (~24 h at 30s sampling)
- Storage keys: `'wattsHistory'` (ring buffer), `'wattsDaily'` (rollup)
- History entry shape: `{ ts: number, watts: number, site: string|null }`
- `energyPerQuery` values are in **Wh** (watt-hours), not watts
- `SAMPLE_INTERVAL_S` = 30 in `lib/storage.js` — **must match** the content script's `REPORT_PERIOD_MS`, since it converts a watt sample into Wh
- `WH_PER_TOKEN` = 0.000015 in `lib/prompt-optimizer.js` — energy for the AI to **read** one token, because EcoPrompt cuts prompts, not answers. `functions/stats.js` repeats it (tested). A rough estimate; sources are in the comment above it
- `MAX_SANE_WATTS` = 2000 — readings above this are dropped

### Sampling (content script)

All cadence constants live in one block at the top of `content/content-script.js`:

- `REPORT_PERIOD_MS` = 30000 — how often metrics are sent (**was 10s**)
- `SAMPLE_WINDOW_MS` = 200, `SAMPLES_PER_PERIOD` = 10, `SAMPLE_PERIOD_MS` = 30000
- `SETTLE_DELAY_MS` = 3000 — nothing observes until `load` + idle + this delay

The MutationObserver is **duty-cycled**, not continuous: 10 × 200 ms windows per
30 s ≈ 6.7% live. Window phases are **randomized** (stratified: one per equal
slot) — a fixed phase aliases against periodic pages, which is how a streaming
page can read as either its peak or zero. Each window's rate is capped at 200
*before* averaging, matching how the old 1s counter capped each sample.

Splitting the budget into many short windows rather than one long one is what
makes this accurate; it costs the same observer time. See the table in
`test/sampling-fidelity.js` — 1 × 2000 ms gives 45.6% worst-case error,
10 × 200 ms gives 5.1%. Run `node extension/test/sampling-fidelity.js` after
changing any of these.

## Scope Constraints (from SKILL.md)

Do not add: premium access, full analytics dashboard, OODA agent, pattern recognition, notifications, export/import, or advanced settings. MVP only. The in-page widget was added at Ari's request on 2026-12-25.

## Look and logo

- The logo is a green leaf shaped like an E on near-black green (`#001512`), chosen by Ari on 2026-12-25. Sources are the SVGs in `design/logo/`, redrawn from Ari's picture: `logo.svg` (leaf plus name, as given), `logo-on-dark.svg` (same, no background), `leaf.svg` (leaf only), `app-icon.svg`, `extension-icon*.svg`, `profile.svg` (square), `small.svg` (16 and 32 px, and the in-app logo) and `mark.svg` (one color, for the Mac menu bar). `desktop/src/logo.svg` and `extension/assets/logo.svg` are copies of `small.svg`. Regenerate PNGs with `npm run tauri icon` in `desktop/` (see `desktop/README.md`); do not edit PNGs by hand.
- The extension theme (`extension/lib/theme.css`) and the desktop theme (top of `desktop/src/styles.css`) are two copies with the same values. Change both.
- EcoPrompt's own look, not DebateIt's: no cream paper, ruled lines, hand-drawn underlines or full stop after the name. What makes it ours: leaf corners (`--eco-r-card`, `--eco-r-btn`: round top-left and bottom-right, like the logo), prompt text in the monospace cut of Recursive, the trim bar (`.eco-trim`: solid = kept, hatched = cut), and one dark readout panel for live watts. Amber (`--eco-spark`, `--eco-cut`) is only for power and cut words.
- `recursive.woff2` is a subset of Recursive (basic Latin, weights 400 to 900, monospace axis kept). `--eco-mono` always goes with `font-variation-settings: "MONO" 1`.
- Fonts are bundled. Never load fonts, icons or scripts from the internet. No looping animations: this is a power-saving app.
- Inline marks use an SVG mask; every mask ID on a page must be unique.

## Desktop app (`desktop/`)

**The extension's MVP scope rules above do NOT apply to `desktop/`.** It is a separate product (Tauri 2, Mac + Windows) in its own folder. Never modify `extension/` from desktop work.

**Run / test / build** (details in `desktop/README.md`):

```sh
cd desktop && npm install
npm run tauri dev                          # dev window
npm test                                   # optimizer parity + log-privacy (node)
(cd src-tauri && cargo test)               # Rust tests
npm run check:versions                     # package.json / tauri.conf.json / Cargo.toml / Cargo.lock agree
CI=true npm run tauri build -- --target universal-apple-darwin   # Mac .dmg (CI=true skips Finder DMG styling)
```

**Layout**

| Path | Role |
|---|---|
| `desktop/src/` | Plain HTML/CSS/JS, no framework or bundler. `engine.js` is the single optimizer interface (`engine: 'rules'` today; the seam for a future `'local-llm'`) |
| `desktop/src/footprint.js` | Everyday comparisons (LED bulbs, gallons, drops) for live power and for what each optimize saved, in the app and the widget. Its water figure must match the vendored optimizer (tested) |
| `desktop/src/vendor/optimizer/` | **Vendored copy** of `extension/lib/`: the files listed in `desktop/scripts/sync-optimizer.mjs`. Never edit by hand |
| `desktop/src-tauri/src/energy_model.rs` | **Every energy constant and the formulas.** Estimate only; `SAMPLE_INTERVAL_S` (30) must match the extension's `REPORT_PERIOD_MS`. Laptop defaults (5 W idle, 32 W max) are calibrated on one MacBook; method, data and limits in `desktop/docs/ENERGY-CALIBRATION.md`, re-runnable with `desktop/scripts/calibrate-energy.sh` |
| `desktop/src-tauri/src/ai_apps.rs` | Process name to group table (exact match on normalized name; Mac helper processes roll up) |
| `desktop/src-tauri/src/monitor.rs` | 30 s sampler (CPU + processes only), battery cross-check (Mac laptops on battery: `SystemLoad` from `ioreg`, because `InstantAmperage` reads 0 under load), raw samples for the debug panel |
| `desktop/src-tauri/src/history.rs`, `fsutil.rs` | Ring buffer + daily rollup, and the one atomic-write function (every file write goes through it) |
| `desktop/src-tauri/src/quick.rs` | Quick-optimize decisions, Undo slot, and the only builders of log text derived from the clipboard |
| `desktop/src-tauri/src/widget/` | Floating widget: `mod.rs` (state, poller thread, geometry + tests, commands), `mac.rs` (Accessibility API), `win.rs` (UI Automation; compile-checked only, untested on a real Windows machine). Front end: `src/widget.html/js/css`. Test hook: `ECOPROMPT_WIDGET_RECT="x,y,w,h"` fakes a focused field (add `ECOPROMPT_WIDGET_AUTOOPEN=1` to open the panel) |
| `desktop/src-tauri/src/panel.rs` | Menu bar / tray optimizer panel: one window created at startup, tray left-click toggles it under/beside the icon (geometry in physical px, unit tested), second global shortcut, records the frontmost app PID before showing, Insert via `widget::insert_into` |
| `desktop/src-tauri/src/telemetry.rs` | Opt-in anonymous token counts: event builder, disk queue (cap 500), retry (on the next counted event, or every 15 min), local running totals, consent. Asked once, by the `#share-ask` dialog in the main window on first open; its text must match the `Event` fields. Sending more, or more often, needs a higher `SHARE_QUESTION` in `settings.rs`, which asks everyone who said yes again. Sends nothing unless `settings.sharing() == Some(true)` |
| `desktop/src-tauri/src/water.rs`, `desktop/src/water.js` | Water saved: totals in `water.json`, and the note when an AI app that was open closes (or 30 idle minutes). Sends nothing, stores no app names |
| `desktop/src-tauri/src/claude_code.rs`, `desktop/src/claude-code.js` | Energy tab card: last 7 days of Claude Code tokens. Reads `~/.claude/projects` only when the user clicks Show; returns numbers only, saves and sends nothing. Compiles in `claude-plugin/prices.json` |
| `desktop/src-tauri/src/matrix.rs` | Dev-only widget trace (`ECOPROMPT_MATRIX=1`), roles/sizes/lengths only; see `desktop/docs/WIDGET-MATRIX.md` |
| `desktop/src-tauri/src/lib.rs` | Tray, hotkey, toast window, commands, diagnostics. Mac behavior: closing the window hides it and the Dock icon STAYS by default (opt-in Settings checkbox `hide_dock_when_closed` makes it menu-bar only), macOS `Reopen` and the single-instance plugin bring the window back, first launch shows a welcome toast |

**How the optimizer works.** `prompt-rules-db.js` holds every list, `prompt-optimizer.js` the passes: spelling, numbered steps, phrase swaps, numbers and symbols (≥ ≠ → +), small grammar words, filler words. To make it cut more, add lines to `SWAP_PHRASES`, `SWAP_VERBS`, `SWAP_NOUNS` or `SWAP_WORDS` first; the rules for a line are above the list. Asked for by Ari on 2026-12-25: "and" becomes "+", "for", "is/are/am" and "as well" are dropped (Ari, 2026-12-26: a robotic tone is fine; "for" stays only in "for loop", "used for", "not for" and similar), "to" is dropped too (Ari, 2026-12-28), as "5-10" for a range and "English → French" for a change, see `dropTo()`, "then" becomes a numbered step. A symbol or abbreviation goes in only if a real tokenizer does not charge more for it, so no "w/" or "w/o". A word that would flip or hide the meaning stays: see `keepsMeaning()`, and `markQuality()` for adjectives ("Is coffee good for you?" keeps "good", "a good summary" does not). After changing `TYPO_WORDS`, run `extension/test/typo-skip.js`.

**Sync-optimizer rule.** The desktop optimizer must give byte-identical results to the extension. Change the optimizer only in `extension/lib/`, commit it, then run `npm run sync:optimizer` in `desktop/` (it refuses to run if those files have uncommitted changes) and `npm test`. `SYNC.json` records the source commit and SHA-256s.

**History and data.** `history.json` (ring of 2,880 entries `{ts, watts, site, apps}`, same shape as the extension plus `apps`) and `daily.json` (90 days, Wh per group, `{whTotal, bySite}`) live in the OS app data dir (Mac: `~/Library/Application Support/com.learntav.ecoprompt/`). Memory-buffered; flushed at most once a minute and on quit; atomic writes. Wh per sample is computed only by `energy_model::wh_for_sample`.

**Rules that must not break**
- The desktop app may send **anonymous token counts only, only after the user opts in, only on Optimize in the main window or on Insert** (floating widget or menu bar panel). Never on Optimize in the widget or panel, on Copy, or on the quick-optimize hotkey. The same prompt counts once per app run. Main-window events go out as action `optimize`, source `unknown`, because the server's fixed list has no `app`. Nothing is queued or sent until the user chooses Share. The event carries numbers and short labels (random anonymous ID, date, token and character counts, level, platform, source, insert outcome, app version). **Never** prompt or clipboard text, app names, window titles or URLs. Rust owns the queue and sending (`src-tauri/src/telemetry.rs`); `src/telemetry.js` passes only counts and an opaque dedupe hash. The only other request is the user-clicked "Check for updates" (GET of `latest.json`, plus the update bundle if the user clicks Install), or the opt-in weekly check (GET of `latest.json` only).
- Never log prompt or clipboard text (lengths and counts only). `desktop/test/log-privacy.test.mjs` and `quick::tests` enforce it.
- Quick optimize (the hotkey) stays clipboard-only: it never simulates keystrokes and needs no permission. The separate floating widget (`src-tauri/src/widget/`) is the one feature that uses the Mac Accessibility permission (find the focused text box, send Cmd+V). It is a setting, never prompts by itself, never shows on password fields, never logs text from other apps (lengths only), and reads a field's contents only when the user opens the widget.
- Energy figures are estimates and must be labelled as such in the UI.

**Debugging:** `desktop/docs/DEBUGGING.md`. Hidden debug panel: Cmd/Ctrl+Shift+D.

**Release flow.** `npm run version:set -- X.Y.Z` (package.json is the version source), commit, then `git tag desktop-vX.Y.Z && git push origin desktop-vX.Y.Z`. `.github/workflows/desktop-release.yml` builds the Mac universal `.dmg` and Windows NSIS `-setup.exe` (no `.msi`: WiX rejects hyphenated versions like `0.3.0-beta`), the Linux `.AppImage` + `.deb`, creates a draft GitHub Release with `SHA256SUMS.txt`, opens and checks every package (`desktop/scripts/verify-release.mjs`: version inside, checksums, update signatures, `latest.json`), then **publishes** it automatically (a hyphenated version is published as a prerelease). Builds are unsigned (`desktop/docs/INSTALL-UNSIGNED.md`). The download buttons on learntav.com are live (`COMING_SOON` is `false` in `Website/assets/js/ecoprompt-download.js`, a separate repo, `arithapar78/learntav`) and always offer the newest published `desktop-v*` release, so a release needs no website change.

**Repo note.** This repo is now `arithapar78/ecoprompt` on GitHub (the old `power-tracker-v3` name redirects).

## Claude Code plugin (`claude-plugin/`)

Separate from the extension and the desktop app. Plain Node, no dependencies. `hooks/rules.txt` is what Claude is told at the start of a chat, `scripts/size-note.mjs` the size note, `scripts/receipt.mjs` the receipt (blocks its own command so it uses no tokens), `scripts/usage.mjs` the counting, `prices.json` the prices (the desktop app uses the same file).

- Never print, store or send chat text: numbers, model names and times only. No network calls.
- Never claim savings that `bench/run.mjs` has not shown. Do not add output squeezing without measuring total cost: see its README.
- Test: `node --test claude-plugin/test/plugin.test.mjs` and `claude plugin validate ./claude-plugin --strict`.
