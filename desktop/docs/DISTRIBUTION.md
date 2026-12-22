# Distribution plan

Every external fact below carries the URL and the date it was checked (all checked 2026-12-01). Anything not confirmed from an official page is marked **UNVERIFIED** or **UNTESTED**. Prices change: recheck before paying.

Summary: ship direct downloads on every platform now, fix Mac signing first (it is the only paid step that changes the product, because it stops Accessibility permission from being lost on updates), then add the Microsoft Store, and treat the Mac App Store as not possible for the current feature set.

## Decisions you need to make

1. **Enroll in the Apple Developer Program (99 USD/year)?** Recommended yes, now. It unlocks Developer ID signing + notarization (no Gatekeeper warning, Accessibility grant survives updates). Needs to be enrolled as the LLC (needs a D-U-N-S number) or as an individual; the Developer ID certificate can only be created by the Account Holder.
2. **Windows signing: Azure Artifact Signing vs a purchased OV certificate vs nothing.** Recommended: Artifact Signing (about 10 USD/month, no hardware token, CI friendly) if the LLC passes identity validation; otherwise an OV certificate. Not EV (see Windows).
3. **Microsoft Store: submit the signed .exe (needs a certificate from decision 2) or do MSIX (Store signs it free, but Tauri does not build MSIX and we would need a separate packaging step)?** Recommended: .exe via the Store only after decision 2 is done.
4. **Mac App Store / iOS / Google Play:** not now. Mac App Store is blocked by the sandbox for the widget (see Mac). Decide whether to ever ship a reduced "no widget" Mac App Store build.
5. **Linux:** ship AppImage + .deb as best-effort, unsigned, with the widget and Insert off? Recommended yes (zero cost). Decide whether to promise Wayland support for the hotkey (do not, for now).
6. **Weekly update check default:** opt-in (as planned), off by default. Confirm.
7. **Publisher name** shown on certificates and stores. It must match the legal entity name exactly (Artifact Signing and CA rules do not allow a custom name). Decide the exact LLC name to use everywhere.

## Costs

| Item | Cost | Frequency | Source (checked 2026-12-01) |
|---|---|---|---|
| Apple Developer Program | 99 USD | per year | https://developer.apple.com/programs/whats-included/ |
| Microsoft Store developer account (individual or company) | 0 USD (new onboarding flow, entry point storedeveloper.microsoft.com) | one time | https://learn.microsoft.com/en-us/windows/apps/publish/partner-center/open-a-developer-account |
| Azure Artifact Signing (Windows) | from 9.99 USD/month (Basic, 5,000 signatures/month). The official pricing page showed no number for me ("$-"), so the figure comes only from the Microsoft SmartScreen doc; also needs a paid Azure subscription | per month | https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation ; https://azure.microsoft.com/en-us/pricing/details/artifact-signing/ ; https://learn.microsoft.com/en-us/azure/artifact-signing/faq |
| OV code signing certificate (alternative) | roughly 220 to 500 USD/year depending on reseller. **UNVERIFIED**: reseller pages only, they disagree | per year (max validity 460 days since 2026-03-01 per one search result, **UNVERIFIED**) | web search result summary of reseller pages, 2026-12-01 |
| EV code signing certificate | roughly 290 to 700 USD/year, **UNVERIFIED**. Not worth it: EV no longer bypasses SmartScreen | per year | https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation |
| Google Play developer account (future) | 25 USD | one time | https://support.google.com/googleplay/android-developer/answer/6112435 |
| Apple Developer Program covers iOS later | same 99 USD membership (Mac and iOS, App Store distribution) | per year | https://developer.apple.com/programs/whats-included/ |
| Linux, GitHub Releases hosting, updater | 0 USD | | |

Recommended minimum spend: 99 USD/year (Apple) plus about 120 USD/year (Artifact Signing) = about 220 USD/year. Microsoft Store and Linux are free.

## Recommended order

1. Apple Developer enrollment + add the six Mac secrets (below). Cut a hyphenated prerelease tag first (for example `desktop-v0.3.1-beta`) to prove signing and notarization before a stable tag.
2. Add the updater key secret `TAURI_SIGNING_PRIVATE_KEY` if not already set (SIGNING.md).
3. Linux builds are already in the workflow (first run is a prerelease tag; UNTESTED).
4. Windows: Microsoft Store account (free) in parallel with Artifact Signing identity validation; wire signing into the workflow once the account is approved.
5. Submit the signed Windows .exe to the Microsoft Store.
6. Later: iOS and Google Play (separate native apps, not this Tauri codebase), Mac App Store only if a sandbox-compatible build is ever wanted.

## (a) Mac: Developer ID signed + notarized .dmg from our site

**Why not the Mac App Store.** The floating widget finds the focused text box with the Accessibility API and Insert sends a simulated Cmd+V. Apple Developer Forum answers from Apple staff say Accessibility-gated APIs are not compatible with the App Sandbox, and a clipboard manager was rejected under Guideline 2.4.5 for `CGEvent.post` (threads linked below). The Mac App Store requires the sandbox. I could not load Apple's own App Sandbox page (it returned only a title), so this rests on the forum threads. One forum post claims otherwise; it is not official. Treat the Mac App Store as **not possible with the widget**. Sources: https://developer.apple.com/forums/thread/756130 , https://developer.apple.com/forums/thread/820594 (search results seen 2026-12-01, pages not fully read).

**Route.** Developer ID Application certificate + notarization, distributed as a .dmg from learntav.com / GitHub Releases. Tauri requires notarization with a Developer ID Application certificate, only the Account Holder can create that certificate, and a free Apple account cannot notarize. Source: https://v2.tauri.app/distribute/sign/macos/ (2026-12-01).

**Price and iOS.** 99 USD per membership year; the same membership includes iOS and Mac development and App Store distribution. Source: https://developer.apple.com/programs/whats-included/ (2026-12-01).

**Workflow check (read, not run).** In `.github/workflows/desktop-release.yml` the step "Enable Apple signing and notarization" copies six secrets into `GITHUB_ENV` only if all of `APPLE_CERTIFICATE`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID` are non-empty, then `tauri-action` runs the build. The variable names match what Tauri documents for the Apple ID notarization path: `APPLE_SIGNING_IDENTITY`, `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_ID`, `APPLE_PASSWORD` (app-specific password), `APPLE_TEAM_ID` (https://v2.tauri.app/distribute/sign/macos/, 2026-12-01).

Exactly which GitHub repository secrets to add (Settings, Secrets and variables, Actions):

| Secret name | Value |
|---|---|
| `APPLE_CERTIFICATE` | base64 of the exported Developer ID Application `.p12`. Tauri's docs use `openssl base64 -A` (single line); `base64 -i cert.p12` on macOS also gives one line |
| `APPLE_CERTIFICATE_PASSWORD` | the `.p12` export password |
| `APPLE_SIGNING_IDENTITY` | for example `Developer ID Application: LearnTAV LLC (TEAMID)` from `security find-identity -v -p codesigning` |
| `APPLE_ID` | the Apple ID email |
| `APPLE_PASSWORD` | an app-specific password from appleid.apple.com (not the account password) |
| `APPLE_TEAM_ID` | 10-character team ID |
| `TAURI_SIGNING_PRIVATE_KEY` | (updater, already documented in SIGNING.md; add if not present) |

Tauri also supports notarizing with an App Store Connect API key (`APPLE_API_ISSUER`, `APPLE_API_KEY`, `APPLE_API_KEY_PATH`). The workflow does not wire that path; it is not needed.

Not verified, so **UNTESTED** until a real signed run:
- `tauri.conf.json` has `bundle.macOS.signingIdentity: "-"` (ad-hoc). Tauri documents both the config key and the env var but I did not find which wins. If the env var does not override, the signed build would stay ad-hoc. Check the prerelease run log, and confirm with `codesign -dv --verbose=4` and `spctl -a -vv` on the downloaded app. If it does not override, make the lead remove the config value on CI via a CI-only config file.
- Tauri's documented GitHub example creates a temporary keychain itself (it uses an extra `KEYCHAIN_PASSWORD`). The tauri-action README I read does not say whether the action imports `APPLE_CERTIFICATE` for you. The current workflow relies on the action/tauri-cli doing that, as SIGNING.md claims. If the prerelease fails at "no identity found", add a keychain import step.
- Hardened runtime and entitlements: no custom entitlements file exists. Accessibility needs no entitlement (it is a user permission). Not checked that notarization accepts the build as is.
- Both architectures in the universal binary being signed and stapled.

**Stable signing fixes lost Accessibility after updates.** macOS ties the Accessibility (TCC) grant to the app's code identity. An ad-hoc build has no stable identity (its identity changes with every build), so each update can look like a new app and the toggle in Privacy and Security, Accessibility goes stale. A Developer ID signature keeps the same team and bundle identifier across versions, so the grant should persist. This is my understanding of TCC behaviour, not an Apple-documented guarantee: **UNTESTED** until two consecutive signed releases are installed over each other on a real Mac.

## (b) Windows

**Microsoft Store: what it accepts.** Two routes (https://learn.microsoft.com/en-us/windows/apps/publish/get-started , 2026-12-01):
- **MSIX** (Microsoft recommends it): the Store hosts it and re-signs it with a Microsoft certificate; you need no certificate. But "Tauri currently generates only EXE and MSI installers" (https://v2.tauri.app/distribute/microsoft-store/ , 2026-12-01), so MSIX would need separate packaging of the Tauri output. **UNTESTED, no recipe verified.**
- **EXE (unpackaged Win32, allowed since 2021; the release workflow builds only the NSIS .exe, no .msi, because WiX rejects pre-release versions like 0.3.0-beta):** you give the Store an HTTPS link to the installer. Rules (https://learn.microsoft.com/en-us/windows/apps/publish/publish-your-app/msi/app-certification-process , 2026-12-01): offline installer (no downloader), silent install works, works for a standard user, clean uninstall, Start menu entry, privacy policy URL if personal data is touched, the file at the URL must never change (use a versioned URL such as `.../1.1/setup.exe`; an update is a new submission with a new URL). Certification up to 3 business days.
- **Does the Store sign it?** For EXE **no**: "you must Authenticode-sign it yourself" (get-started FAQ 11, same URL as above). The certification page "highly recommends" a certificate chaining to the Microsoft Trusted Root Program; Tauri's page says the Store installer must be code signed. So the EXE route needs a purchased certificate or Artifact Signing.
- Tauri-specific (https://v2.tauri.app/distribute/microsoft-store/): WebView2 mode must be `offlineInstaller`, set in a separate `tauri.microsoftstore.conf.json` merged with `--config`; the NSIS installer must support `/S`, MSI `/quiet`. That makes a bigger installer, so keep the Store build separate from the normal download (not wired yet; **UNTESTED**).

**Registration cost.** Individual and company accounts: no registration fee through https://storedeveloper.microsoft.com (the new onboarding flow); other entry points show the legacy (paid) flow. ID verification needed (government ID + selfie for individuals). An LLC should use a Company account (verification via D-U-N-S number or business documents, a work email on the company domain; manual review 2 to 5 business days). The claim "free as of 2025" is confirmed and current as of the page dated 2026-10-29. Source: https://learn.microsoft.com/en-us/windows/apps/publish/partner-center/open-a-developer-account .

**SmartScreen for the unsigned direct download.** Unsigned: "Windows protected your PC" warning, user must click More info, then Run anyway; unsigned files restart at zero reputation for every new version; enterprise policy can block it entirely; on Windows 11, Smart App Control blocks unsigned executables that lack positive reputation. Signed with OV/EV: still a warning at first, but the publisher name shows and reputation carries across versions signed by the same identity. EV "no longer bypasses SmartScreen". Store-installed apps never get the warning. Source: https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation (page updated 2026-08-17, checked 2026-12-01). Tauri says the same about EV: https://v2.tauri.app/distribute/sign/windows/ .

**Signing options.**
| Option | Price | Notes |
|---|---|---|
| Azure Artifact Signing (formerly Trusted Signing) | from 9.99 USD/month (see cost table caveat) | No hardware token, works in GitHub Actions, needs a paid (not free/trial) Azure subscription, Microsoft validates identity (organization or individual path). No custom publisher name (must be the validated legal name). Does not issue EV. Tauri supports it through `signCommand` with `artifact-signing-cli` and `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AZURE_TENANT_ID`. Sources: https://learn.microsoft.com/en-us/azure/artifact-signing/faq , https://v2.tauri.app/distribute/sign/windows/ |
| OV certificate | roughly 220 to 500 USD/year (**UNVERIFIED**) | Tauri's OV guide only covers certificates bought before 2023-06-01; newer ones must follow the issuer's instructions (hardware-token or cloud-signing style), which complicates CI. |
| EV certificate | roughly 290 to 700 USD/year (**UNVERIFIED**) | Same SmartScreen behaviour as OV now. Skip. |

**Eligibility for a small US LLC: UNVERIFIED.** I could not retrieve Microsoft's eligibility page (supported countries, minimum business history for organizations), only that organization and individual identity validation both exist. Read "Prerequisites" in https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart before relying on it. Some earlier published rules limited organizations to the US, Canada, EU and UK, and required several years of business history; I did not confirm that is still true.

Wiring `signCommand` into the workflow is not done: it depends on decision 2 and a Windows runner test. **UNTESTED.**

## (c) Linux

Builds: AppImage and .deb (Ubuntu 22.04 runner, WebKitGTK 4.1, dependency list from https://v2.tauri.app/start/prerequisites/ and https://v2.tauri.app/distribute/pipelines/github/ , 2026-12-01). Build on the oldest base you support: building on newer systems raises the glibc minimum (https://v2.tauri.app/distribute/appimage/). Unsigned. The updater works with the AppImage only (`linux-x86_64` key in `latest.json`); the Tauri updater page does not say anything about .deb updates, so treat .deb as manual-update (https://v2.tauri.app/plugin/updater/). x86_64 only; ARM runners exist but are not used.

| Feature | Linux status |
|---|---|
| Tray icon | Expected to work. On GNOME the user may need an AppIndicator extension. **UNTESTED** (I found no official statement) |
| Menu bar panel (Copy only) | Expected to work. **UNTESTED** |
| Clipboard hotkey (Quick optimize) | X11 expected to work. Wayland: **UNVERIFIED**, Tauri's global-shortcut page lists Linux with no notes, but community reports say global shortcuts are not reliable under Wayland. Say "may not work on Wayland" |
| Energy monitor | Expected to work (CPU and process sampling via sysinfo); the energy model constants are calibrated on one MacBook, so Linux numbers are rougher. **UNTESTED** |
| Floating widget, Insert | Off. The code already has a stub for non-Mac/Windows (`widget/mod.rs`). Wayland forbids reading other apps' focused fields and synthesizing keystrokes by design, and X11 has no stable equivalent to Accessibility with the same safety guarantees. The lead owns the in-app wording |

Nothing here has been built or run on Linux. The first Linux build should be a hyphenated prerelease tag, and someone must install it on a real Ubuntu machine.

## (d) Auto-update

- Existing: user-clicked "Check for updates" reads `latest.json` from the latest GitHub release and verifies the download against the public key in `tauri.conf.json`.
- Planned: an opt-in, off-by-default weekly check. The only request is `GET latest.json`, no identifiers sent, no other network calls. The lead owns the code. This still counts as an automatic network call, so `CLAUDE.md` rules ("no automatic network calls") and the release-notes privacy wording must be updated with it; the release notes in the workflow already say update checks only download a small version file.
- Platforms: Mac and Windows update in place. Linux updates only for the AppImage. The Microsoft Store build must not use the in-app updater (the Store updates apps itself; the Tauri page says the linked installer "should handle auto-updates", which our updater does, but a Store build and a direct build should be separate to avoid two update paths). Decide which when the Store build is made.
- Signed updates are verified with the Tauri updater key (SIGNING.md). The updater key is independent from OS code signing.

## (e) Store listing assets

Source URLs and dates are given per row. "Direct" means learntav.com / GitHub Releases (no store requirements).

**Icons.** The repo has `src-tauri/icons/` (32, 64, 128, 128@2x, icon.png, icon.icns, icon.ico, Square*Logo.png, StoreLogo.png). Master art should be a 1024x1024 PNG without transparency problems.

| Store | Icon requirements | Source |
|---|---|---|
| Mac direct site | `icon.icns` inside the .app (already). 1024x1024 master | none needed |
| Microsoft Store (EXE) | Store logos are uploaded in Partner Center. I could not load the current size list (the page returned 404). Prepare 300x300 and 150x150 PNG logos plus the existing Square tiles and verify the list in Partner Center. **UNVERIFIED** | https://learn.microsoft.com/en-us/windows/apps/publish/publish-your-app/msi/add-and-edit-store-listing-info |
| Mac App Store (future) | 1024x1024 App Store icon (**UNVERIFIED**, that page did not cover icons) | https://developer.apple.com/help/app-store-connect/reference/screenshot-specifications/ |
| iOS App Store (future) | 1024x1024, no transparency (**UNVERIFIED**, same) | same |
| Google Play (future) | 512x512 32-bit PNG with alpha, max 1024 KB; feature graphic 1024x500 JPEG or 24-bit PNG without alpha | https://support.google.com/googleplay/android-developer/answer/9866151 (2026-12-01) |

**Screenshot checklists.** Use real app screens, no personal prompts, energy numbers shown as estimates.

- Mac direct site: 3 to 5 PNGs at 2x of the window (the main window, the optimizer before/after, the floating widget with a fake text field, the menu bar panel, the energy chart). Add a short note on the Accessibility step.
- Microsoft Store (EXE): at least one screenshot is required; exact sizes and count not verified (**UNVERIFIED**, page 404). Prepare 1920x1080 PNGs: main window, optimizer, energy monitor, tray panel, settings with the privacy section.
- Mac App Store (future, reference): required for Mac, one of 1280x800, 1440x900, 2560x1600, 2880x1800 (16:10); 1 to 10 screenshots; JPEG or PNG; no alpha channel. Source: https://developer.apple.com/help/app-store-connect/reference/screenshot-specifications/ (2026-12-01).
- iOS App Store (future): at least one screenshot for the iPhone with Dynamic Island size (1179x2556 or 1206x2622 portrait, or larger sizes), up to 10; no alpha. Same source.
- Google Play (future): at least 2 screenshots across device types, phones 2 to 8, each side 320 to 3840 px, 9:16 or 16:9, PNG/JPEG, no alpha, long side not over 2.3x the short side; tablets/Chromebooks at least 4 if targeted. Source: https://support.google.com/googleplay/android-developer/answer/9866151 (2026-12-01).

Every store also needs: a privacy policy URL (the privacy statement: anonymous token counts only after opt-in, only on Optimize in the main window or Insert, never text, apps or sites; update checks only fetch latest.json), a support URL and the exact publisher name.

## What was not verified

- Azure Artifact Signing eligibility and the official price page figure (price page blank).
- OV/EV prices (reseller data only).
- Microsoft Store logo and screenshot size list (404).
- Apple's own App Sandbox page (forum posts only).
- Wayland/GNOME tray and hotkey behaviour.
- All build steps: no signing, notarization, Linux build, Store build or install test was run.
