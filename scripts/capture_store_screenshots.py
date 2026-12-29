#!/usr/bin/env python3
"""Capture AMO store screenshots (1280x800 PNG) of the real extension UI.

Uses Firefox Marionette over a raw TCP socket (Python stdlib only, no selenium).
Launches an isolated temporary Firefox profile in headless mode, temporarily
installs the extension from the repository root, grants private-browsing access
(so proxy settings can really be applied) and captures four screens.

Usage:
    python3 scripts/capture_store_screenshots.py [--lang ru|en] [--out DIR]

Files are written to store-assets/ (ignored by web-ext build/lint via package.json).
"""
import argparse
import base64
import json
import os
import shutil
import socket
import struct
import subprocess
import tempfile
import time

EXT_ID = "quick-proxy-settings@dalay.local"
WIDTH = 1280
HEIGHT = 800
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class Marionette:
    def __init__(self, port):
        self.sock = self._connect(port)
        self.msg_id = 0
        self._recv()

    def _connect(self, port):
        deadline = time.time() + 40
        while time.time() < deadline:
            try:
                return socket.create_connection(("127.0.0.1", port), timeout=60)
            except OSError:
                time.sleep(0.25)
        raise RuntimeError("cannot connect to Marionette")

    def _recv(self):
        buf = b""
        while b":" not in buf:
            chunk = self.sock.recv(1)
            if not chunk:
                raise RuntimeError("Marionette socket closed")
            buf += chunk
        length = int(buf[:-1])
        data = b""
        while len(data) < length:
            chunk = self.sock.recv(length - len(data))
            if not chunk:
                raise RuntimeError("Marionette socket closed mid-payload")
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
        return self.call("WebDriver:ExecuteScript", {"script": script, "args": args or []})["value"]

    def switch(self, handle):
        self.ctx("content")
        self.call("WebDriver:SwitchToWindow", {"handle": handle, "focus": True})

    def handles(self):
        return self.call("WebDriver:GetWindowHandles", {})

    def current_handle(self):
        return self.call("WebDriver:GetWindowHandle", {})["value"]

    def nav(self, url):
        self.call("WebDriver:Navigate", {"url": url})

    def screenshot(self):
        res = self.call("WebDriver:TakeScreenshot", {"full": False})
        b64 = res["value"] if isinstance(res, dict) else res
        return base64.b64decode(b64)

    def close(self):
        try:
            self.call("Marionette:DeleteSession", {})
        except Exception:
            pass
        self.sock.close()


def png_size(data):
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError("not a PNG")
    return struct.unpack(">II", data[16:24])


class Runner:
    def __init__(self, lang, port, profile_dir):
        self.lang = lang
        self.locale_tag = "ru" if lang == "ru" else "en-US"
        self.accept_lang = "ru, en-US, en" if lang == "ru" else "en-US, en"
        self.port = port
        self.profile_dir = profile_dir
        self.mn = None
        self.proc = None
        self.page = None
        self.host = None

    def start(self):
        prefs = [
            'user_pref("browser.shell.checkDefaultBrowser", false);',
            'user_pref("browser.startup.homepage_override.mstone", "ignore");',
            'user_pref("browser.aboutwelcome.enabled", false);',
            'user_pref("datareporting.policy.dataSubmissionEnabled", false);',
            'user_pref("datareporting.healthreport.uploadEnabled", false);',
            'user_pref("app.update.auto", false);',
            'user_pref("app.update.enabled", false);',
            'user_pref("extensions.update.enabled", false);',
            'user_pref("extensions.getAddons.cache.enabled", false);',
            'user_pref("toolkit.telemetry.enabled", false);',
            'user_pref("browser.startup.page", 0);',
            'user_pref("ui.systemUsesDarkTheme", 0);',
            'user_pref("layout.css.devPixelsPerPx", "1.0");',
            f'user_pref("marionette.port", {self.port});',
            f'user_pref("intl.locale.requested", "{self.locale_tag}");',
            f'user_pref("intl.accept_languages", "{self.accept_lang}");',
        ]
        with open(os.path.join(self.profile_dir, "user.js"), "w") as fh:
            fh.write("\n".join(prefs) + "\n")

        firefox = shutil.which("firefox") or "/usr/bin/firefox"
        self.log = open(os.path.join(self.profile_dir, "firefox.log"), "wb")
        self.proc = subprocess.Popen(
            [
                firefox,
                "-marionette",
                "-remote-allow-system-access",
                "-headless",
                "-no-remote",
                "-foreground",
                "-width",
                str(WIDTH),
                "-height",
                str(HEIGHT),
                "-profile",
                self.profile_dir,
            ],
            stdout=self.log,
            stderr=subprocess.STDOUT,
            env={**os.environ, "LANG": f"{self.locale_tag}.UTF-8", "LC_ALL": f"{self.locale_tag}.UTF-8"},
        )
        self.mn = Marionette(self.port)
        self.mn.call("WebDriver:NewSession", {"capabilities": {}})
        self.h0 = self.mn.handles()[0]
        self.ensure_viewport()

    def to_chrome(self):
        self.mn.ctx("content")
        self.mn.switch(self.h0)
        self.mn.ctx("chrome")

    def ensure_viewport(self):
        # In headless mode outer size equals viewport size; adjust just in case.
        for _ in range(5):
            self.mn.switch(self.mn.current_handle())
            size = self.mn.content("return {iw: innerWidth, ih: innerHeight, ow: outerWidth, oh: outerHeight};")
            if size["iw"] == WIDTH and size["ih"] == HEIGHT:
                return
            self.mn.ctx("chrome")
            self.mn.chrome(
                "window.resizeTo(arguments[0], arguments[1]); return true;",
                [size["ow"] + (WIDTH - size["iw"]), size["oh"] + (HEIGHT - size["ih"])],
            )
            time.sleep(0.3)

    def to_content_on(self, handle):
        self.mn.switch(handle)
        self.page = handle
        for _ in range(60):
            info = self.mn.content("return {ready: document.readyState};")
            if info["ready"] == "complete":
                return
            time.sleep(0.1)

    def open_page(self, path):
        handle = self.page
        if handle is None or handle not in self.mn.handles():
            handle = self.mn.handles()[0]
        self.to_content_on(handle)
        self.mn.nav(f"moz-extension://{self.host}/{path}")
        for _ in range(80):
            info = self.mn.content("return {ready: document.readyState, url: location.href};")
            if info["ready"] == "complete" and info["url"].endswith("/" + path):
                break
            time.sleep(0.1)
        else:
            raise RuntimeError(f"page {path} failed to load")
        time.sleep(0.35)

    def rpc(self, type_, payload=None):
        msg = {"type": type_, **(payload or {})}
        return self.mn.content(
            "return browser.runtime.sendMessage(arguments[0]);",
            [msg],
        )

    def install(self):
        self.to_chrome()
        res = self.mn.chrome(
            """
            return (async () => {
              const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
              const { FileUtils } = ChromeUtils.importESModule("resource://gre/modules/FileUtils.sys.mjs");
              const addon = await AddonManager.installTemporaryAddon(new FileUtils.File(arguments[0]));
              const policy = WebExtensionPolicy.getByID(addon.id);
              return { id: addon.id, host: policy.mozExtensionHostname };
            })();
            """,
            [ROOT],
        )
        self.host = res["host"]
        self.page = self.mn.handles()[0]

    def close_extension_tabs(self):
        self.to_chrome()
        self.mn.chrome(
            """
            const tabs = Array.from(gBrowser.tabs);
            const keep = tabs.find(t => t.linkedBrowser.currentURI.spec === "about:blank") || tabs[0];
            for (const t of tabs) {
              if (t !== keep) gBrowser.removeTab(t, { skipPermitUnload: true });
            }
            gBrowser.selectedTab = keep;
            return gBrowser.tabs.length;
            """
        )
        time.sleep(0.4)
        self.mn.ctx("content")
        handles = self.mn.handles()
        self.h0 = handles[0]
        self.mn.switch(self.h0)
        self.mn.nav("about:blank")
        time.sleep(0.5)

    def grant_private_access(self):
        # Remove every moz-extension tab and keep one about:blank tab focused so
        # addon.reload() never closes the last tab of the browser window.
        self.close_extension_tabs()
        self.to_chrome()
        self.mn.chrome(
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
        time.sleep(2.0)
        for _ in range(40):
            try:
                active = self.mn.chrome(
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
            except Exception:
                pass
            time.sleep(0.2)
        time.sleep(0.8)
        # Surviving about:blank tab is safe to reuse (no further addon.reload calls).
        handles = self.mn.handles()
        self.h0 = self.h0 if self.h0 in handles else handles[0]
        self.page = self.h0
        self.to_content_on(self.page)

    def save_png(self, out_dir, name, data):
        w, h = png_size(data)
        if (w, h) != (WIDTH, HEIGHT):
            raise RuntimeError(f"{name}: expected {WIDTH}x{HEIGHT}, got {w}x{h}")
        os.makedirs(out_dir, exist_ok=True)
        path = os.path.join(out_dir, name)
        with open(path, "wb") as fh:
            fh.write(data)
        print(f"saved {path} ({w}x{h}, {len(data)} bytes)")

    def check_clipping(self, selector):
        clipped = self.mn.content(
            """
            return Array.from(document.querySelectorAll(arguments[0]))
              .filter(el => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow !== 'visible')
              .map(el => el.textContent.trim());
            """,
            [selector],
        )
        if clipped:
            print("  WARNING possibly clipped:", clipped)

    def center_and_shot(
        self,
        out_dir,
        filename,
        selector,
        target_height=690,
        max_width=1100,
        max_zoom=1.4,
        backdrop=None,
        card_style=None,
        hide_selectors=(),
        base_width=None,
        clip_selector="",
    ):
        params = {
            "selector": selector,
            "targetHeight": target_height,
            "maxWidth": max_width,
            "maxZoom": max_zoom,
            "backdrop": backdrop,
            "cardStyle": card_style or {},
            "hideSelectors": list(hide_selectors),
            "baseWidth": base_width,
        }
        script = """
            const p = arguments[0];
            window.scrollTo(0, 0);
            document.documentElement.style.cssText = "color-scheme: light; margin: 0; padding: 0; overflow: hidden;";
            document.body.style.cssText = [
              "display: block", "margin: 0", "padding: 0", "overflow: hidden",
              "width: 1280px", "height: 800px",
              "zoom: 1",
              "background: " + (p.backdrop || "#f6f7f9"),
            ].join(";") + ";";

            for (const sel of p.hideSelectors) {
              for (const el of document.querySelectorAll(sel)) el.style.display = "none";
            }

            const card = document.querySelector(p.selector);
            // Reset inherited zoom / offsets left on ancestors by previous shots
            // (e.g. .page was scaled for 02-options-profiles.png before 03-editor).
            let anc = card.parentElement;
            while (anc && anc !== document.documentElement) {
              anc.style.zoom = "1";
              anc.style.position = "";
              anc.style.left = "";
              anc.style.top = "";
              anc = anc.parentElement;
            }
            card.style.position = "relative";
            card.style.left = "0px";
            card.style.top = "0px";
            card.style.margin = "0";
            if (p.baseWidth) {
              card.style.width = p.baseWidth + "px";
              card.style.maxWidth = p.baseWidth + "px";
            } else {
              card.style.maxWidth = "none";
            }
            for (const [k, v] of Object.entries(p.cardStyle)) card.style[k] = v;

            // For .page (a vertical stack of cards, not itself a card) style inner .card shadows.
            if (card.classList.contains("page")) {
              for (const c of card.querySelectorAll(".card")) {
                c.style.boxShadow = "0 14px 34px -16px rgba(15,23,42,0.14)";
              }
            }

            card.style.zoom = "1";
            let r0 = card.getBoundingClientRect();
            const z = Math.min(p.maxZoom, p.targetHeight / r0.height, p.maxWidth / r0.width);
            card.style.zoom = String(z);
            window.scrollTo(0, 0);

            for (let i = 0; i < 5; i++) {
              const r = card.getBoundingClientRect();
              const wantLeft = (1280 - r.width) / 2;
              const wantTop = (800 - r.height) / 2;
              const dx = (wantLeft - r.left) / z;
              const dy = (wantTop - r.top) / z;
              if (Math.abs(wantLeft - r.left) < 0.5 && Math.abs(wantTop - r.top) < 0.5) break;
              card.style.left = (parseFloat(card.style.left || "0") + dx) + "px";
              card.style.top = (parseFloat(card.style.top || "0") + dy) + "px";
            }

            const r = card.getBoundingClientRect();
            return {
              zoom: z,
              left: Math.round(r.left * 10) / 10,
              top: Math.round(r.top * 10) / 10,
              right: Math.round(r.right * 10) / 10,
              bottom: Math.round(r.bottom * 10) / 10,
              width: Math.round(r.width * 10) / 10,
              height: Math.round(r.height * 10) / 10,
              centerX: Math.round((r.left + r.width / 2) * 10) / 10,
              centerY: Math.round((r.top + r.height / 2) * 10) / 10,
              scaleConsistent: Math.abs(r.width - card.offsetWidth * z) < 2.5,
              ok:
                r.left >= 14 && r.right <= 1266 && r.top >= 14 && r.bottom <= 786 &&
                Math.abs(r.width - card.offsetWidth * z) < 2.5,
            };
        """
        metrics = self.mn.content(script, [params])
        print(f"{filename}: frame rect = {metrics}")
        if not metrics["ok"]:
            raise RuntimeError(f"{filename}: card does not fit inside frame margins: {metrics}")
        if abs(metrics["centerX"] - 640) > 3 or abs(metrics["centerY"] - 400) > 3:
            raise RuntimeError(f"{filename}: card is off-center: {metrics}")
        time.sleep(0.3)
        self.check_raw_i18n_keys(selector)
        if clip_selector:
            self.check_clipping(clip_selector)
        self.save_png(out_dir, filename, self.mn.screenshot())

    def check_raw_i18n_keys(self, selector):
        keys = set()
        for loc in ("ru", "en"):
            path = os.path.join(ROOT, "_locales", loc, "messages.json")
            with open(path, encoding="utf-8") as fh:
                keys.update(json.load(fh).keys())
        raw = self.mn.content(
            """
            const keySet = new Set(arguments[1]);
            const root = document.querySelector(arguments[0]);
            const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
            const bad = [];
            let node;
            while ((node = walker.nextNode())) {
              const t = node.nodeValue.trim();
              if (t && keySet.has(t)) bad.push(t);
            }
            return bad;
            """,
            [selector, sorted(keys)],
        )
        if raw:
            raise RuntimeError(f"unlocalized i18n keys visible in {selector}: {raw}")

    def shot_onboarding(self, out_dir):
        self.open_page("onboarding/index.html")
        info = self.mn.content(
            """
            return {
              uiLang: browser.i18n.getUILanguage(),
              h1: document.querySelector("h1").textContent,
            };
            """
        )
        print("onboarding locale:", info)
        if not str(info.get("uiLang", "")).lower().startswith(self.lang):
            raise RuntimeError(
                f"expected UI locale '{self.lang}', got '{info.get('uiLang')}' "
                "(check that the matching Firefox language pack is installed)"
            )
        self.center_and_shot(
            out_dir,
            "04-onboarding.png",
            ".onboarding",
            target_height=670,
            max_width=1020,
            max_zoom=1.35,
            base_width=600,
            card_style={
                "boxShadow": "0 20px 50px -20px rgba(15,23,42,0.16)",
            },
        )

    def seed_profiles(self):
        t = (lambda ru, en: ru if self.lang == "ru" else en)
        profiles = [
            {
                "name": t("Офис — HTTP-прокси", "Office HTTP proxy"),
                "badge": "HTTP",
                "color": "#0a84ff",
                "settings": {
                    "proxyType": "manual",
                    "http": "proxy.lan:8080",
                    "httpProxyAll": True,
                    "socks": "",
                    "socksVersion": 5,
                    "proxyDNS": False,
                    "passthrough": "localhost, .corp.local, 192.168.*",
                    "autoLogin": True,
                },
            },
            {
                "name": t("Без прокси (напрямую)", "Direct (no proxy)"),
                "badge": "OFF",
                "color": "#64748b",
                "settings": {"proxyType": "none"},
            },
            {
                "name": t("SOCKS5 с DNS через прокси", "SOCKS5 with remote DNS"),
                "badge": "S5",
                "color": "#8b5cf6",
                "settings": {
                    "proxyType": "manual",
                    "http": "",
                    "httpProxyAll": False,
                    "socks": "socks.lan:1080",
                    "socksVersion": 5,
                    "proxyDNS": True,
                    "passthrough": "",
                    "autoLogin": False,
                },
            },
            {
                "name": t("PAC по расписанию", "PAC script"),
                "badge": "PAC",
                "color": "#f59e0b",
                "settings": {
                    "proxyType": "autoConfig",
                    "autoConfigUrl": "https://example.com/proxy.pac",
                    "autoLogin": False,
                },
            },
            {
                "name": t("Настройки системы", "System proxy"),
                "badge": "SYS",
                "color": "#22c55e",
                "settings": {"proxyType": "system"},
            },
        ]
        ids = ["demo-http", "demo-off", "demo-s5", "demo-pac", "demo-sys"]
        for pid, p in zip(ids, profiles):
            p["id"] = pid
        state = {
            "schemaVersion": 1,
            "activeProfileId": None,
            "profiles": profiles,
        }
        self.open_page("popup/index.html")
        self.mn.content(
            "return browser.storage.local.set(arguments[0]);",
            [{"state": state}],
        )
        self.to_content_on(self.page)
        applied = self.rpc("apply", {"profileId": ids[0]})
        if not applied.get("ok"):
            raise RuntimeError(f"apply failed: {applied}")
        return ids[0]

    def shot_popup(self, out_dir):
        self.open_page("popup/index.html")
        for _ in range(40):
            ready = self.mn.content(
                """
                return document.querySelectorAll('#profiles .profile').length === 5
                    && !!document.querySelector('#profiles .profile.is-active');
                """
            )
            if ready:
                break
            time.sleep(0.15)
        else:
            raise RuntimeError("popup did not render active profile list")

        self.center_and_shot(
            out_dir,
            "01-popup.png",
            "#app",
            target_height=680,
            max_width=900,
            max_zoom=1.7,
            base_width=360,
            backdrop=(
                "radial-gradient(circle at 25% 18%, rgba(10,132,255,0.14), transparent 52%), "
                "radial-gradient(circle at 78% 82%, rgba(10,132,255,0.10), transparent 50%), "
                "linear-gradient(180deg, #f8fafc 0%, #eaf0fa 100%)"
            ),
            card_style={
                "borderRadius": "14px",
                "overflow": "hidden",
                "border": "1px solid rgba(148,163,184,0.45)",
                "boxShadow": (
                    "0 32px 80px -20px rgba(15,23,42,0.30), "
                    "0 12px 28px -10px rgba(15,23,42,0.16)"
                ),
            },
            clip_selector=".profile-name, .profile-summary, .status-line",
        )
        fit = self.mn.content(
            """
            const app = document.getElementById('app');
            const rows = Array.from(document.querySelectorAll('#profiles .profile'));
            const last = rows[rows.length - 1];
            const ar = app.getBoundingClientRect();
            const lr = last.getBoundingClientRect();
            const footer = document.querySelector('#app footer, #app .popup-footer, #return-control');
            const fr = footer ? footer.getBoundingClientRect() : null;
            return {
              rows: rows.length,
              appBottom: Math.round(ar.bottom),
              lastRowBottom: Math.round(lr.bottom),
              lastRowVisible: lr.bottom <= ar.bottom + 1,
              footerBottom: fr ? Math.round(fr.bottom) : null,
              appScrollable: app.scrollHeight > app.clientHeight + 1,
            };
            """
        )
        print("popup fit check:", fit)
        if not fit["lastRowVisible"]:
            raise RuntimeError(f"popup cuts off the last profile row: {fit}")

    def shot_options_list(self, out_dir):
        self.open_page("options/index.html")
        for _ in range(40):
            count = self.mn.content("return document.querySelectorAll('#profiles .profile-row').length;")
            if count == 5:
                break
            time.sleep(0.15)
        self.center_and_shot(
            out_dir,
            "02-options-profiles.png",
            ".page",
            target_height=700,
            max_width=1100,
            max_zoom=1.3,
            base_width=860,
            clip_selector=".profile-name, .profile-summary",
        )

    def shot_editor(self, out_dir):
        # Click "Edit" (3rd action button: up, down, edit, delete) on the first row.
        self.mn.content(
            """
            const row = document.querySelectorAll('#profiles .profile-row')[0];
            const buttons = row.querySelectorAll('.profile-actions button');
            buttons[2].click();
            return true;
            """
        )
        time.sleep(0.6)
        self.mn.content(
            """
            if (document.activeElement) document.activeElement.blur();
            document.getElementById('profiles').closest('section').id = 'profiles-section';
            return {
              open: !document.getElementById('editor').hidden,
              http: document.getElementById('f-http').value,
            };
            """
        )
        self.center_and_shot(
            out_dir,
            "03-edit-profile.png",
            "#editor",
            target_height=756,
            max_width=1120,
            max_zoom=1.1,
            base_width=980,
            card_style={
                "boxShadow": "0 20px 50px -20px rgba(15,23,42,0.16)",
            },
            hide_selectors=[".page-header", "#profiles-section"],
            clip_selector="label, legend, .hint",
        )

    def run(self, out_dir):
        try:
            self.start()
            self.install()
            self.shot_onboarding(out_dir)
            self.grant_private_access()
            self.seed_profiles()
            self.shot_popup(out_dir)
            self.shot_options_list(out_dir)
            self.shot_editor(out_dir)
        finally:
            if self.mn:
                self.mn.close()
            if self.proc:
                self.proc.terminate()
                try:
                    self.proc.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    self.proc.kill()
            self.log.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--lang", default="ru", choices=["ru", "en"], help="UI locale to capture")
    parser.add_argument("--out", default=None, help="Output directory (default: store-assets[/lang])")
    parser.add_argument("--port", type=int, default=2831, help="Marionette port")
    args = parser.parse_args()

    default_out = os.path.join(ROOT, "store-assets")
    if args.lang != "ru":
        default_out = os.path.join(default_out, args.lang)
    out_dir = os.path.abspath(args.out or default_out)

    profile_dir = tempfile.mkdtemp(prefix="ffqps-shots-", dir="/tmp/opencode")
    try:
        Runner(args.lang, args.port, profile_dir).run(out_dir)
    finally:
        shutil.rmtree(profile_dir, ignore_errors=True)


if __name__ == "__main__":
    main()
