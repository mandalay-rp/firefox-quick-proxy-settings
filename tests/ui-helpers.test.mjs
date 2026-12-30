import test from "node:test";
import assert from "node:assert/strict";

globalThis.browser = {
  i18n: {
    getMessage(key, substitutions) {
      if (!substitutions || substitutions.length === 0) return key;
      return `${key}(${substitutions.join(",")})`;
    },
  },
};

const { summarizeProfile } = await import("../lib/summary.js");
const { describeStatus } = await import("../lib/status-ui.js");
const { isErrorNoticeThrottled } = await import("../lib/notifications.js");

test("summarizeProfile: all modes and passthrough combinations", () => {
  const cases = [
    [
      { settings: { proxyType: "none", passthrough: "ignored" } },
      "summaryNone",
    ],
    [
      { settings: { proxyType: "autoDetect" } },
      "summaryAutoDetect",
    ],
    [
      { settings: { proxyType: "system", passthrough: "localhost, .corp.local" } },
      "summarySystem · summaryPassthrough(localhost, .corp.local)",
    ],
    [
      {
        settings: {
          proxyType: "manual",
          http: "proxy.local:3128",
          httpProxyAll: true,
          socks: "socks.local:1080",
          socksVersion: 5,
          passthrough: "<local>",
        },
      },
      "summaryHttpAll(proxy.local:3128) · summarySocks(5,socks.local:1080) · summaryPassthrough(<local>)",
    ],
    [
      { settings: { proxyType: "manual", http: "proxy.local:3128" } },
      "summaryHttp(proxy.local:3128)",
    ],
    [
      { settings: { proxyType: "manual", socks: "127.0.0.1:1080", socksVersion: 4 } },
      "summarySocks(4,127.0.0.1:1080)",
    ],
    [
      { settings: { proxyType: "manual" } },
      "modeManual",
    ],
    [
      {
        settings: {
          proxyType: "autoConfig",
          autoConfigUrl: "https://example.com/proxy.pac",
          passthrough: "10.0.0.0/8",
        },
      },
      "summaryPac(https://example.com/proxy.pac) · summaryPassthrough(10.0.0.0/8)",
    ],
    [
      { settings: { proxyType: "unknown" } },
      "",
    ],
  ];
  for (const [profile, expected] of cases) {
    assert.equal(summarizeProfile(profile), expected);
  }
});

test("describeStatus: banner types, filtering and priority order", () => {
  assert.deepEqual(describeStatus(null, null), []);
  assert.deepEqual(describeStatus({}, { allowedIncognito: true }), []);

  const banners = describeStatus(
    {},
    {
      conflict: true,
      notControllable: true,
      allowedIncognito: false,
      error: { code: "pac-error", detail: "boom" },
    },
  );
  assert.deepEqual(banners, [
    { kind: "warning", text: "popupConflict" },
    { kind: "warning", text: "popupNoAccess", action: "onboarding" },
    { kind: "error", text: "error_pac", detail: "boom" },
  ]);

  const locked = describeStatus(
    {},
    {
      conflict: false,
      notControllable: true,
      allowedIncognito: true,
      error: { code: "api-unavailable", detail: "gone" },
    },
  );
  assert.deepEqual(locked, [
    { kind: "warning", text: "popupNotControllable" },
    { kind: "error", text: "error_api", detail: "gone" },
  ]);

  assert.deepEqual(
    describeStatus(
      {},
      {
        allowedIncognito: true,
        error: { code: "no-private-access" },
      },
    ),
    [],
  );
  assert.deepEqual(
    describeStatus(
      {},
      {
        allowedIncognito: true,
        error: { code: "some-new-code" },
      },
    ),
    [{ kind: "error", text: "error_unknown", detail: "" }],
  );
});

test("isErrorNoticeThrottled: throttles identical detail for 60 seconds", () => {
  assert.equal(isErrorNoticeThrottled({ key: "x", at: 1000 }, "x", 1000), true);
  assert.equal(isErrorNoticeThrottled({ key: "x", at: 1000 }, "x", 60999), true);
  assert.equal(isErrorNoticeThrottled({ key: "x", at: 1000 }, "x", 61000), false);
  assert.equal(isErrorNoticeThrottled({ key: "x", at: 1000 }, "y", 1000), false);
  assert.equal(isErrorNoticeThrottled({ key: "", at: 0 }, "x", 1000), false);
});
