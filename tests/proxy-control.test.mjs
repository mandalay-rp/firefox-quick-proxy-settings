import test from "node:test";
import assert from "node:assert/strict";

import {
  ERROR_CODES,
  ERROR_KEY,
  NOTICE_KEY,
  NOTIFY_ACCESS_ID,
  NOTIFY_ERROR_ID,
  STORAGE_KEY,
} from "../lib/constants.js";

const storage = new Map();
const calls = {
  allowed: 0,
  proxyGet: 0,
  proxyClear: 0,
  setCalls: [],
  notifications: [],
  clearedNotifications: [],
  messages: [],
  openedTabs: [],
};

let allowed = true;
let proxyLevel = "controllable_by_this_extension";
let proxyValue = { proxyType: "system" };
let proxyGetError = null;
let proxyClearError = null;
let failNextSetTimes = 0;
let nextSetError = null;

const clone = (value) => (value === undefined ? undefined : structuredClone(value));

console.warn = () => {};

function storageGet(keys) {
  if (typeof keys === "string") {
    return Promise.resolve(storage.has(keys) ? { [keys]: clone(storage.get(keys)) } : {});
  }
  if (Array.isArray(keys)) {
    const out = {};
    for (const key of keys) if (storage.has(key)) out[key] = clone(storage.get(key));
    return Promise.resolve(out);
  }
  if (keys && typeof keys === "object") {
    const out = {};
    for (const [key, fallback] of Object.entries(keys)) {
      out[key] = storage.has(key) ? clone(storage.get(key)) : fallback;
    }
    return Promise.resolve(out);
  }
  return Promise.resolve(Object.fromEntries([...storage].map(([k, v]) => [k, clone(v)])));
}

globalThis.browser = {
  i18n: {
    getMessage(key, substitutions) {
      if (!substitutions || substitutions.length === 0) return key;
      return `${key}(${substitutions.join(",")})`;
    },
  },
  extension: {
    isAllowedIncognitoAccess() {
      calls.allowed += 1;
      return Promise.resolve(allowed);
    },
  },
  storage: {
    local: {
      get: storageGet,
      set(values) {
        for (const [key, value] of Object.entries(values)) storage.set(key, clone(value));
        return Promise.resolve();
      },
      remove(keys) {
        for (const key of Array.isArray(keys) ? keys : [keys]) storage.delete(key);
        return Promise.resolve();
      },
    },
  },
  proxy: {
    settings: {
      get() {
        calls.proxyGet += 1;
        if (proxyGetError) return Promise.reject(proxyGetError);
        return Promise.resolve({ levelOfControl: proxyLevel, value: clone(proxyValue) });
      },
      set({ value }) {
        calls.setCalls.push(clone(value));
        if (failNextSetTimes > 0) {
          failNextSetTimes -= 1;
          return Promise.reject(nextSetError || new Error("set failed"));
        }
        proxyValue = clone(value);
        proxyLevel = "controlled_by_this_extension";
        return Promise.resolve();
      },
      clear() {
        calls.proxyClear += 1;
        if (proxyClearError) return Promise.reject(proxyClearError);
        proxyLevel = "controllable_by_this_extension";
        proxyValue = { proxyType: "system" };
        return Promise.resolve();
      },
    },
  },
  notifications: {
    create(id, options) {
      calls.notifications.push({ id, ...options });
      return Promise.resolve(id);
    },
    clear(id) {
      calls.clearedNotifications.push(id);
      return Promise.resolve(true);
    },
  },
  runtime: {
    getURL(path) {
      return `moz-extension://test/${path}`;
    },
    sendMessage(message) {
      calls.messages.push(clone(message));
      return Promise.resolve();
    },
  },
  action: {
    setBadgeText: () => Promise.resolve(),
    setBadgeBackgroundColor: () => Promise.resolve(),
    setBadgeTextColor: () => Promise.resolve(),
    setTitle: () => Promise.resolve(),
  },
  tabs: {
    create({ url }) {
      calls.openedTabs.push(url);
      return Promise.resolve({ id: 1 });
    },
  },
};

const control = await import("../lib/proxy-control.js");

function reset() {
  storage.clear();
  calls.allowed = 0;
  calls.proxyGet = 0;
  calls.proxyClear = 0;
  calls.setCalls = [];
  calls.notifications = [];
  calls.clearedNotifications = [];
  calls.messages = [];
  calls.openedTabs = [];
  allowed = true;
  proxyLevel = "controllable_by_this_extension";
  proxyValue = { proxyType: "system" };
  proxyGetError = null;
  proxyClearError = null;
  failNextSetTimes = 0;
  nextSetError = null;
}

function profile(id, overrides = {}) {
  const { settings = {}, ...rest } = overrides;
  return {
    id,
    name: id,
    badge: "TST",
    color: "#0a84ff",
    settings: {
      proxyType: "manual",
      http: "proxy.local:3128",
      httpProxyAll: true,
      socks: "",
      socksVersion: 5,
      proxyDNS: false,
      passthrough: "",
      autoLogin: false,
      ...settings,
    },
    ...rest,
  };
}

function systemProfile(id = "sys") {
  return {
    id,
    name: "System",
    badge: "SYS",
    color: "#808080",
    settings: { proxyType: "system", passthrough: "", autoLogin: false },
  };
}

function pacProfile(id = "pac") {
  return {
    id,
    name: "PAC",
    badge: "PAC",
    color: "#bf5af2",
    settings: {
      proxyType: "autoConfig",
      autoConfigUrl: "https://example.com/proxy.pac",
      passthrough: "",
      autoLogin: false,
    },
  };
}

function setState(state) {
  storage.set(STORAGE_KEY, clone(state));
}

function send(type, extra = {}) {
  return control.onMessage({ type, ...extra });
}

test("getState: pure status read; stale access error is cleared only explicitly", async () => {
  reset();
  allowed = false;
  setState({
    schemaVersion: 1,
    activeProfileId: null,
    profiles: [systemProfile()],
  });
  storage.set(ERROR_KEY, { code: ERROR_CODES.NO_PRIVATE_ACCESS, time: 1 });

  let response = await send("getState");
  assert.equal(response.state.profiles.length, 1);
  assert.equal(response.status.error.code, ERROR_CODES.NO_PRIVATE_ACCESS);
  assert.equal(calls.allowed, 1);
  assert.equal(calls.proxyGet, 1);
  assert.ok(storage.has(ERROR_KEY), "getState without access must not clear the error");

  allowed = true;
  response = await send("getState");
  assert.equal(response.status.error, null);
  assert.equal(calls.allowed, 2);
  assert.equal(storage.has(ERROR_KEY), false);
  assert.ok(calls.clearedNotifications.includes(NOTIFY_ACCESS_ID));
});

test("apply: sets proxy settings, saves active profile and clears stale errors", async () => {
  reset();
  const work = profile("work");
  setState({ schemaVersion: 1, activeProfileId: null, profiles: [work] });
  storage.set(ERROR_KEY, { code: ERROR_CODES.NO_PRIVATE_ACCESS, time: 1 });

  const response = await send("apply", { profileId: "work" });
  assert.equal(response.ok, true);
  assert.equal(response.state.activeProfileId, "work");
  assert.equal(response.status.controlledByUs, true);
  assert.deepEqual(storage.get(STORAGE_KEY).activeProfileId, "work");
  assert.deepEqual(calls.setCalls, [work.settings]);
  assert.equal(calls.allowed, 1, "loadReconciled result is reused by publish/getStatus");
  assert.equal(calls.proxyGet, 2, "one read before set, one read after set");
  assert.equal(storage.has(ERROR_KEY), false);
  assert.ok(calls.clearedNotifications.includes(NOTIFY_ACCESS_ID));
});

test("apply without private access: sets error and throttles repeated notifications", async () => {
  reset();
  allowed = false;
  setState({
    schemaVersion: 1,
    activeProfileId: null,
    profiles: [systemProfile()],
  });
  const realNow = Date.now;
  let now = 100000;
  Date.now = () => now;
  try {
    const first = await send("apply", { profileId: "sys" });
    assert.equal(first.ok, false);
    assert.equal(first.error, ERROR_CODES.NO_PRIVATE_ACCESS);
    assert.equal(calls.setCalls.length, 0);
    assert.equal(calls.notifications.length, 1);
    assert.equal(calls.notifications[0].id, NOTIFY_ACCESS_ID);
    assert.equal(storage.get(ERROR_KEY).code, ERROR_CODES.NO_PRIVATE_ACCESS);

    now += 5000;
    const second = await send("apply", { profileId: "sys" });
    assert.equal(second.error, ERROR_CODES.NO_PRIVATE_ACCESS);
    assert.equal(calls.notifications.length, 1, "identical notice is throttled");

    now += 60000;
    await send("apply", { profileId: "sys" });
    assert.equal(calls.notifications.length, 2, "notice is shown again after throttle window");
  } finally {
    Date.now = realNow;
  }
});

test("proxy.settings.get error keeps active profile and reports api-unavailable", async () => {
  reset();
  setState({
    schemaVersion: 1,
    activeProfileId: "direct",
    profiles: [
      { id: "direct", name: "Direct", badge: "OFF", color: "#808080", settings: { proxyType: "none" } },
    ],
  });
  proxyGetError = new Error("read failed");

  const stateResponse = await send("getState");
  assert.equal(stateResponse.status.apiError, true);
  assert.equal(stateResponse.status.error.code, ERROR_CODES.API_UNAVAILABLE);
  assert.equal(stateResponse.state.activeProfileId, "direct");
  assert.equal(storage.get(STORAGE_KEY).activeProfileId, "direct");

  const applyResponse = await send("apply", { profileId: "direct" });
  assert.equal(applyResponse.ok, false);
  assert.equal(applyResponse.error, ERROR_CODES.API_UNAVAILABLE);
  assert.equal(applyResponse.state.activeProfileId, "direct");
  assert.equal(storage.get(STORAGE_KEY).activeProfileId, "direct");
  assert.equal(storage.get(ERROR_KEY).code, ERROR_CODES.API_UNAVAILABLE);
  assert.equal(calls.setCalls.length, 0);
});

test("set failure: releases control when no profile was active", async () => {
  reset();
  const work = profile("work");
  setState({ schemaVersion: 1, activeProfileId: null, profiles: [work] });
  failNextSetTimes = 1;
  nextSetError = new Error("boom");

  const response = await send("apply", { profileId: "work" });
  assert.equal(response.ok, false);
  assert.equal(response.error, ERROR_CODES.SET_FAILED);
  assert.equal(calls.setCalls.length, 1);
  assert.equal(calls.proxyClear, 1, "partial control must be released");
  assert.equal(response.state.activeProfileId, null);
  assert.equal(storage.get(STORAGE_KEY).activeProfileId, null);
  assert.equal(storage.get(ERROR_KEY).detail, "boom");
  assert.ok(calls.notifications.some((n) => n.id === NOTIFY_ERROR_ID));
});

test("set failure while switching restores the previously active profile", async () => {
  reset();
  const sys = systemProfile("sys");
  const work = profile("work");
  setState({ schemaVersion: 1, activeProfileId: "sys", profiles: [sys, work] });
  proxyLevel = "controlled_by_this_extension";
  proxyValue = clone(sys.settings);
  failNextSetTimes = 1;
  nextSetError = new Error("switch failed");

  const response = await send("apply", { profileId: "work" });
  assert.equal(response.ok, false);
  assert.equal(response.error, ERROR_CODES.SET_FAILED);
  assert.equal(response.state.activeProfileId, "sys");
  assert.equal(storage.get(STORAGE_KEY).activeProfileId, "sys");
  assert.equal(calls.setCalls.length, 2);
  assert.deepEqual(calls.setCalls[0], work.settings);
  assert.deepEqual(calls.setCalls[1], sys.settings, "previous profile is re-applied");
  assert.deepEqual(proxyValue, sys.settings);
  assert.equal(calls.proxyClear, 0);
});

test("set failure while editing the active profile restores its previous settings", async () => {
  reset();
  const oldSys = systemProfile("sys");
  oldSys.settings.passthrough = "old.local";
  setState({ schemaVersion: 1, activeProfileId: "sys", profiles: [oldSys] });
  proxyLevel = "controlled_by_this_extension";
  proxyValue = clone(oldSys.settings);
  failNextSetTimes = 1;
  nextSetError = new Error("edit failed");

  const response = await send("saveProfile", {
    profile: {
      id: "sys",
      name: "System edited",
      badge: "SYS",
      color: "#808080",
      settings: { proxyType: "system", passthrough: "new.local", autoLogin: true },
    },
  });
  assert.equal(response.ok, true);
  assert.equal(response.apply.ok, false);
  assert.equal(response.apply.error, ERROR_CODES.SET_FAILED);
  assert.equal(response.state.activeProfileId, "sys");
  assert.equal(calls.setCalls.length, 2);
  assert.equal(calls.setCalls[0].passthrough, "new.local");
  assert.equal(calls.setCalls[1].passthrough, "old.local");
  assert.deepEqual(proxyValue, oldSys.settings);
});

test("PAC apply matching current URL forces a reload and restores the original URL", async () => {
  reset();
  const pac = pacProfile("pac");
  setState({ schemaVersion: 1, activeProfileId: null, profiles: [pac] });
  proxyValue = { proxyType: "autoConfig", autoConfigUrl: pac.settings.autoConfigUrl };

  const response = await send("apply", { profileId: "pac" });
  assert.equal(response.ok, true);
  assert.equal(response.state.activeProfileId, "pac");
  assert.equal(calls.setCalls.length, 2);
  const firstUrl = calls.setCalls[0].autoConfigUrl;
  assert.notEqual(firstUrl, pac.settings.autoConfigUrl);
  assert.ok(firstUrl.startsWith(`${pac.settings.autoConfigUrl}#qps-reload-`));
  assert.equal(firstUrl.split("#")[0], pac.settings.autoConfigUrl);
  assert.deepEqual(calls.setCalls[1], pac.settings);
  assert.deepEqual(proxyValue, pac.settings);

  // When the current URL differs, a single normal set is enough.
  reset();
  setState({ schemaVersion: 1, activeProfileId: null, profiles: [pac] });
  proxyValue = { proxyType: "autoConfig", autoConfigUrl: "https://other.example/x.pac" };
  const normal = await send("apply", { profileId: "pac" });
  assert.equal(normal.ok, true);
  assert.equal(calls.setCalls.length, 1);
  assert.deepEqual(calls.setCalls[0], pac.settings);
});

test("save active profile, delete active profile, duplicate and import", async () => {
  reset();
  const sys = systemProfile("sys");
  setState({ schemaVersion: 1, activeProfileId: "sys", profiles: [sys] });
  proxyLevel = "controlled_by_this_extension";
  proxyValue = clone(sys.settings);

  const saved = await send("saveProfile", {
    profile: {
      id: "sys",
      name: "System 2",
      badge: "SYS",
      color: "#808080",
      settings: { proxyType: "system", passthrough: "localhost", autoLogin: true },
    },
  });
  assert.equal(saved.ok, true);
  assert.equal(saved.apply.ok, true);
  assert.equal(saved.state.activeProfileId, "sys");
  assert.equal(saved.state.profiles[0].name, "System 2");
  assert.deepEqual(calls.setCalls.at(-1), {
    proxyType: "system",
    passthrough: "localhost",
    autoLogin: true,
  });

  // Add the built-in direct profile so deleting the active system profile
  // falls back to it and applies it.
  const withDirect = {
    schemaVersion: 1,
    activeProfileId: "sys",
    profiles: [
      { id: "direct", name: "Direct", badge: "OFF", color: "#808080", settings: { proxyType: "none" } },
      saved.state.profiles[0],
    ],
  };
  setState(withDirect);
  const deleted = await send("deleteProfile", { id: "sys" });
  assert.equal(deleted.ok, true);
  assert.equal(deleted.apply.ok, true);
  assert.equal(deleted.state.activeProfileId, "direct");
  assert.deepEqual(calls.setCalls.at(-1), { proxyType: "none" });

  const duplicated = await send("duplicateProfile", { id: "direct" });
  assert.equal(duplicated.ok, true);
  assert.equal(duplicated.state.profiles.length, 2);
  assert.notEqual(duplicated.profile.id, "direct");
  assert.equal(duplicated.profile.name, "optionsCopyName(Direct)");
  assert.equal(duplicated.state.activeProfileId, "direct");

  const payload = JSON.stringify({
    schemaVersion: 1,
    profiles: [profile("imported", { name: "Imported" }), { name: "" }],
  });
  const imported = await send("importProfiles", { payload });
  assert.equal(imported.ok, true);
  assert.equal(imported.imported, 1);
  assert.equal(imported.skipped, 1);
  assert.equal(imported.state.profiles.length, 3);
  assert.ok(imported.state.profiles.some((p) => p.name === "Imported"));

  const bad = await send("importProfiles", { payload: "not json" });
  assert.equal(bad.ok, false);
  assert.equal(bad.error, "invalid_import");
});

test("startup: reapplies on controllable, drops active on conflict, releases orphan control", async () => {
  reset();
  const sys = systemProfile("sys");
  setState({ schemaVersion: 1, activeProfileId: "sys", profiles: [sys] });
  proxyLevel = "controllable_by_this_extension";
  await control.onStartup();
  assert.equal(calls.setCalls.length, 1);
  assert.deepEqual(calls.setCalls[0], sys.settings);
  assert.equal(storage.get(STORAGE_KEY).activeProfileId, "sys");

  reset();
  setState({ schemaVersion: 1, activeProfileId: "sys", profiles: [sys] });
  proxyLevel = "controlled_by_other_extensions";
  await control.onStartup();
  assert.equal(calls.setCalls.length, 0);
  assert.equal(storage.get(STORAGE_KEY).activeProfileId, null);

  reset();
  setState({ schemaVersion: 1, activeProfileId: null, profiles: [sys] });
  proxyLevel = "controlled_by_this_extension";
  await control.onStartup();
  assert.equal(calls.proxyClear, 1);
  assert.equal(storage.get(STORAGE_KEY).activeProfileId, null);

  reset();
  setState({ schemaVersion: 1, activeProfileId: "sys", profiles: [sys] });
  proxyGetError = new Error("api down");
  await control.onStartup();
  assert.equal(storage.get(STORAGE_KEY).activeProfileId, "sys");
  assert.equal(calls.setCalls.length, 0);
  assert.equal(calls.proxyClear, 0);
});

test("clear releases control and reports failures; PAC proxy errors are reported", async () => {
  reset();
  setState({ schemaVersion: 1, activeProfileId: "sys", profiles: [systemProfile()] });
  proxyLevel = "controlled_by_this_extension";
  proxyValue = { proxyType: "system" };

  const cleared = await send("clear");
  assert.equal(cleared.ok, true);
  assert.equal(calls.proxyClear, 1);
  assert.equal(cleared.state.activeProfileId, null);
  assert.equal(storage.get(STORAGE_KEY).activeProfileId, null);

  reset();
  setState({ schemaVersion: 1, activeProfileId: "sys", profiles: [systemProfile()] });
  proxyLevel = "controlled_by_this_extension";
  proxyClearError = new Error("clear refused");
  const failed = await send("clear");
  assert.equal(failed.ok, false);
  assert.equal(storage.get(ERROR_KEY).code, ERROR_CODES.SET_FAILED);
  assert.equal(storage.get(ERROR_KEY).detail, "clear refused");
  assert.ok(calls.notifications.some((n) => n.id === NOTIFY_ERROR_ID));

  reset();
  setState({ schemaVersion: 1, activeProfileId: null, profiles: [systemProfile()] });
  await control.onProxyError(new Error("bad pac"));
  assert.equal(storage.get(ERROR_KEY).code, ERROR_CODES.PAC_ERROR);
  assert.equal(storage.get(ERROR_KEY).detail, "bad pac");
  assert.ok(calls.notifications.some((n) => n.id === NOTIFY_ERROR_ID));
  assert.ok(storage.has(NOTICE_KEY));
});


test("loadState: keeps a backup before a reset discards stored profiles", async () => {
  reset();
  const raw = {
    schemaVersion: 99,
    activeProfileId: null,
    profiles: [systemProfile("future-profile")],
  };
  storage.set(STORAGE_KEY, clone(raw));
  const response = await send("getState");
  assert.equal(response.state.profiles.length, 3);
  assert.deepEqual(storage.get("stateBackup"), raw);
  assert.deepEqual(storage.get(STORAGE_KEY), response.state);
});
