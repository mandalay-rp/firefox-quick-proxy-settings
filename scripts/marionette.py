#!/usr/bin/env python3
"""Minimal Firefox Marionette client shared by helper scripts.

Uses a raw TCP socket and the Python standard library only (no selenium).
"""
import base64
import json
import socket
import time


def find_free_port():
    """Ask the OS for an unused localhost TCP port."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class Marionette:
    def __init__(self, port, timeout=40.0):
        self.sock = self._connect(port, timeout)
        self.msg_id = 0
        self._recv()

    @staticmethod
    def _connect(port, timeout):
        deadline = time.monotonic() + timeout
        last_error = None
        while time.monotonic() < deadline:
            try:
                sock = socket.create_connection(("127.0.0.1", port), timeout=2.0)
                sock.settimeout(60.0)
                return sock
            except OSError as error:
                last_error = error
                time.sleep(0.2)
        raise RuntimeError(f"cannot connect to Marionette on port {port}: {last_error}")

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
                raise RuntimeError("Marionette connection closed mid-payload")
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
        try:
            self.sock.close()
        except Exception:
            pass
