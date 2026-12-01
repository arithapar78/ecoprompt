# Widget test matrix (macOS)

Dev-only tracing that tags every widget event with the matrix row you are testing, so one
session produces the whole table. Lengths, roles, sizes and yes/no only. Never text.

## Run one session

Terminal 1, from `desktop/`:

```sh
ECOPROMPT_DEBUG=1 ECOPROMPT_MATRIX=1 npm run tauri dev
```

Grant Accessibility to the dev binary or your terminal when macOS asks (System Settings,
Privacy and Security, Accessibility). Confirm the app log has `widget matrix trace on`.

Terminal 2, from `desktop/`:

```sh
node scripts/matrix.mjs run
```

It walks the 10 rows in order. For each row it shows the steps, then you do them in that
app and press Enter in Terminal 2. It then asks five y/n questions (the app cannot see
these: orb position, loaded text, landed text, MARKER back) and an optional one-line note.
Press `s` at the start of a row to skip it.

Get ready before starting: ChatGPT.app, Claude.app, Chrome (chatgpt.com), Safari
(claude.ai), Arc or Edge (gemini.google.com), Slack, Notes, VS Code with a chat panel,
and a login page for the password row.

At the end it prints the table and saves `matrix-report.md`. Paste the table to Claude.
Rebuild it any time with `node scripts/matrix.mjs report`.

Files (in `~/Library/Logs/com.learntav.ecoprompt/`): `matrix.jsonl` (raw trace),
`matrix-report.md`. Older traces are kept as `matrix-<timestamp>.jsonl`.

## What the app records (only with ECOPROMPT_MATRIX=1)

| Event | Fields |
|---|---|
| `probe` | app name, found or none, secure, usable, field x/y/w/h, or a reason with the field's accessibility label removed |
| `orb_shown` / `orb_hidden` | field rect, orb position |
| `open` | prefill length |
| `insert` | text length, replace, inserted or copied, previous clipboard length, clipboard restored (in-memory compare, yes/no), whether the target was frontmost |

`test/matrix-privacy.test.mjs` fails if any call site adds a field outside that list.
