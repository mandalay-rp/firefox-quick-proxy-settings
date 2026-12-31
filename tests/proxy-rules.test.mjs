import test from "node:test";
import assert from "node:assert/strict";

import { ERROR_CODES } from "../lib/constants.js";
import {
  applyFailureCode,
  buildPacReloadUrl,
  reconcileActiveProfile,
  shouldForcePacReload,
} from "../lib/proxy-rules.js";

const pacProfile = {
  id: "pac",
  settings: { proxyType: "autoConfig", autoConfigUrl: "https://example.com/a.pac" },
};

test("shouldForcePacReload: true only when re-applying the same active PAC URL", () => {
  const state = { activeProfileId: "pac" };
  const proxy = {
    levelOfControl: "controlled_by_this_extension",
    value: { proxyType: "autoConfig", autoConfigUrl: "https://example.com/a.pac" },
  };
  assert.equal(shouldForcePacReload(state, proxy, pacProfile), true);

  assert.equal(
    shouldForcePacReload({ activeProfileId: "other" }, proxy, pacProfile),
    false,
  );
  assert.equal(
    shouldForcePacReload(state, { ...proxy, levelOfControl: "controllable_by_this_extension" }, pacProfile),
    false,
  );
  assert.equal(
    shouldForcePacReload(state, { ...proxy, apiError: true }, pacProfile),
    false,
  );
  assert.equal(
    shouldForcePacReload(
      state,
      { ...proxy, value: { proxyType: "autoConfig", autoConfigUrl: "https://example.com/b.pac" } },
      pacProfile,
    ),
    false,
  );
  assert.equal(
    shouldForcePacReload(
      state,
      { ...proxy, value: { proxyType: "manual", autoConfigUrl: "https://example.com/a.pac" } },
      pacProfile,
    ),
    false,
  );
  assert.equal(
    shouldForcePacReload(state, proxy, {
      id: "pac",
      settings: { proxyType: "manual", http: "proxy.local:3128" },
    }),
    false,
  );
  assert.equal(
    shouldForcePacReload(state, { ...proxy, value: null }, pacProfile),
    false,
  );
});

test("buildPacReloadUrl: adds a temporary fragment without changing the server URL", () => {
  const base = "https://example.com/proxy.pac?v=2";
  const reload = buildPacReloadUrl(base, 123);
  assert.equal(reload, `${base}#qps-reload-123`);
  assert.notEqual(reload, base);
  assert.equal(reload.split("#")[0], base);

  // An existing fragment is replaced with the reload marker and never reaches the server.
  const withHash = "https://example.com/proxy.pac?v=2#section";
  assert.equal(buildPacReloadUrl(withHash, 42), "https://example.com/proxy.pac?v=2#qps-reload-42");

  // Marker characters are URL-encoded so any nonce keeps a valid fragment.
  assert.equal(
    buildPacReloadUrl("https://example.com/proxy.pac", "a b"),
    "https://example.com/proxy.pac#qps-reload-a%20b",
  );
});

test("applyFailureCode: maps levelOfControl to apply error codes", () => {
  assert.equal(applyFailureCode("controlled_by_other_extensions"), ERROR_CODES.CONFLICT);
  assert.equal(applyFailureCode("not_controllable"), ERROR_CODES.NOT_CONTROLLABLE);
  assert.equal(applyFailureCode("controllable_by_this_extension"), ERROR_CODES.SET_FAILED);
  assert.equal(applyFailureCode("controlled_by_this_extension"), ERROR_CODES.SET_FAILED);
  assert.equal(applyFailureCode("unknown"), ERROR_CODES.SET_FAILED);
});

test("reconcileActiveProfile: never drops active profile on API error", () => {
  const state = { activeProfileId: "direct" };
  assert.equal(
    reconcileActiveProfile(state, {
      levelOfControl: "unknown",
      apiError: true,
    }),
    state,
  );
  assert.equal(
    reconcileActiveProfile(state, {
      levelOfControl: "controllable_by_this_extension",
      apiError: false,
    }).activeProfileId,
    null,
  );
  assert.equal(
    reconcileActiveProfile(state, {
      levelOfControl: "controlled_by_this_extension",
      apiError: false,
    }),
    state,
  );
  const cleared = reconcileActiveProfile(state, {
    levelOfControl: "controlled_by_other_extensions",
    apiError: false,
  });
  assert.notEqual(cleared, state);
  assert.equal(cleared.activeProfileId, null);
  const noActive = { activeProfileId: null };
  assert.equal(
    reconcileActiveProfile(noActive, {
      levelOfControl: "controllable_by_this_extension",
      apiError: false,
    }),
    noActive,
  );
});
