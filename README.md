# EcoPrompt

Minimal Chrome extension MVP for prompt optimization and usage tracking.

## What It Does

- User opens the extension popup
- User enters a prompt
- Extension optimizes the prompt
- Optimized prompt is displayed
- Anonymous token counts are sent only if the user opted in

## Structure

```
extension/          Chrome extension (Manifest V3)
  manifest.json     Extension config
  background/       Service worker (background coordination)
  content/          Content script (page-level events)
  app/              The popup and full page (same screens as the desktop app)
  widget/           Mini optimizer that opens next to a text box
  lib/              Core logic (prompt optimizer, energy estimator, opt-in counts)
backend/            Backend service (database integration)
docs/               Requirements, architecture, contract
```

## Setup

1. Load `extension/` as an unpacked extension in Chrome (`chrome://extensions`)
2. Start the backend (see `backend/`)
3. Open any page and click the extension icon

## Docs

- [Requirements](docs/requirements.md)
- [Architecture](docs/architecture.md)
- [Backend Contract](docs/backend-contract.md)

## Scope

MVP only. See [SKILL.md](SKILL.md) for what is and is not included.