import test from "node:test";
import assert from "node:assert/strict";

import {
  activeProfile,
  addProfile,
  computeNextActiveId,
  createDefaultState,
  cycleProfileId,
  deleteProfile,
  duplicateProfile,
  exportProfiles,
  importProfiles,
  moveProfile,
  normalizePassthrough,
  normalizeState,
  parseHostPort,
  pickContrastText,
  updateProfile,
  validateProfileInput,
} from "../lib/model.js";

const labels = {
  defaultProfileDirect: "Direct",
  defaultProfileSystem: "System",
  defaultProfileAutoDetect: "Auto",
};
const t = (key) => labels[key] || key;
const defaultState = () => createDefaultState(t);

function manualProfile(overrides = {}) {
  return {
    name: "Work HTTP",
    badge: "WRK",
    color: "#0A84FF",
    settings: {
      proxyType: "manual",
      http: "proxy.corp.local:3128",
      httpProxyAll: true,
      socks: "",
      socksVersion: 5,
      proxyDNS: true,
      passthrough: "localhost, 127.0.0.1, .corp.local, <local>",
      autoLogin: false,
      ...overrides,
    },
  };
}

test("createDefaultState: three built-in profiles, no active profile", () => {
  const state = defaultState();
  assert.equal(state.schemaVersion, 1);
  assert.equal(state.activeProfileId, null);
  assert.deepEqual(
    state.profiles.map((p) => [p.id, p.name, p.badge, p.settings.proxyType]),
    [
      ["direct", "Direct", "OFF", "none"],
      ["system", "System", "SYS", "system"],
      ["autodetect", "Auto", "WPD", "autoDetect"],
    ],
  );
});

test("parseHostPort: accepts host:port and bracketed IPv6", () => {
  assert.deepEqual(parseHostPort(""), { ok: true, value: "" });
  assert.deepEqual(parseHostPort("  proxy.local:3128 "), {
    ok: true,
    value: "proxy.local:3128",
  });
  assert.deepEqual(parseHostPort("127.0.0.1:8080"), { ok: true, value: "127.0.0.1:8080" });
  assert.deepEqual(parseHostPort("[::1]:1080"), { ok: true, value: "[::1]:1080" });
  assert.deepEqual(parseHostPort("[2001:db8::1]:65535"), {
    ok: true,
    value: "[2001:db8::1]:65535",
  });
  assert.deepEqual(parseHostPort("proxy.local:03128"), {
    ok: true,
    value: "proxy.local:3128",
  });
});

test("parseHostPort: rejects malformed values", () => {
  const invalid = [
    "proxy.local",
    "proxy.local:",
    ":8080",
    "proxy.local:0",
    "proxy.local:65536",
    "proxy.local:abc",
    "http://proxy.local:3128",
    "socks5://127.0.0.1:1080",
    "proxy local:3128",
    "[::1]",
    "[::1]:0",
    "::1:8080",
    "proxy.local:3128:1",
  ];
  for (const value of invalid) {
    assert.equal(parseHostPort(value).ok, false, `expected invalid: ${value}`);
  }
});

test("normalizePassthrough: splits by comma/newline and trims", () => {
  assert.equal(
    normalizePassthrough("localhost,127.0.0.1\n .corp.local , , <local>"),
    "localhost, 127.0.0.1, .corp.local, <local>",
  );
  assert.equal(normalizePassthrough("  "), "");
});

test("validateProfileInput: normalizes a full manual profile", () => {
  const result = validateProfileInput({
    name: "  Рабочий   HTTP ",
    badge: " WRK ",
    color: "#0A84FF",
    settings: {
      proxyType: "manual",
      http: " proxy.corp.local:3128 ",
      httpProxyAll: true,
      socks: "[::1]:1080",
      socksVersion: "5",
      proxyDNS: true,
      passthrough: "localhost,127.0.0.1\n .corp.local , , <local>",
      autoLogin: true,
    },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.profile, {
    name: "Рабочий HTTP",
    badge: "WRK",
    color: "#0a84ff",
    settings: {
      proxyType: "manual",
      http: "proxy.corp.local:3128",
      httpProxyAll: true,
      socks: "[::1]:1080",
      socksVersion: 5,
      proxyDNS: true,
      passthrough: "localhost, 127.0.0.1, .corp.local, <local>",
      autoLogin: true,
    },
  });
});

test("validateProfileInput: manual with SOCKS v4 disables proxyDNS and unused HTTP flags", () => {
  const result = validateProfileInput({
    name: "SOCKS 4",
    badge: "S4",
    color: "#30d158",
    settings: {
      proxyType: "manual",
      http: "",
      httpProxyAll: true,
      socks: "127.0.0.1:1080",
      socksVersion: 4,
      proxyDNS: true,
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.profile.settings.proxyDNS, false);
  assert.equal(result.profile.settings.httpProxyAll, false);
  assert.equal(result.profile.settings.http, "");
  assert.equal(result.profile.settings.socksVersion, 4);
});

test("validateProfileInput: manual requires HTTP or SOCKS proxy", () => {
  const result = validateProfileInput(manualProfile({ http: "  ", socks: "" }));
  assert.equal(result.ok, false);
  assert.equal(result.errors.settings, "proxy_required");
  assert.equal(result.profile, null);
});

test("validateProfileInput: reports invalid host:port per field", () => {
  const result = validateProfileInput(manualProfile({ http: "proxy.local", socks: "http://x:1" }));
  assert.equal(result.ok, false);
  assert.equal(result.errors.http, "host_port_invalid");
  assert.equal(result.errors.socks, "host_port_invalid");
});

test("validateProfileInput: autoConfig requires an http(s) URL", () => {
  const base = (autoConfigUrl) => ({
    name: "PAC",
    badge: "PAC",
    color: "#bf5af2",
    settings: { proxyType: "autoConfig", autoConfigUrl, autoLogin: true },
  });

  const ok = validateProfileInput(base("https://example.com/proxy.pac"));
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.profile.settings, {
    proxyType: "autoConfig",
    autoConfigUrl: "https://example.com/proxy.pac",
    passthrough: "",
    autoLogin: true,
  });

  assert.equal(validateProfileInput(base("http://example.com/a.pac")).ok, true);
  assert.equal(
    validateProfileInput(base("HTTPS://Example.COM:443/Proxy.pac")).profile.settings.autoConfigUrl,
    "https://example.com/Proxy.pac",
  );
  assert.equal(validateProfileInput(base("")).errors.pacUrl, "pac_url_required");
  assert.equal(validateProfileInput(base("ftp://example.com/a.pac")).errors.pacUrl, "pac_url_invalid");
  assert.equal(validateProfileInput(base("not a url")).errors.pacUrl, "pac_url_invalid");
});

test("validateProfileInput: simple modes keep passthrough/autoLogin except none", () => {
  const none = validateProfileInput({
    name: "Off",
    badge: "OFF",
    color: "#0a84ff",
    settings: {
      proxyType: "none",
      http: "ignored:1",
      passthrough: "ignored",
      autoLogin: true,
    },
  });
  assert.equal(none.ok, true);
  assert.deepEqual(none.profile.settings, { proxyType: "none" });

  for (const proxyType of ["autoDetect", "system"]) {
    const result = validateProfileInput({
      name: "Simple",
      badge: "SIM",
      color: "#0a84ff",
      settings: {
        proxyType,
        http: "ignored:1",
        passthrough: "localhost,127.0.0.1\n.corp.local",
        autoLogin: true,
      },
    });
    assert.equal(result.ok, true);
    assert.deepEqual(result.profile.settings, {
      proxyType,
      passthrough: "localhost, 127.0.0.1, .corp.local",
      autoLogin: true,
    });
  }
});

test("validateProfileInput: autoConfig keeps passthrough and autoLogin", () => {
  const result = validateProfileInput({
    name: "PAC",
    badge: "PAC",
    color: "#bf5af2",
    settings: {
      proxyType: "autoConfig",
      autoConfigUrl: "https://example.com/proxy.pac",
      passthrough: "*.corp.local, 10.0.0.0/8",
      autoLogin: true,
    },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.profile.settings, {
    proxyType: "autoConfig",
    autoConfigUrl: "https://example.com/proxy.pac",
    passthrough: "*.corp.local, 10.0.0.0/8",
    autoLogin: true,
  });
});

test("validateProfileInput: rejects control characters and inner spaces in passthrough", () => {
  for (const proxyType of ["autoDetect", "system", "manual", "autoConfig"]) {
    const base = {
      proxyType,
      http: "proxy.local:3128",
      autoConfigUrl: "https://example.com/proxy.pac",
    };
    const withSpace = validateProfileInput({
      name: "Bad",
      badge: "BAD",
      color: "#0a84ff",
      settings: { ...base, passthrough: "localhost, bad host" },
    });
    assert.equal(withSpace.ok, false, proxyType);
    assert.equal(withSpace.errors.passthrough, "passthrough_invalid", proxyType);

    const withControl = validateProfileInput({
      name: "Bad",
      badge: "BAD",
      color: "#0a84ff",
      settings: { ...base, passthrough: "localhost\u0001" },
    });
    assert.equal(withControl.ok, false, proxyType);
    assert.equal(withControl.errors.passthrough, "passthrough_invalid", proxyType);
  }
});

test("normalizeState: preserves passthrough and autoLogin for non-none modes", () => {
  const state = normalizeState(
    {
      schemaVersion: 1,
      activeProfileId: "sys",
      profiles: [
        {
          id: "sys",
          name: "System",
          badge: "SYS",
          color: "#808080",
          settings: {
            proxyType: "system",
            passthrough: "localhost\n.corp.local",
            autoLogin: true,
          },
        },
        {
          id: "pac",
          name: "PAC",
          badge: "PAC",
          color: "#bf5af2",
          settings: {
            proxyType: "autoConfig",
            autoConfigUrl: "https://example.com/proxy.pac",
            passthrough: "10.0.0.0/8",
            autoLogin: false,
          },
        },
      ],
    },
    t,
  );
  assert.deepEqual(state.profiles[0].settings, {
    proxyType: "system",
    passthrough: "localhost, .corp.local",
    autoLogin: true,
  });
  assert.deepEqual(state.profiles[1].settings, {
    proxyType: "autoConfig",
    autoConfigUrl: "https://example.com/proxy.pac",
    passthrough: "10.0.0.0/8",
    autoLogin: false,
  });
});

test("computeNextActiveId: prefers the built-in direct profile, otherwise the first", () => {
  const profiles = defaultState().profiles;
  assert.equal(computeNextActiveId(profiles), "direct");
  assert.equal(
    computeNextActiveId(profiles.filter((profile) => profile.id !== "direct")),
    "system",
  );
  assert.equal(computeNextActiveId([]), null);
});

test("validateProfileInput: name, badge, color and mode errors", () => {
  const empty = validateProfileInput({ name: " ", badge: "", color: "#abc", settings: {} });
  assert.deepEqual(empty.errors, {
    name: "name_required",
    badge: "badge_required",
    color: "color_invalid",
    settings: "mode_invalid",
  });

  const long = validateProfileInput({
    name: "x".repeat(61),
    badge: "TOOLONG",
    color: "#0a84ff",
    settings: { proxyType: "none" },
  });
  assert.equal(long.errors.name, "name_too_long");
  assert.equal(long.errors.badge, "badge_invalid");

  const spacedBadge = validateProfileInput({
    name: "Ok",
    badge: "A B",
    color: "#0a84ff",
    settings: { proxyType: "none" },
  });
  assert.equal(spacedBadge.errors.badge, "badge_invalid");

  const unicodeBadge = validateProfileInput({
    name: "Ok",
    badge: "Дом1",
    color: "#0a84ff",
    settings: { proxyType: "none" },
  });
  assert.equal(unicodeBadge.ok, true);
});

test("normalizeState: resets invalid data and keeps valid profiles", () => {
  const fresh = defaultState();
  assert.deepEqual(normalizeState(null, t), fresh);
  assert.deepEqual(normalizeState({ schemaVersion: 2, profiles: [] }, t), fresh);
  assert.deepEqual(normalizeState({ schemaVersion: 1, profiles: [] }, t), fresh);

  const valid = manualProfile();
  const normalized = normalizeState(
    {
      schemaVersion: 1,
      activeProfileId: "direct",
      profiles: [
        { id: "direct", ...{ name: "No proxy", badge: "OFF", color: "#808080", settings: { proxyType: "none" } } },
        { id: "broken", ...valid, settings: { ...valid.settings, http: "bad" } },
        { id: "work", ...valid },
      ],
    },
    t,
  );
  assert.deepEqual(
    normalized.profiles.map((p) => p.id),
    ["direct", "work"],
  );
  assert.equal(normalized.activeProfileId, "direct");

  const missingActive = normalizeState(
    {
      schemaVersion: 1,
      activeProfileId: "gone",
      profiles: [{ id: "work", ...valid }],
    },
    t,
  );
  assert.equal(missingActive.activeProfileId, null);

  const duplicates = normalizeState(
    {
      schemaVersion: 1,
      activeProfileId: "work",
      profiles: [
        { id: "work", ...valid },
        { id: "work", ...valid, name: "Second" },
      ],
    },
    t,
  );
  assert.equal(duplicates.profiles.length, 2);
  assert.notEqual(duplicates.profiles[0].id, duplicates.profiles[1].id);
  assert.equal(duplicates.activeProfileId, duplicates.profiles[0].id);
});

test("profile CRUD, ordering and cycling", () => {
  let state = defaultState();

  const added = addProfile(state, manualProfile());
  assert.equal(added.ok, true);
  state = added.state;
  assert.equal(state.profiles.length, 4);
  const workId = added.profile.id;
  assert.equal(activeProfile(state), null);

  const badAdd = addProfile(state, { name: "", badge: "", color: "red", settings: {} });
  assert.equal(badAdd.ok, false);
  assert.ok(badAdd.errors.name);

  const updated = updateProfile(state, { ...manualProfile(), id: workId, name: "Work 2" });
  assert.equal(updated.ok, true);
  assert.equal(updated.state.profiles[3].name, "Work 2");
  assert.equal(updated.state.profiles[3].id, workId);

  assert.equal(updateProfile(state, { ...manualProfile(), id: "missing" }).ok, false);

  // Deleting a non-active profile keeps activeProfileId.
  state = { ...updated.state, activeProfileId: "system" };
  const deletedNonActive = deleteProfile(state, workId);
  assert.equal(deletedNonActive.ok, true);
  assert.equal(deletedNonActive.wasActive, false);
  assert.equal(deletedNonActive.state.activeProfileId, "system");
  assert.equal(deletedNonActive.state.profiles.length, 3);

  // Deleting the active profile falls back to the direct profile.
  state = defaultState();
  state.activeProfileId = "system";
  const deletedActive = deleteProfile(state, "system");
  assert.equal(deletedActive.wasActive, true);
  assert.equal(deletedActive.nextActiveId, "direct");
  assert.equal(deletedActive.state.activeProfileId, null);

  // Without a direct profile the first remaining profile is the fallback.
  const noDirect = {
    ...defaultState(),
    profiles: defaultState().profiles.filter((profile) => profile.id !== "direct"),
    activeProfileId: "system",
  };
  const deletedWithoutDirect = deleteProfile(noDirect, "system");
  assert.equal(deletedWithoutDirect.wasActive, true);
  assert.equal(deletedWithoutDirect.nextActiveId, "autodetect");

  const onlyDirect = { ...defaultState(), profiles: [defaultState().profiles[0]] };
  assert.deepEqual(deleteProfile(onlyDirect, "direct"), { ok: false, error: "last_profile" });
  assert.deepEqual(deleteProfile(defaultState(), "nope"), {
    ok: false,
    error: "profile_not_found",
  });

  // Reordering.
  state = defaultState();
  const movedDown = moveProfile(state, "direct", "down");
  assert.deepEqual(
    movedDown.profiles.map((p) => p.id),
    ["system", "direct", "autodetect"],
  );
  const movedUp = moveProfile(movedDown, "autodetect", "up");
  assert.deepEqual(
    movedUp.profiles.map((p) => p.id),
    ["system", "autodetect", "direct"],
  );
  assert.equal(moveProfile(state, "direct", "up"), state);
  assert.equal(moveProfile(state, "autodetect", "down"), state);
  assert.equal(moveProfile(state, "missing", "down"), state);

  // Cycling.
  state = defaultState();
  assert.equal(cycleProfileId(state), "direct");
  assert.equal(cycleProfileId({ ...state, activeProfileId: "direct" }), "system");
  assert.equal(cycleProfileId({ ...state, activeProfileId: "autodetect" }), "direct");
  assert.equal(cycleProfileId({ ...state, activeProfileId: "missing" }), "direct");
});

test("pickContrastText: dark backgrounds get white text, light ones get black", () => {
  assert.equal(pickContrastText("#0a84ff"), "#ffffff");
  assert.equal(pickContrastText("#808080"), "#ffffff");
  assert.equal(pickContrastText("#ffd60a"), "#000000");
  assert.equal(pickContrastText("#ffffff"), "#000000");
  assert.equal(pickContrastText("bad"), "#ffffff");
});


test("duplicateProfile: copies settings with a unique localized name", () => {
  let state = defaultState();
  const added = addProfile(state, manualProfile());
  state = added.state;
  const copyName = (name) => `${name} (copy)`;

  const first = duplicateProfile(state, added.profile.id, copyName);
  assert.equal(first.ok, true);
  assert.notEqual(first.profile.id, added.profile.id);
  assert.equal(first.profile.name, "Work HTTP (copy)");
  assert.deepEqual(first.profile.settings, added.profile.settings);
  assert.equal(first.state.activeProfileId, state.activeProfileId);

  const second = duplicateProfile(first.state, added.profile.id, copyName);
  assert.equal(second.ok, true);
  assert.equal(second.profile.name, "Work HTTP (copy) 2");

  const longName = addProfile(second.state, manualProfile({ name: "x".repeat(60) }));
  const longCopy = duplicateProfile(longName.state, longName.profile.id, copyName);
  assert.equal(longCopy.ok, true);
  assert.ok([...longCopy.profile.name].length <= 60);
  assert.ok(longCopy.profile.name.length > 0);

  assert.deepEqual(duplicateProfile(state, "missing"), {
    ok: false,
    error: "profile_not_found",
  });
});

test("exportProfiles / importProfiles: round-trip, validation and invalid payloads", () => {
  let state = defaultState();
  const added = addProfile(state, manualProfile());
  state = { ...added.state, activeProfileId: added.profile.id };

  const exported = exportProfiles(state);
  const parsed = JSON.parse(exported);
  assert.equal(parsed.schemaVersion, 1);
  assert.equal(parsed.profiles.length, state.profiles.length);
  assert.equal("activeProfileId" in parsed, false);

  const imported = importProfiles(defaultState(), exported);
  assert.equal(imported.ok, true);
  assert.equal(imported.imported, state.profiles.length);
  assert.equal(imported.skipped, 0);
  assert.equal(imported.state.profiles.length, state.profiles.length + 3);
  const importedWork = imported.state.profiles.find((p) => p.name === "Work HTTP");
  assert.ok(importedWork);
  assert.notEqual(importedWork.id, added.profile.id, "imports always get fresh ids");
  assert.equal(imported.state.activeProfileId, null);

  const mixed = importProfiles(defaultState(), {
    profiles: [manualProfile(), { name: "" }, null],
  });
  assert.equal(mixed.ok, true);
  assert.equal(mixed.imported, 1);
  assert.equal(mixed.skipped, 2);

  assert.deepEqual(importProfiles(defaultState(), "not json"), {
    ok: false,
    error: "invalid_import",
    imported: 0,
    skipped: 0,
  });
  assert.equal(importProfiles(defaultState(), { nope: true }).error, "invalid_import");
  assert.equal(importProfiles(defaultState(), []).ok, false);
  assert.equal(
    importProfiles(defaultState(), Array.from({ length: 101 }, () => manualProfile())).error,
    "too_many_profiles",
  );
});
