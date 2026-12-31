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
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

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


class Marionette:
    def __init__(self, port, timeout=30.0):
        deadline = time.monotonic() + timeout
        last_error = None
        while time.monotonic() < deadline:
            try:
                self.sock = socket.create_connection(("127.0.0.1", port), timeout=2.0)
                break
            except OSError as error:
                last_error = error
                time.sleep(0.2)
        else:
            raise RuntimeError(f"cannot connect to Marionette on port {port}: {last_error}")
        self.sock.settimeout(60.0)
        self.msg_id = 0
        self._recv()

    def _recv(self):
        header = b""
        while b":" not in header:
            chunk = self.sock.recv(1)
            if not chunk:
                raise RuntimeError("Marionette connection closed")
            header += chunk
        length = int(header[:-1])
        data = b""
        while len(data) < length:
            chunk = self.sock.recv(length - len(data))
            if not chunk:
                raise RuntimeError("Marionette connection closed")
            data += chunk
        return json.loads(data)

    def call(self, name, params=None):
        self.msg_id += 1
        payload = json.dumps([0, self.msg_id, name, params or {}]).encode()
        self.sock.sendall(str(len(payload)).encode() + b":" + payload)
        while True:
            msg = self._recv()
            if isinstance(msg, list) and len(msg) >= 4 and msg[0] == 1 and msg[1] == self.msg_id:
                if msg[2]:
                    raise RuntimeError(f"{name}: {json.dumps(msg[2], ensure_ascii=False)}")
                return msg[3]

    def ctx(self, value):
        self.call("Marionette:SetContext", {"value": value})

    def chrome(self, script, args=None):
        return self.call(
            "WebDriver:ExecuteScript",
            {"script": script, "args": args or [], "newSandbox": False, "sandbox": "system"},
        )["value"]

    def content(self, script, args=None):
        return self.call(
            "WebDriver:ExecuteScript",
            {"script": script, "args": args or []},
        )["value"]

    def close(self):
        try:
            self.call("Marionette:DeleteSession", {})
        except Exception:
            pass
        try:
            self.sock.close()
        except Exception:
            pass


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

    profile_dir = tempfile.mkdtemp(prefix="ffqps-smoke-", dir="/tmp/opencode")
    port = 2837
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
                const button = Array.from(document.querySelectorAll('.profile-actions button'))
                  .find(el => !el.disabled && (el.textContent === 'Reload PAC' || el.textContent === 'Обновить PAC'));
                if (!button) return false;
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

        print(
            "PASS: background.js loaded, getState returned "
            f"{len(state['profiles'])} profiles, levelOfControl={status['levelOfControl']}; "
            "apply passed passthrough/autoLogin for system mode, clear released control, "
            "and Reload PAC in popup and options forced a fresh PAC fetch"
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
