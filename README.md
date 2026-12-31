# quick-proxy-settings

[![CI](https://github.com/mandalay-rp/firefox-quick-proxy-settings/actions/workflows/ci.yml/badge.svg)](https://github.com/mandalay-rp/firefox-quick-proxy-settings/actions/workflows/ci.yml)
[![Version](https://img.shields.io/github/package-json/v/mandalay-rp/firefox-quick-proxy-settings)](https://github.com/mandalay-rp/firefox-quick-proxy-settings/blob/main/manifest.json)
![Firefox 142+](https://img.shields.io/badge/Firefox-142%2B-ff7139?logo=firefoxbrowser&logoColor=white)
![Manifest V3](https://img.shields.io/badge/Manifest-V3-6b5bff)
[![AMO version](https://img.shields.io/amo/v/quick-proxy-settings)](https://addons.mozilla.org/firefox/addon/quick-proxy-settings/)

**English** · [Русский](README.ru.md)

A Firefox extension that quickly switches Firefox's **built-in proxy settings** between predefined profiles — from the toolbar popup, the options page, or a keyboard shortcut.

This is not a proxy service and not a VPN: the extension does not open connections, route or encrypt traffic by itself, and does not test proxy availability. It only changes Firefox's real settings through the official `browser.proxy.settings` API — the very same settings found in Firefox under Settings → General → Network Settings → Settings…

## Screenshots

**Popup — switch profiles in one click, reload the active PAC file, see the status or return control to the browser**

![Extension popup with a list of colored profiles, an active PAC profile and a Reload PAC button](store-assets/en/01-popup.png)

**Options page — manage profiles across modes, duplicate them, back up or import them, and reload an active PAC profile**

![Options page with a list of five profiles covering different proxy modes and duplicate, export and import actions](store-assets/en/02-options-profiles.png)

**Editing a profile — manual HTTP/SOCKS proxy, badge, color and exclusions**

![Edit form of a manual HTTP/SOCKS profile](store-assets/en/03-edit-profile.png)

**First run — clear instructions for granting private window access**

![Onboarding page explaining private window access](store-assets/en/04-onboarding.png)

## Compatibility

- Desktop Firefox **142.0 or newer** (`strict_min_version: "142.0"` in `manifest.json`; developed and tested on Firefox ESR 153.8.0).
- Firefox for Android does not support `browser.proxy.settings`, so the extension is intended for desktop Firefox only.

## Features

- Profiles with a name (up to 60 characters), a badge label (1–4 characters) and a color (`#rrggbb`).
- Five proxy modes: no proxy (direct), system proxy settings, auto-detect (WPAD), manual HTTP/SOCKS proxy, and a PAC file from an HTTP(S) URL.
- Popup with the profile list, current status, a checkmark on the active profile, a "Reload PAC" button for an active PAC profile, a Settings button and a "Return control to browser" button.
- Options page to create, edit, duplicate, delete and reorder profiles, plus export/import profiles as a JSON backup file.
- Keyboard shortcuts:
  - `Alt+Shift+P` — open the popup;
  - `Alt+Shift+S` — cycle to the next profile.
- Toolbar badge showing the active profile's label in its color (text color is black or white, chosen for contrast).
- Notification and `!` badge when private-window access is missing, there is a control conflict, or an error occurs; identical notifications are throttled for 60 seconds.
- English and Russian localization: the interface language is chosen automatically from Firefox's display language (`default_locale: "en"` in the manifest is the fallback locale for unsupported languages).

## Firefox platform constraints and control behavior

- While the extension manages the proxy, Firefox treats it as the controller (`controlled_by_this_extension`). Another proxy extension cannot apply its settings at that moment — the UI shows a conflict warning.
- The "Return control to browser" button calls `browser.proxy.settings.clear()`. Firefox releases the extension's hold and restores the proxy settings the user had before the extension started managing them.
- Firefox only lets an extension change built-in proxy settings if "Run in Private Windows" is enabled for it, because these network settings are shared between normal and private windows. Without that permission Firefox rejects the change — the extension shows onboarding and leaves proxy settings untouched.
- Installing or updating the extension never applies a profile automatically: proxy settings stay as they were. On install, if private-window access is missing, the extension only opens the onboarding tab.
- Behavior on browser startup:
  - if a profile was active and the extension still controls proxy settings (`controlled_by_this_extension`), the profile simply stays active without rewriting settings;
  - if a profile was active but control did not survive the restart and Firefox is ready to hand it back (`controllable_by_this_extension` — for example after disabling/re-enabling the extension or revoking and restoring private-window access), the active profile is re-applied; if applying it fails, the active marker is cleared (`activeProfileId: null`);
- If `proxy.settings.set()` fails, the extension keeps the previous active marker, re-applies the previously active profile (or restores the old settings when editing the active profile), and releases partial control with `clear()` if no profile was active before. The error is still reported in the UI and by notification.
  - if proxy settings are already controlled by another extension or by policy (`controlled_by_other_extensions` / `not_controllable`), the extension does not fight for control and clears its active marker;
  - if no active profile is recorded but the extension still formally holds control (state mismatch), the extension calls `proxy.settings.clear()` and hands control back to Firefox.
- Tracking external changes: subscribing to `browser.proxy.settings.onChange` (and checking the control level before operations) clears `activeProfileId` whenever proxy settings stop being controlled by the extension — for example when reset manually in Firefox network settings or taken over by another extension. The extension does not try to force control back during a session.
- If reading proxy settings through `browser.proxy.settings.get()` fails, the extension reports an `api-unavailable` error in the UI and keeps `activeProfileId` unchanged instead of pretending the browser is in control of the proxy.
- Proxy, PAC and WPAD reachability is not actively checked.
- The Firefox extension API has no direct PAC reload call (`reloadPAC`). The "Reload PAC" button briefly adds a unique fragment (`#qps-reload-…`, which is never sent to the server) to the PAC URL and then restores the original URL: Firefox sees changed settings and re-fetches the file even when the URL and all other proxy settings already match the stored ones. The same forced reload also applies when a PAC profile is applied for the first time while Firefox's own settings already point at the same PAC URL. As a result, a manual reload may cause two requests to the PAC server.
- `browser.proxy.onError` is used to notify about proxy errors that Firefox delivers to extensions (the message is saved to `lastError`, a red `!` badge and a notification are shown). In current Firefox versions, PAC download errors for a PAC applied via `proxy.settings` are not delivered by the engine to `proxy.onError` (Firefox logs them to the browser console and falls back to a direct connection) — this is a Firefox platform limitation, so the extension may not show a notification when a PAC file cannot be fetched.
- Firefox's built-in proxy settings do not let extensions pass a username and password directly in the proxy parameters via `proxy.settings` — Firefox takes credentials from its password manager (see the `autoLogin` flag).

## Development setup

Requirements: Node.js 20+ (tested on 24.24.0), `web-ext` 10+, Firefox 142+ (tested on Firefox ESR 153.8.0).

If `node`, `npm` or `web-ext` are not found on the command line (`command not found`):

```bash
# install web-ext globally into a user prefix (no sudo)
npm install --global --prefix "$HOME/.local" web-ext
export PATH="$HOME/.local/bin:$PATH"
```

Or run `web-ext` via `npx` without global installation: `npx web-ext@10 sign ...`.

```bash
# launch Firefox with the extension loaded temporarily (npm start script)
npm start
# or directly
web-ext run --firefox=/usr/bin/firefox
```

Another option: open `about:debugging#/runtime/this-firefox`, click "Load Temporary Add-on…" and select `manifest.json` in the repository root. A temporary add-on is removed when the browser restarts.

## First run: private window access

After installation, if the extension does not yet have private-window access, an onboarding page opens automatically:

1. Click "Open about:addons" (or go to `about:addons` manually).
2. Find `quick-proxy-settings` and open the "Details" tab.
3. Under "Run in Private Windows", choose "Allow".
4. Go back to the onboarding page — it checks access automatically when the tab regains focus (you can also click "Check again" or simply open the popup).

Until permission is granted, trying to apply a profile returns the `no-private-access` error, a red `!` appears on the toolbar icon, and both the popup and the options page let you open the access setup.

## Usage

### Popup

- Clicking a profile row applies it; clicking the already active profile re-applies its settings, and for a PAC profile that reloads the PAC file.
- When a PAC profile is active, the popup shows a "Reload PAC" button that fetches the PAC file again, like the Reload button in Firefox's own connection settings.
- The active profile is marked with a checkmark and a blue outline.
- The "Return control to browser" button clears the extension's settings and returns control to Firefox (enabled only while the extension controls the proxy).
- The "Settings" button opens the profile management page.

### Keyboard shortcuts

- `Alt+Shift+P` — open the popup.
- `Alt+Shift+S` — next profile in a cycle; if no profile is active (or its ID is not in the list), the first profile in the list is applied.
- Change shortcuts in `about:addons` → gear icon → "Manage Extension Shortcuts".

### Options page

- Profile list with badge label, name, short summary of settings, an "active" tag on the current one, and `↑`, `↓`, "Duplicate", "Edit" and "Delete" buttons. An active PAC profile also gets a "Reload PAC" button. Action buttons include the profile name in their accessible labels.
- The order of profiles defines the cycling order for `Alt+Shift+S`.
- Saving edits to the active profile applies the new settings immediately.
- Deleting the active profile applies the built-in initial direct-connection profile ("No proxy", created on first run) if it is still in the list, and otherwise the first remaining profile. The last remaining profile cannot be deleted.
- "Export" saves all profiles (without the active selection) to a JSON file; "Import" appends valid profiles from such a JSON file with fresh IDs and skips invalid entries (up to 100 profiles and 1 MB per file).
- The options page also has a button opening the "Private window access" onboarding page.
- Closing the profile editor returns keyboard focus to the button that opened it.

### Badge and statuses

Badge priority:

1. Amber `!` — proxy settings are controlled by another extension or by policy (`controlled_by_other_extensions` / `not_controllable`).
2. Red `!` — an error (`no-private-access`, `pac-error`, `set-failed`, `api-unavailable`).
3. Active profile's badge label on its color — the extension controls the proxy.
4. Empty — Firefox manages the proxy, no active profile applied.

The icon tooltip (title) shows the active profile's name or the reason for the current status/error.

Notifications are shown without in-notification buttons (`notifications.onButtonClicked` is not implemented in Firefox): clicking a notification opens the onboarding page (if private-window access is missing) or the profile options page (if access is granted). Identical notifications (errors, access required, conflict or locked proxy) are throttled for 60 seconds; the last shown notice is stored in `browser.storage.local` (`lastErrorNotice`), so the throttle also survives background script restarts. Failed UI actions (for example if the background script does not answer) are shown as an error banner in the popup and as a message on the onboarding page instead of failing silently.

## Profiles and value validation

On first run, three gray (`#808080`) starter profiles are created automatically in storage — "No proxy" (badge `OFF`, mode `none`), "System" (`SYS`, mode `system`) and "Auto-detect (WPAD)" (`WPD`, mode `autoDetect`) — with none of them applied (`activeProfileId: null`). These profiles can be edited, reordered and deleted like any others.

Supported modes:

- **No proxy** (`none`) — direct connection. The extension keeps control of `proxy.settings` for the selected `none` value until you return control to the browser. This is the only mode that does not use the exclusion list or the `autoLogin` flag (Firefox disables both when no proxy is used).
- **Use system proxy settings** (`system`).
- **Auto-detect (WPAD)** (`autoDetect`).
- **Manual proxy configuration** (`manual`) — HTTP and/or SOCKS proxy (at least one of `http` or `socks` must be filled in):
  - addresses in `host:port` format (IPv6 in square brackets: `[::1]:1080`), `http://`/`socks5://` schemes are not accepted;
  - port 1–65535;
  - "Also use this proxy for HTTPS" (`httpProxyAll`) reuses the HTTP proxy for SSL (saved only when an HTTP proxy is set);
  - SOCKS v4/v5 (`socksVersion`); for v4, DNS proxying is forcibly disabled;
  - "Proxy DNS through SOCKS (v5)" (`proxyDNS`).
- **Automatic proxy configuration URL (PAC)** (`autoConfig`) — `http://` or `https://` only (a non-empty valid URL with one of these schemes).

For every mode except `none` (`system`, `autoDetect`, `manual`, `autoConfig`), the options page also shows:
- the exclusion list ("No proxy for", `passthrough`), normalized into a comma-separated list (commas and line breaks are accepted as input separators); entries with control characters or spaces inside an entry are rejected; a `*` wildcard is allowed (the UI shows a reminder that it is a pattern);
- "Do not prompt for authentication if the password is saved" (`autoLogin`).

Firefox's own connection settings keep these two fields available for all modes except "No proxy", so the extension saves and passes them for `system`, `autoDetect` and `autoConfig` as well as `manual`. `none` stores only its `proxyType`.

General rules: name — non-empty, up to 60 characters; badge label — 1–4 non-whitespace characters; color — `#rrggbb`. The "Reload PAC" button and re-applying an active PAC profile reload the PAC file. All state-changing operations run sequentially (serialized in the background script) to prevent race conditions during rapid switching.

## Data storage and privacy

- All data is stored locally in `browser.storage.local` under `state` (profiles, `activeProfileId`, `schemaVersion`), `lastError` (last error), `lastErrorNotice` (time and text of the last notification, used only for the 60-second throttle) and `stateBackup` (a copy of the raw stored state written before normalization discards data, for example after an unknown future schema version).
- When loading, `state` is normalized and re-saved if the normalized object differs from the stored one; the comparison uses `JSON.stringify`, so it is sensitive to property order and unexpected fields. This is harmless: the worst case is one extra rewrite of the normalized state, and the data itself is validated and cleaned.
- The manifest declares `data_collection_permissions.required: ["none"]` — the extension collects and sends no user data or telemetry.
- The extension requests no access to websites (`host_permissions` is absent) and makes no external network requests itself. The only network request related to its work is performed by Firefox itself when downloading the PAC file from the URL you entered in a PAC profile.
- Requested permissions: `proxy` (read and change proxy settings), `storage` (store profiles locally) and `notifications` (notify about errors and missing private-window access). Permission to run in private windows is granted manually by the user in `about:addons`.

## Development

```bash
npm start         # launch Firefox with the temporary extension (web-ext run --firefox=/usr/bin/firefox)
npm test          # unit tests for model, proxy rules, background proxy-control logic (mocked browser API), UI helpers and locales (node --test tests/*.test.mjs)
npm run smoke     # headless Firefox smoke test: background.js loads, getState responds, system profile applies passthrough/autoLogin, Reload PAC in popup/options fetches the PAC file, dark-theme contrast check (skips if Firefox is missing)
npm run lint      # web-ext lint
npm run build     # web-ext build --overwrite-dest → web-ext-artifacts/
npm run icons     # regenerate icons (pure Python, no dependencies)
npm run screenshots  # recapture AMO store screenshots (RU → store-assets/, EN → store-assets/en/)
```

Repository layout:

```
manifest.json                 MV3 extension manifest (strict_min_version 142.0, default_locale en)
background.js                 background entry point: registers event listeners and routes them
lib/proxy-control.js          background logic: apply/clear, control tracking, profiles, event handlers
lib/proxy-rules.js            pure proxy rules: PAC reload, control reconciliation, failure code mapping
lib/notifications.js          desktop notifications and persisted error-notification throttling
lib/ui-rpc.js                 shared UI helpers: runtime RPC, stateChanged subscription, onboarding tab
lib/constants.js              constants, storage keys, error codes and default profile IDs
lib/model.js                  pure model: validation, normalization, CRUD, duplicate, export/import, profile cycling
lib/store.js                  loading/saving state (storage.local)
lib/i18n.js                   page localization via data-i18n* attributes
lib/summary.js                short summary of profile settings
lib/status-ui.js              status banners for the UI
lib/util.js                   small shared helpers (text truncation)
_locales/{ru,en}/messages.json UI strings (ru and en)
styles/common.css             shared styles (light and dark themes via prefers-color-scheme)
popup/                        popup (index.html, popup.css, popup.js)
options/                      profile management page (index.html, options.css, options.js)
onboarding/                   private-window access onboarding (index.html, onboarding.css, onboarding.js)
icons/                        icons 16/32/48/96 px
scripts/generate_icons.py     icon generator (stdlib Python)
scripts/marionette.py         shared minimal Marionette client and free-port helper (stdlib Python)
scripts/smoke_test.py         headless Firefox smoke test via Marionette (stdlib Python)
scripts/capture_store_screenshots.py  UI screenshots for AMO via Marionette (stdlib Python)
store-assets/                 AMO listing assets: 1280×800 PNG screenshots (RU and en/), captions.*.txt and description.en.txt
tests/                        unit tests for model, proxy rules, proxy control, UI helpers and locales (node:test)
.github/workflows/ci.yml      CI: unit tests, web-ext lint, build, Python syntax check and smoke test
package.json                  npm scripts and web-ext settings (webExt.ignoreFiles)
README.md                     this English README (default version)
README.ru.md                  Russian version of this README
```

## Building and signing for AMO

Build the archive:

```bash
npm run build
# → web-ext-artifacts/quick-proxy-settings-0.1.6.zip
```

The file name comes from `manifest.json` (`version`). The archive contains only the files needed to run the extension (code, styles, icons, `_locales`, `manifest.json`): `README*.md`, `tests/`, `scripts/`, `store-assets/`, `package.json` and `web-ext-artifacts/` are excluded via `webExt.ignoreFiles` in `package.json`.

For permanent installation in regular Firefox (and for self-distribution) the extension must be signed by Mozilla Add-ons. API keys are created in the AMO developer dashboard (`https://addons.mozilla.org/developers/` → API Keys). Signing is done by the owner of the keys:

```bash
export WEB_EXT_API_KEY="user:XXXXX:YYYYY"
export WEB_EXT_API_SECRET="..."
web-ext sign --source-dir . --channel unlisted
```

or with explicit flags:

```bash
web-ext sign --source-dir . --channel unlisted \
  --api-key "user:XXXXX:YYYYY" --api-secret "..."
```

If `web-ext` is not in PATH, use `npx web-ext@10 sign ...` instead of `web-ext sign ...` (the remaining flags are the same).

- `--channel unlisted` — self-signed (unlisted) add-on: it is not published in the AMO catalog, but gets signed and installs in regular Firefox.
- The resulting `.xpi` appears in `web-ext-artifacts/` (path comes from `webExt.artifactsDir`); install it by dragging it into a Firefox window or via `about:addons` → gear icon → "Install Add-on From File…".
- Before signing, it is useful to run `web-ext lint --source-dir .` (or `npm run lint`): currently it reports 0 errors, 0 warnings and 0 notices.

### Public AMO catalog listing (`listed`)

For the add-on to appear in AMO search and be installable with a button from its listing page, upload the `web-ext-artifacts/quick-proxy-settings-<version>.zip` archive through the AMO website:

1. Open [Developer Hub → My Add-ons](https://addons.mozilla.org/developers/addons) → `quick-proxy-settings` → **Manage Status & Versions** → **Upload a New Version**.
2. On the "How would you like your add-on to be distributed?" step, click **Change** and choose **On this site** (public channel). Self-distributed (`unlisted`) is selected by default there.
3. Upload the zip, fill in the listing (summary and full description, category, license) and submit it for review.

The first public version goes through review (from a few hours to several days). An already uploaded version cannot be converted from `unlisted` to `listed` — a new version with a higher version number is always required. Existing installed copies of the extension continue to receive updates automatically.

A ready-made English full description for the Full description field (plain text without Markdown, explaining permissions and limitations) is stored in `store-assets/description.en.txt`.

Draft plain-text release notes for the current version (`0.1.6`) for the "Release notes" field are in `store-assets/release-notes.en.txt` and `store-assets/release-notes.ru.txt` (one per listing language).

#### Screenshots for the add-on page

Ready-made frames are in `store-assets/` (Russian UI — main set, since AMO uses one set of images for all locales) and `store-assets/en/` (English UI). All files are PNGs of exactly `1280×800`, with no text captions baked into the image:

| File | What it shows |
| --- | --- |
| `01-popup.png` | Popup with colored badges, an active PAC profile, the Reload PAC and return-control buttons |
| `02-options-profiles.png` | Options page with a list of 5 profiles covering different modes, duplicate actions, export/import and Reload PAC |
| `03-edit-profile.png` | Edit form of a manual HTTP/SOCKS profile |
| `04-onboarding.png` | First-run screen — private window access |

Screenshots can be recaptured with a pure Python script (stdlib only, no `selenium` or Pillow). The script launches an isolated temporary headless Firefox profile, temporarily installs the extension from the repository root, grants it private-window access, really applies the PAC profile against a temporary local PAC server (via `browser.proxy.settings`) and captures the UI, checking dimensions, centering, absence of clipped strings, UI language and untranslated locale keys. Your main Firefox profile's proxy settings are not touched, and the temporary Firefox profile is deleted after capture:

```bash
npm run screenshots                                    # RU → store-assets/
python3 scripts/capture_store_screenshots.py --lang en  # EN → store-assets/en/
```

For the `ru` locale, the Russian Firefox language pack must be installed on the system (for `en`, the built-in `en-US` locale is used); if the browser UI language does not match `--lang`, the script stops with an error rather than saving frames in an unexpected language.

To upload them on AMO, open `https://addons.mozilla.org/developers/addon/quick-proxy-settings/edit` (section **Images** / Graphic assets → **Edit** → **Upload screenshot**). Images are shared across all listing languages, while captions for them are set separately per language via the locale switcher. Ready-made captions are in `store-assets/captions.ru.txt` (for the Russian listing language) and `store-assets/captions.en.txt` (for English): 4 lines each, in the order of files `01` → `04` (line N goes into the caption of the N-th uploaded screenshot). The screenshots section appears on the listing after uploading a `listed` version.
