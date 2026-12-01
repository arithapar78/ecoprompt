# Signing and notarization

See `DISTRIBUTION.md` for the full plan, costs and what is still UNTESTED (checked 2026-12-01).

Releases are currently **ad-hoc signed** on Mac and **unsigned** on Windows. That is why macOS shows "could not verify" (Done / Move to Trash) and Windows shows SmartScreen. Users follow `INSTALL-UNSIGNED.md`.

The release workflow already supports real Mac signing. It turns on by itself once these repository secrets exist (Settings → Secrets and variables → Actions). No code change is needed.

## Mac: Developer ID + notarization (removes the warning completely)

Cost: Apple Developer Program, 99 USD/year. Needs an Apple ID with two-factor on.

1. Enroll at developer.apple.com/programs.
2. In Xcode or the developer portal, create a **Developer ID Application** certificate. Export it from Keychain Access as a `.p12` with a password.
3. Base64 it as one line: `openssl base64 -A -in certificate.p12 | pbcopy` (the form Tauri documents).
4. Create an **app-specific password** at appleid.apple.com (Sign-In and Security).
5. Add these secrets:

| Secret | Value |
|---|---|
| `APPLE_CERTIFICATE` | the base64 text from step 3 |
| `APPLE_CERTIFICATE_PASSWORD` | the `.p12` password |
| `APPLE_SIGNING_IDENTITY` | e.g. `Developer ID Application: Your Name (TEAMID)` (`security find-identity -v -p codesigning`) |
| `APPLE_ID` | your Apple ID email |
| `APPLE_PASSWORD` | the app-specific password |
| `APPLE_TEAM_ID` | the 10-character team ID |

A signed build keeps the same code identity across versions, which should stop macOS from forgetting the Accessibility permission after an update (UNTESTED until two signed releases are installed over each other). `tauri.conf.json` has `signingIdentity: "-"`; whether `APPLE_SIGNING_IDENTITY` overrides it is UNTESTED, so check the first signed prerelease with `codesign -dv --verbose=4` and `spctl -a -vv`.

Push a new `desktop-v*` tag. The Mac job signs and notarizes (a few extra minutes). All six secrets must be set, otherwise the workflow logs "Apple secrets not set" and falls back to ad-hoc.

## Windows

Cost: Azure Artifact Signing (formerly Trusted Signing) from about 10 USD/month for eligible organizations, or an OV certificate at roughly 220-500 USD/year (unverified reseller prices). EV no longer removes SmartScreen warnings (Microsoft, 2026-12-01: https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation); both kinds build reputation over time. The Microsoft Store does not sign .exe/.msi installers, so a Store submission of those also needs one of these. Not wired into the workflow yet because it depends on which provider is chosen.

## Auto-update

Settings has a **Check for updates** button (never automatic). It reads `latest.json` from the latest GitHub release and verifies the download against the public key in `tauri.conf.json`.

The key pair was generated with `tauri signer generate`. The private key lives at `~/.tauri/ecoprompt-updater.key` on the maintainer's Mac (no password). **Back it up. If it is lost, installed apps can never be updated again.** Never commit it.

To enable update files in releases, add one repository secret:

| Secret | Value |
|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` | the full contents of `~/.tauri/ecoprompt-updater.key` (`cat ~/.tauri/ecoprompt-updater.key \| pbcopy`) |

Without it releases still build; they just have no `latest.json`, and the button says it could not check. Versions before the first updater-enabled release (0.1.6) cannot update themselves; users install that one manually.
