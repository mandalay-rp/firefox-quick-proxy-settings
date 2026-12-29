import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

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
    "lib/summary.js",
    "lib/status-ui.js",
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
    "error_unknown",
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
