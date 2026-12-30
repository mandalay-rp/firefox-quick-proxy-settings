import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { ERROR_CODES, ERROR_MESSAGE_KEYS } from "../lib/constants.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const readJson = (rel) => JSON.parse(read(rel));

const ru = readJson("_locales/ru/messages.json");
const en = readJson("_locales/en/messages.json");
const manifest = readJson("manifest.json");

test("locales have identical keys and non-empty messages", () => {
  const ruKeys = Object.keys(ru).sort();
  const enKeys = Object.keys(en).sort();
  assert.deepEqual(ruKeys, enKeys);
  assert.ok(ruKeys.length > 50, "expected a full set of UI strings");

  for (const [locale, messages] of [
    ["ru", ru],
    ["en", en],
  ]) {
    for (const [key, entry] of Object.entries(messages)) {
      assert.equal(typeof entry.message, "string", `${locale}.${key} message`);
      assert.ok(entry.message.trim().length > 0, `${locale}.${key} is empty`);
      for (const [name, placeholder] of Object.entries(entry.placeholders || {})) {
        assert.equal(typeof placeholder.content, "string", `${locale}.${key}.${name}.content`);
        assert.ok(
          entry.message.toLowerCase().includes(`$${name.toLowerCase()}$`),
          `${locale}.${key} does not reference placeholder ${name}`,
        );
      }
    }
  }
});

test("every __MSG_*__ reference in manifest exists in both locales", () => {
  const keys = new Set();
  for (const match of JSON.stringify(manifest).matchAll(/__MSG_([A-Za-z0-9_]+)__/g)) {
    keys.add(match[1]);
  }
  assert.ok(keys.size >= 4);
  for (const key of keys) {
    assert.ok(ru[key], `missing ru:${key}`);
    assert.ok(en[key], `missing en:${key}`);
  }
});

test("static i18n keys used by code and HTML exist in both locales", () => {
  const files = [
    "background.js",
    "popup/popup.js",
    "popup/index.html",
    "options/options.js",
    "options/index.html",
    "onboarding/onboarding.js",
    "onboarding/index.html",
    "lib/i18n.js",
    "lib/model.js",
    "lib/notifications.js",
    "lib/proxy-control.js",
    "lib/proxy-rules.js",
    "lib/status-ui.js",
    "lib/summary.js",
    "lib/ui-rpc.js",
  ];

  const found = new Set();
  for (const rel of files) {
    const text = read(rel);
    for (const match of text.matchAll(/\b(?:t|getMessage)\(\s*["']([A-Za-z0-9_]+)["']/g)) {
      found.add(match[1]);
    }
    for (const match of text.matchAll(
      /data-i18n(?:-[a-z-]+)?\s*=\s*["']([A-Za-z0-9_]+)["']/g,
    )) {
      found.add(match[1]);
    }
  }

  // Keys assembled dynamically in code.
  const dynamicKeys = [
    "err_name_required",
    "err_name_too_long",
    "err_badge_required",
    "err_badge_invalid",
    "err_color_invalid",
    "err_host_port_invalid",
    "err_pac_url_required",
    "err_pac_url_invalid",
    "err_passthrough_invalid",
    "err_proxy_required",
    "err_mode_invalid",
    "err_profile_not_found",
    "err_unknown",
    "optionsModeNoneHint",
    "optionsModeAutoDetectHint",
    "optionsModeSystemHint",
    "optionsModeManualHint",
    "optionsModeAutoConfigHint",
    "error_pac",
    "error_set",
    "error_no_access",
    "error_api",
    "error_unknown",
    "summaryPassthrough",
    "badgeConflict",
    "badgeLocked",
  ];
  for (const key of dynamicKeys) found.add(key);

  assert.ok(found.size > 40);
  for (const key of found) {
    assert.ok(ru[key], `missing ru:${key}`);
    assert.ok(en[key], `missing en:${key}`);
  }
});

test("every model validation error code has err_* messages in both locales", () => {
  const source = read("lib/model.js");
  const codes = new Set();
  for (const match of source.matchAll(/errors\.[A-Za-z0-9_]+\s*=\s*"([a-z0-9_]+)"/g)) {
    codes.add(match[1]);
  }
  assert.ok(codes.size >= 10, `expected validation codes, got ${[...codes].join(", ")}`);
  for (const code of codes) {
    assert.ok(ru[`err_${code}`], `missing ru:err_${code}`);
    assert.ok(en[`err_${code}`], `missing en:err_${code}`);
  }
});

test("every stored error code has an error_* message key in both locales", () => {
  const storedCodes = [
    ERROR_CODES.PAC_ERROR,
    ERROR_CODES.SET_FAILED,
    ERROR_CODES.NO_PRIVATE_ACCESS,
    ERROR_CODES.API_UNAVAILABLE,
  ];
  for (const code of storedCodes) {
    const key = ERROR_MESSAGE_KEYS[code];
    assert.ok(key, `missing message key mapping for ${code}`);
    assert.ok(ru[key], `missing ru:${key}`);
    assert.ok(en[key], `missing en:${key}`);
  }
  for (const [code, key] of Object.entries(ERROR_MESSAGE_KEYS)) {
    assert.ok(Object.values(ERROR_CODES).includes(code), code);
    assert.ok(ru[key], `missing ru:${key}`);
    assert.ok(en[key], `missing en:${key}`);
  }
});

test("default_locale points to an existing locale", () => {
  assert.ok(manifest.default_locale, "manifest.default_locale is missing");
  const messagesPath = path.join(root, "_locales", manifest.default_locale, "messages.json");
  assert.ok(fs.existsSync(messagesPath), `missing locale: ${manifest.default_locale}`);
  assert.ok(Object.keys(readJson(`_locales/${manifest.default_locale}/messages.json`)).length > 50);
});
