# Windows widget test (manual)

`src-tauri/src/widget/win.rs` (UI Automation) has only been compile-checked. Nothing here
is known to work until you run it on a Windows machine. Fill in the table and send it back.

## Setup

1. Install the `-setup.exe` from the release (or `npm run tauri dev` with Rust and the MSVC build tools).
2. Settings, turn on "Show a small button next to the text box I am typing in". Windows
   needs no permission prompt. Keep the app running (tray icon).
3. For diagnostics start it from PowerShell: `$env:ECOPROMPT_DEBUG=1; & "C:\Path\To\EcoPrompt.exe"`.
   Logs are in `%LOCALAPPDATA%\com.learntav.ecoprompt\logs\`.

## For each row

1. Type about 10 words in the box. Copy the word MARKER (Ctrl+C).
2. Wait for the orb. Click it. The panel should show your 10 words.
3. Optimize, then Insert.
4. Check: did the text land in the box? Paste (Ctrl+V) elsewhere: is MARKER back?

| Target | Orb shows | Position | Loads text | Insert works | MARKER restored | Notes |
|---|---|---|---|---|---|---|
| ChatGPT in Edge or Chrome | | | | | | |
| Claude in Edge or Chrome | | | | | | |
| ChatGPT desktop app | | | | | | |
| Claude desktop app | | | | | | |
| Slack message box | | | | | | |
| Notepad | | | | | | |
| Word or WordPad | | | | | | |
| VS Code chat panel | | | | | | |
| Windows Terminal (expect: no orb) | | | | | | |
| A password field (must NOT show) | | | | | | |
| A full-screen app or game (expect: no orb or no crash) | | | | | | |

Also check: orb position on a second monitor, and on a display scaled to 150% (Settings,
Display, Scale). The widget code assumes physical pixels there.

Send back the table plus the last 100 lines of the log file after a session.
