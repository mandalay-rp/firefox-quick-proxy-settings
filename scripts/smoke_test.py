#!/usr/bin/env python3
"""Smoke test: load the extension in headless Firefox and query getState.

Launches an isolated temporary Firefox profile over Marionette (Python stdlib
only, no selenium), installs the extension from the repository root as a
temporary add-on, opens the popup page and verifies that the background script
answers the getState RPC with a valid state/status payload. Also applies a
system profile and checks that the Reload PAC buttons in the popup and options
page reload an active PAC profile even when Firefox's own proxy prefs already
match the profile.

Usage:
    python3 scripts/smoke_test.py

Exits with code 0 and prints SKIP when Firefox is not installed.
"""
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from marionette import Marionette, find_free_port  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EXT_ID = "quick-proxy-settings@dalay.local"
PAC_REQUESTS = []
PAC_LOCK = threading.Lock()


class PacHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        with PAC_LOCK:
            PAC_REQUESTS.append(self.path)
        body = b'function FindProxyForURL(url, host) { return "DIRECT"; }\n'
        self.send_response(200)
        self.send_header("Content-Type", "application/x-ns-proxy-autoconfig")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


def pac_request_count():
    with PAC_LOCK:
        return len(PAC_REQUESTS)


def assert_dark_theme_contrast(mn, url, ready_js, selectors):
    mn.ctx("chrome")
    mn.chrome(
        """
        Services.prefs.setIntPref("ui.systemUsesDarkTheme", 1);
        Services.prefs.setIntPref("layout.css.prefers-color-scheme.content-override", 0);
        return true;
        """
    )
    mn.ctx("content")
    mn.call("WebDriver:Navigate", {"url": url})
    for _ in range(80):
        if mn.content("return document.readyState;") == "complete":
            break
        time.sleep(0.1)
    else:
        raise RuntimeError(f"dark theme page did not finish loading: {url}")
    for _ in range(60):
        if mn.content(ready_js):
            break
        time.sleep(0.1)
    else:
        raise RuntimeError(f"dark theme page did not render content: {url}")
    result = mn.content(
        """
        const parse = (value) => {
          const m = /rgba?\\(([^)]+)\\)/.exec(value || "");
          if (!m) return null;
          const parts = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
          return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
        };
        const lum = ({ r, g, b }) => {
          const f = (v) => {
            v /= 255;
            return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
          };
          return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
        };
        const ratio = (a, b) => {
          const l1 = lum(a);
          const l2 = lum(b);
          return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        };
        const backgroundFor = (el) => {
          let cur = el;
          while (cur && cur.nodeType === 1) {
            const color = parse(getComputedStyle(cur).backgroundColor);
            if (color && color.a > 0.5) return color;
            cur = cur.parentElement;
          }
          return parse(getComputedStyle(document.body).backgroundColor);
        };
        const results = [];
        for (const sel of arguments[0]) {
          const el = document.querySelector(sel);
          if (!el) continue;
          const fg = parse(getComputedStyle(el).color);
          const bg = backgroundFor(el);
          if (fg && bg) {
            results.push({ selector: sel, ratio: Math.round(ratio(fg, bg) * 100) / 100 });
          }
        }
        return {
          dark: window.matchMedia("(prefers-color-scheme: dark)").matches,
          minRatio: results.length ? Math.min(...results.map((r) => r.ratio)) : 0,
          results,
        };
        """,
        [selectors],
    )
    if not result.get("dark"):
        raise RuntimeError(f"dark color scheme did not activate: {result}")
    if result.get("minRatio", 0) < 4.5:
        raise RuntimeError(f"dark theme contrast is too low: {result}")
    return result


def main():
    firefox = shutil.which("firefox") or shutil.which("firefox-esr")
    if not firefox:
        for candidate in ("/usr/bin/firefox", "/usr/bin/firefox-esr"):
            if os.path.exists(candidate):
                firefox = candidate
                break
    if not firefox:
        print("SKIP: Firefox is not installed (smoke test needs a local Firefox)")
        return 0

    profile_dir = tempfile.mkdtemp(prefix="ffqps-smoke-")
    port = int(os.environ.get("QPS_MARIONETTE_PORT", "0")) or find_free_port()
    proc = None
    mn = None
    pac_server = None
    log_path = os.path.join(profile_dir, "firefox.log")
    try:
        pac_server = ThreadingHTTPServer(("127.0.0.1", 0), PacHandler)
        pac_port = pac_server.server_address[1]
        pac_url = f"http://127.0.0.1:{pac_port}/proxy.pac"
        threading.Thread(target=pac_server.serve_forever, daemon=True).start()
        prefs = [
            'user_pref("browser.shell.checkDefaultBrowser", false);',
            'user_pref("browser.startup.homepage_override.mstone", "ignore");',
            'user_pref("browser.aboutwelcome.enabled", false);',
            'user_pref("datareporting.policy.dataSubmissionEnabled", false);',
            'user_pref("datareporting.healthreport.uploadEnabled", false);',
            'user_pref("app.update.auto", false);',
            'user_pref("app.update.enabled", false);',
            'user_pref("extensions.update.enabled", false);',
            'user_pref("toolkit.telemetry.enabled", false);',
            'user_pref("browser.startup.page", 0);',
            'user_pref("network.proxy.type", 2);',
            f'user_pref("network.proxy.autoconfig_url", "{pac_url}");',
            f'user_pref("marionette.port", {port});',
        ]
        with open(os.path.join(profile_dir, "user.js"), "w", encoding="utf-8") as fh:
            fh.write("\n".join(prefs) + "\n")

        log = open(log_path, "wb")
        try:
            proc = subprocess.Popen(
                [
                    firefox,
                    "-marionette",
                    "-remote-allow-system-access",
                    "-headless",
                    "-no-remote",
                    "-foreground",
                    "-profile",
                    profile_dir,
                ],
                stdout=log,
                stderr=subprocess.STDOUT,
                env={**os.environ, "MOZ_REMOTE_ALLOW_SYSTEM_ACCESS": "1"},
            )
        finally:
            log.close()

        mn = Marionette(port)
        mn.call("WebDriver:NewSession", {"capabilities": {}})
        handle = mn.call("WebDriver:GetWindowHandles")[0]

        mn.ctx("chrome")
        info = mn.chrome(
            """
            return (async () => {
              const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
              const { FileUtils } = ChromeUtils.importESModule("resource://gre/modules/FileUtils.sys.mjs");
              const addon = await AddonManager.installTemporaryAddon(new FileUtils.File(arguments[0]));
              await new Promise(resolve => setTimeout(resolve, 300));
              const policy = WebExtensionPolicy.getByID(addon.id);
              return { id: addon.id, host: policy && policy.mozExtensionHostname };
            })();
            """,
            [ROOT],
        )
        if info.get("id") != EXT_ID or not info.get("host"):
            raise RuntimeError(f"unexpected add-on info: {info}")

        mn.ctx("content")
        mn.call("WebDriver:SwitchToWindow", {"handle": handle, "focus": True})
        mn.call("WebDriver:Navigate", {"url": f"moz-extension://{info['host']}/popup/index.html"})

        for _ in range(80):
            ready = mn.content("return document.readyState;")
            if ready == "complete":
                break
            time.sleep(0.1)
        else:
            raise RuntimeError("popup page did not finish loading")

        response = None
        last_error = None
        for _ in range(40):
            try:
                response = mn.content(
                    "return browser.runtime.sendMessage({ type: 'getState' });"
                )
                if response:
                    break
            except Exception as error:
                last_error = error
            time.sleep(0.25)
        if not response:
            raise RuntimeError(f"background getState did not respond: {last_error}")

        state = response.get("state")
        status = response.get("status")
        if not isinstance(state, dict) or not isinstance(state.get("profiles"), list):
            raise RuntimeError(f"invalid state in getState response: {response}")
        if len(state["profiles"]) != 3:
            raise RuntimeError(f"expected 3 default profiles, got {len(state['profiles'])}")
        if state.get("activeProfileId") is not None:
            raise RuntimeError(f"fresh install must not activate a profile: {state.get('activeProfileId')}")
        if not isinstance(status, dict) or not isinstance(status.get("levelOfControl"), str):
            raise RuntimeError(f"invalid status in getState response: {status}")
        if "controlledByUs" not in status or "apiError" not in status:
            raise RuntimeError(f"status is missing expected flags: {status}")

        # Grant private-window access and reload the add-on so applying a real
        # profile works, then verify passthrough/autoLogin reach proxy.settings
        # for a non-manual mode (system).
        mn.content("location.href = 'about:blank'; return true;")
        time.sleep(0.4)
        mn.ctx("chrome")
        mn.chrome(
            """
            return (async () => {
              const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
              const { ExtensionPermissions } = ChromeUtils.importESModule("resource://gre/modules/ExtensionPermissions.sys.mjs");
              const id = arguments[0];
              const policy = WebExtensionPolicy.getByID(id);
              await ExtensionPermissions.add(
                id,
                { permissions: ["internal:privateBrowsingAllowed"], origins: [] },
                policy.extension,
              );
              const addon = await AddonManager.getAddonByID(id);
              addon.reload();
              return true;
            })();
            """,
            [EXT_ID],
        )
        for _ in range(50):
            active = mn.chrome(
                """
                return (async () => {
                  const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
                  const a = await AddonManager.getAddonByID(arguments[0]);
                  return !!(a && a.isActive) && !!WebExtensionPolicy.getByID(arguments[0]);
                })();
                """,
                [EXT_ID],
            )
            if active:
                break
            time.sleep(0.2)
        else:
            raise RuntimeError("add-on did not reload after granting private-window access")
        time.sleep(0.6)

        mn.ctx("content")
        handle = mn.call("WebDriver:GetWindowHandles")[0]
        mn.call("WebDriver:SwitchToWindow", {"handle": handle, "focus": True})
        mn.call("WebDriver:Navigate", {"url": f"moz-extension://{info['host']}/popup/index.html"})
        for _ in range(80):
            if mn.content("return document.readyState;") == "complete":
                break
            time.sleep(0.1)

        system_profile = {
            "id": "smoke-sys",
            "name": "Smoke system",
            "badge": "SYS",
            "color": "#808080",
            "settings": {
                "proxyType": "system",
                "passthrough": "localhost, .corp.local, 192.168.*",
                "autoLogin": True,
            },
        }
        mn.content(
            """
            return browser.storage.local.set({
              state: {
                schemaVersion: 1,
                activeProfileId: null,
                profiles: [arguments[0]],
              },
            });
            """,
            [system_profile],
        )
        applied = mn.content(
            "return browser.runtime.sendMessage({ type: 'apply', profileId: 'smoke-sys' });"
        )
        if not applied or applied.get("ok") is not True:
            raise RuntimeError(f"apply failed: {applied}")
        if not applied.get("state", {}).get("activeProfileId") == "smoke-sys":
            raise RuntimeError(f"activeProfileId was not set: {applied.get('state')}")

        current = mn.content(
            """
            return (async () => {
              const current = await browser.proxy.settings.get({});
              return { level: current.levelOfControl, value: current.value };
            })();
            """
        )
        value = current.get("value") or {}
        if current.get("level") != "controlled_by_this_extension":
            raise RuntimeError(f"unexpected levelOfControl after apply: {current}")
        if value.get("proxyType") != "system":
            raise RuntimeError(f"unexpected proxyType after apply: {value}")
        if value.get("autoLogin") is not True:
            raise RuntimeError(f"autoLogin was not passed to proxy.settings: {value}")
        passthrough = value.get("passthrough") or ""
        if "localhost" not in passthrough or ".corp.local" not in passthrough:
            raise RuntimeError(f"passthrough was not passed for system mode: {value}")

        cleared = mn.content("return browser.runtime.sendMessage({ type: 'clear' });")
        if not cleared or cleared.get("ok") is not True:
            raise RuntimeError(f"clear failed: {cleared}")
        if cleared.get("state", {}).get("activeProfileId") is not None:
            raise RuntimeError(f"activeProfileId was not cleared: {cleared.get('state')}")

        # Firefox's underlying prefs already point at this exact PAC URL (see
        # user.js above), so clear()+set() would be a no-op for the PAC manager.
        # The extension must still force a fresh fetch when re-applying it.
        pac_profile = {
            "id": "smoke-pac",
            "name": "Smoke PAC",
            "badge": "PAC",
            "color": "#bf5af2",
            "settings": {
                "proxyType": "autoConfig",
                "autoConfigUrl": pac_url,
                "passthrough": "",
                "autoLogin": False,
            },
        }
        mn.content(
            """
            return browser.storage.local.set({
              state: {
                schemaVersion: 1,
                activeProfileId: null,
                profiles: [arguments[0]],
              },
            });
            """,
            [pac_profile],
        )
        applied_pac = mn.content(
            "return browser.runtime.sendMessage({ type: 'apply', profileId: 'smoke-pac' });"
        )
        if not applied_pac or applied_pac.get("ok") is not True:
            raise RuntimeError(f"PAC apply failed: {applied_pac}")
        for _ in range(40):
            visible = mn.content(
                """
                const b = document.getElementById('refresh-pac');
                return !!(b && !b.hidden && !b.disabled);
                """
            )
            if visible:
                break
            time.sleep(0.1)
        else:
            raise RuntimeError("Reload PAC button is not visible for the active PAC profile")
        before_reload = pac_request_count()
        mn.content("document.getElementById('refresh-pac').click(); return true;")
        for _ in range(60):
            if pac_request_count() > before_reload:
                break
            time.sleep(0.1)
        else:
            raise RuntimeError("the Reload PAC button did not fetch the PAC file again")
        pac_current = mn.content(
            """
            return (async () => {
              const current = await browser.proxy.settings.get({});
              return { level: current.levelOfControl, value: current.value };
            })();
            """
        )
        if pac_current.get("level") != "controlled_by_this_extension":
            raise RuntimeError(f"unexpected PAC levelOfControl: {pac_current}")
        pac_value = pac_current.get("value") or {}
        if pac_value.get("proxyType") != "autoConfig" or pac_value.get("autoConfigUrl") != pac_url:
            raise RuntimeError(f"PAC URL was not restored after reload: {pac_value}")

        # The options page exposes the same reload action for an active PAC profile.
        mn.call("WebDriver:Navigate", {"url": f"moz-extension://{info['host']}/options/index.html"})
        for _ in range(80):
            if mn.content("return document.readyState;") == "complete":
                break
            time.sleep(0.1)
        for _ in range(40):
            options_ready = mn.content(
                """
                const button = document.querySelector('#profiles [data-action="reload-pac"]');
                if (!button || button.disabled) return false;
                window.__qpsReloadPacButton = button;
                return true;
                """
            )
            if options_ready:
                break
            time.sleep(0.1)
        else:
            raise RuntimeError("Reload PAC button is not visible on the options page for the active PAC profile")
        before_options_reload = pac_request_count()
        mn.content("window.__qpsReloadPacButton.click(); return true;")
        for _ in range(60):
            if pac_request_count() > before_options_reload:
                break
            time.sleep(0.1)
        else:
            raise RuntimeError("the options page Reload PAC button did not fetch the PAC file again")

        cleared_pac = mn.content("return browser.runtime.sendMessage({ type: 'clear' });")
        if not cleared_pac or cleared_pac.get("ok") is not True:
            raise RuntimeError(f"PAC clear failed: {cleared_pac}")

        base_url = f"moz-extension://{info['host']}"
        popup_dark = assert_dark_theme_contrast(
            mn,
            f"{base_url}/popup/index.html",
            "return document.querySelectorAll('#profiles .profile').length > 0;",
            [
                "body",
                ".status-line",
                ".profile-name",
                ".profile-summary",
                ".popup-footer .btn",
            ],
        )
        options_dark = assert_dark_theme_contrast(
            mn,
            f"{base_url}/options/index.html",
            "return document.querySelectorAll('#profiles .profile-row').length > 0;",
            [
                "body",
                ".subtitle",
                ".profile-name",
                ".profile-summary",
                ".btn",
                ".btn-primary",
                ".hint",
            ],
        )

        print(
            "PASS: background.js loaded, getState returned "
            f"{len(state['profiles'])} profiles, levelOfControl={status['levelOfControl']}; "
            "apply passed passthrough/autoLogin for system mode, clear released control, "
            "Reload PAC in popup and options forced a fresh PAC fetch, and dark theme "
            f"contrast checked (popup min {popup_dark['minRatio']}, options min "
            f"{options_dark['minRatio']})"
        )
        return 0
    except Exception as error:
        print(f"FAIL: {error}", file=sys.stderr)
        try:
            with open(log_path, "r", encoding="utf-8", errors="replace") as fh:
                tail = fh.read()[-2000:]
            if tail.strip():
                print("Firefox log tail:\n" + tail, file=sys.stderr)
        except OSError:
            pass
        return 1
    finally:
        if mn:
            mn.close()
        if proc:
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()
        if pac_server:
            pac_server.shutdown()
            pac_server.server_close()
        shutil.rmtree(profile_dir, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
