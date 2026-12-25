# EcoPrompt Cloud Functions

- `trackOptimizationEvent` (POST, public): anonymous token-count events from the extension and desktop/mobile apps. No prompt text is ever sent or stored. Energy/token figures are estimates.
- `getAnalyticsStats` (GET, `x-admin-key`): aggregates for `admin-dashboard/`. Optional `?platform=<allow-listed platform|all>`.
- `getPublicTotals` (GET, public, no key): combined numbers for the EcoPrompt and analytics pages on learntav.com. All-time totals, plus the last 31 days, last 12 months, platforms and actions. Each of those is left out unless at least 3 random IDs saved tokens in it (`MIN_PEOPLE` in `public-totals.js`), because the website's privacy page promises that. Never add user IDs, labels or user counts. The answer is cached for an hour.

Code layout: `public-totals.js` (public totals handler, db injected), `validate.js` (pure validation, limits, counter builder), `track.js` (handler, db injected), `stats.js` (pure counter readers), `index.js` (wiring).

## Event schema (JSON body)

Required: `userId` (`[A-Za-z0-9_-]{1,128}`), `eventId` (same charset, unique per event), `timestamp` (ISO string), `date` (`YYYY-MM-DD`), `month` (`YYYY-MM`, must match `date`), `originalTokens`, `optimizedTokens`, `tokensSaved` (integers, 0..99999, `tokensSaved <= originalTokens`).

Optional (extension fields, unchanged): `reductionPercent` (0..100), `originalCharacters`, `optimizedCharacters`, `charactersSaved` (integers), `optimizationMode`, `extensionVersion` (strings, max 32).

Optional (new):

| Field | Values | Default |
|---|---|---|
| `platform` | `EcoPrompt` (extension), `unknown`, `desktop-mac`, `desktop-windows`, `desktop-linux`, `ios`, `android` | `unknown` |
| `source` | `prompt-generator-widget` (extension), `unknown`, `widget`, `menubar` | `unknown` |
| `action` | `optimize`, `insert` | `optimize` |
| `insertOutcome` | `inserted`, `copied` (only with `action: "insert"`) | none |
| `appVersion` | string, max 32 chars | none |
| `counterVersion` | integer 1..10: which token estimate made the counts. 2 = `ceil(chars / 4)` (extension 10.1.3+ and desktop). Out of range or not an integer: 400. | `1` (old estimate; old events are not rewritten) |

Unknown fields are dropped (not stored). Old extension-format events are accepted unchanged.

Note: every event adds to the overall `tokensSaved` totals. If an app sends an `optimize` event and then an `insert` event for the same text, send the insert with its own token counts only if you intend them to count again; otherwise the headline total double counts.

## Responses and limits

| Status | Meaning |
|---|---|
| 200 `{success:true}` | stored |
| 200 `{success:true,duplicate:true}` | `eventId` already exists; nothing changed (create semantics in a transaction) |
| 400 | validation failed |
| 405 | not POST |
| 413 | body over 4096 bytes |
| 429 | user already has 2000 events for that `date` (counter `eventCount` on `dailyUserStats`) |

## Data written

- `optimizationEvents/{eventId}`: the validated event + `receivedAt`.
- `users/{userId}`: `createdAt` set only when the doc is first created; `lastActiveAt`, `extensionVersion`/`appVersion` updated.
- `dailyUserStats/{userId}_{date}` and `monthlyUserStats/{userId}_{month}`: `eventCount`, `promptsOptimized` (optimize actions only), `originalTokens`, `optimizedTokens`, `tokensSaved`, plus nested counters `byPlatform.<platform>.{events,tokensSaved,originalTokens,optimizedTokens}`, `byAction.<action>.{...}`, `byInsertOutcome.<outcome>.events`. Counters are nested maps written with `set(..., {merge:true})`, so hyphens in keys like `desktop-mac` are safe (they are map keys, not dotted field paths). Keys come only from the allow-lists. Docs written before this change lack the counters; readers attribute the remainder to `EcoPrompt` / `optimize`.

`firestore.rules` denies all client access; functions use the Admin SDK (bypasses rules; checked 2026-12-01, https://firebase.google.com/docs/firestore/security/get-started).

## Tests

`npm test` (node:test, no Firebase needed; uses an in-memory Firestore double in `test/fakeFirestore.js`).

The Firestore emulator was NOT run: Java is not installed on the build machine. To run e2e locally: install a JRE, then `firebase emulators:start --only functions,firestore` and POST to the local `trackOptimizationEvent` URL twice with the same `eventId`; expect one `optimizationEvents` doc and `duplicate:true` the second time.

## Deploy (not run)

```
cd /Users/Ari/workplace/ari-workspace/LearnTAV-LLC/ecoprompt/ecopromptv2
firebase deploy --only functions,firestore:rules
```
