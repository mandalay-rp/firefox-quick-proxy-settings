import {
  DEFAULT_PROFILE_IDS,
  ERROR_CODES,
  MAX_BADGE_LENGTH,
  MAX_NAME_LENGTH,
  PROXY_TYPES,
  SCHEMA_VERSION,
} from "./constants.js";

const COLOR_RE = /^#[0-9a-f]{6}$/;
const BADGE_FORBIDDEN_RE = /[\s\u0000-\u001f\u007f]/u;
const HOST_RE = /^[\p{L}\p{N}._-]+$/u;
const PASSTHROUGH_FORBIDDEN_RE = /[\s\u0000-\u001f\u007f]/u;

function asString(value) {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  return String(value);
}

export function newProfileId() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Validates "host:port" (IPv6 literals must be bracketed, e.g. "[::1]:8080").
 * An empty input is valid and normalized to "" — callers decide if it is required.
 */
export function parseHostPort(value) {
  const v = asString(value).trim();
  if (!v) return { ok: true, value: "" };
  if (v.includes("://")) return { ok: false, value: v };

  let host;
  let portStr;
  if (v.startsWith("[")) {
    const m = /^\[([0-9A-Fa-f:.]+)\]:(\d{1,5})$/.exec(v);
    if (!m) return { ok: false, value: v };
    host = m[1];
    portStr = m[2];
  } else {
    const idx = v.lastIndexOf(":");
    if (idx <= 0) return { ok: false, value: v };
    host = v.slice(0, idx);
    portStr = v.slice(idx + 1);
    if (host.includes(":") || !HOST_RE.test(host)) return { ok: false, value: v };
  }

  if (!host || host.length > 253) return { ok: false, value: v };
  if (!/^\d{1,5}$/.test(portStr)) return { ok: false, value: v };
  const port = Number(portStr);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, value: v };

  const normalizedHost = v.startsWith("[") ? `[${host}]` : host;
  return { ok: true, value: `${normalizedHost}:${port}` };
}

function splitPassthrough(value) {
  return asString(value)
    .split(/[\n,]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

export function normalizePassthrough(value) {
  return splitPassthrough(value).join(", ");
}

function validatePassthrough(source, errors) {
  const parts = splitPassthrough(source.passthrough);
  if (parts.some((part) => PASSTHROUGH_FORBIDDEN_RE.test(part))) {
    errors.passthrough = "passthrough_invalid";
    return "";
  }
  return parts.join(", ");
}

function validateManualSettings(source, errors) {
  const rawHttp = asString(source.http).trim();
  const rawSocks = asString(source.socks).trim();

  let http = "";
  let socks = "";

  if (!rawHttp && !rawSocks) {
    errors.settings = "proxy_required";
  } else {
    if (rawHttp) {
      const parsed = parseHostPort(rawHttp);
      if (!parsed.ok) errors.http = "host_port_invalid";
      else http = parsed.value;
    }
    if (rawSocks) {
      const parsed = parseHostPort(rawSocks);
      if (!parsed.ok) errors.socks = "host_port_invalid";
      else socks = parsed.value;
    }
  }

  const socksVersion = Number(source.socksVersion) === 4 ? 4 : 5;

  return {
    proxyType: "manual",
    http,
    httpProxyAll: Boolean(source.httpProxyAll) && Boolean(http),
    socks,
    socksVersion,
    proxyDNS: socksVersion === 5 ? Boolean(source.proxyDNS) : false,
    passthrough: validatePassthrough(source, errors),
    autoLogin: Boolean(source.autoLogin),
  };
}

function validateAutoConfigSettings(source, errors) {
  const url = asString(source.autoConfigUrl).trim();
  let autoConfigUrl = "";
  if (!url) {
    errors.pacUrl = "pac_url_required";
  } else {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") autoConfigUrl = parsed.href;
      else errors.pacUrl = "pac_url_invalid";
    } catch {
      errors.pacUrl = "pac_url_invalid";
    }
  }
  return {
    proxyType: "autoConfig",
    autoConfigUrl,
    passthrough: validatePassthrough(source, errors),
    autoLogin: Boolean(source.autoLogin),
  };
}

function validateSimpleSettings(proxyType, source, errors) {
  if (proxyType === "none") return { proxyType: "none" };
  return {
    proxyType,
    passthrough: validatePassthrough(source, errors),
    autoLogin: Boolean(source.autoLogin),
  };
}

/**
 * Validates and normalizes user input for a profile (without id).
 * Returns { ok, errors, profile }. Error values are i18n key suffixes:
 * message key = "err_" + code.
 */
export function validateProfileInput(input) {
  const errors = {};
  const raw = input && typeof input === "object" ? input : {};

  const name = asString(raw.name).replace(/\s+/g, " ").trim();
  if (!name) errors.name = "name_required";
  else if ([...name].length > MAX_NAME_LENGTH) errors.name = "name_too_long";

  const badge = asString(raw.badge).trim();
  if (!badge) errors.badge = "badge_required";
  else if ([...badge].length > MAX_BADGE_LENGTH || BADGE_FORBIDDEN_RE.test(badge)) {
    errors.badge = "badge_invalid";
  }

  const color = asString(raw.color).trim().toLowerCase();
  if (!COLOR_RE.test(color)) errors.color = "color_invalid";

  const source = raw.settings && typeof raw.settings === "object" ? raw.settings : {};
  const type = source.proxyType;
  let settings = null;

  if (type === "none" || type === "autoDetect" || type === "system") {
    settings = validateSimpleSettings(type, source, errors);
  } else if (type === "manual") {
    settings = validateManualSettings(source, errors);
  } else if (type === "autoConfig") {
    settings = validateAutoConfigSettings(source, errors);
  } else {
    errors.settings = "mode_invalid";
  }

  const ok = Object.keys(errors).length === 0;
  return {
    ok,
    errors,
    profile: ok ? { name, badge, color, settings } : null,
  };
}

export function createDefaultState(t = (key) => key) {
  return {
    schemaVersion: SCHEMA_VERSION,
    activeProfileId: null,
    profiles: [
      {
        id: DEFAULT_PROFILE_IDS.direct,
        name: t("defaultProfileDirect"),
        badge: "OFF",
        color: "#808080",
        settings: { proxyType: "none" },
      },
      {
        id: DEFAULT_PROFILE_IDS.system,
        name: t("defaultProfileSystem"),
        badge: "SYS",
        color: "#808080",
        settings: { proxyType: "system" },
      },
      {
        id: DEFAULT_PROFILE_IDS.autodetect,
        name: t("defaultProfileAutoDetect"),
        badge: "WPD",
        color: "#808080",
        settings: { proxyType: "autoDetect" },
      },
    ],
  };
}

export function normalizeState(raw, t = (key) => key) {
  if (
    !raw ||
    typeof raw !== "object" ||
    raw.schemaVersion !== SCHEMA_VERSION ||
    !Array.isArray(raw.profiles)
  ) {
    return createDefaultState(t);
  }

  const seenIds = new Set();
  const profiles = [];

  for (const item of raw.profiles) {
    if (!item || typeof item !== "object") continue;
    const checked = validateProfileInput(item);
    if (!checked.ok) continue;

    let id = typeof item.id === "string" ? item.id.trim() : "";
    if (!id || seenIds.has(id)) id = newProfileId();
    seenIds.add(id);
    profiles.push({ id, ...checked.profile });
  }

  if (profiles.length === 0) return createDefaultState(t);

  const activeProfileId =
    typeof raw.activeProfileId === "string" && seenIds.has(raw.activeProfileId)
      ? raw.activeProfileId
      : null;

  return { schemaVersion: SCHEMA_VERSION, activeProfileId, profiles };
}

export function findProfile(state, id) {
  return state.profiles.find((profile) => profile.id === id) || null;
}

export function activeProfile(state) {
  if (!state || !state.activeProfileId) return null;
  return findProfile(state, state.activeProfileId);
}

export function addProfile(state, input) {
  const checked = validateProfileInput(input);
  if (!checked.ok) return { ok: false, errors: checked.errors };
  const profile = { id: newProfileId(), ...checked.profile };
  return {
    ok: true,
    profile,
    state: { ...state, profiles: [...state.profiles, profile] },
  };
}

function truncateName(name, max = MAX_NAME_LENGTH) {
  const chars = [...String(name || "")];
  if (chars.length <= max) return String(name || "").trim();
  return chars.slice(0, max).join("").trimEnd();
}

/**
 * Creates a copy of an existing profile with a unique name. The copy is not
 * sorted or activated; callers decide where it belongs in the UI.
 */
export function duplicateProfile(state, id, makeCopyName) {
  const source = findProfile(state, id);
  if (!source) return { ok: false, error: ERROR_CODES.PROFILE_NOT_FOUND };

  const base =
    typeof makeCopyName === "function" ? makeCopyName(source.name) : `${source.name} (copy)`;
  const existing = new Set(
    state.profiles.map((profile) => String(profile.name || "").trim().toLowerCase()),
  );
  let name = truncateName(base);
  let counter = 2;
  while (existing.has(name.toLowerCase())) {
    name = truncateName(`${base} ${counter}`);
    counter += 1;
  }

  const added = addProfile(state, {
    name,
    badge: source.badge,
    color: source.color,
    settings: source.settings,
  });
  if (!added.ok) return added;
  return { ok: true, profile: added.profile, state: added.state };
}

/** Serializes user profiles (without the active selection) for backup/sharing. */
export function exportProfiles(state) {
  const profiles = state && Array.isArray(state.profiles) ? state.profiles : [];
  return `${JSON.stringify({ schemaVersion: SCHEMA_VERSION, profiles }, null, 2)}\n`;
}

/**
 * Parses and validates an exported profile list, appending every valid profile
 * with a fresh id. Accepts either a JSON string, a plain array, or an object
 * with a "profiles" array.
 */
export function importProfiles(state, payload) {
  let data = payload;
  if (typeof data === "string") {
    try {
      data = JSON.parse(data);
    } catch {
      return { ok: false, error: "invalid_import", imported: 0, skipped: 0 };
    }
  }

  const list = Array.isArray(data)
    ? data
    : data && typeof data === "object" && Array.isArray(data.profiles)
      ? data.profiles
      : null;
  if (!list) return { ok: false, error: "invalid_import", imported: 0, skipped: 0 };
  if (list.length > 100) return { ok: false, error: "too_many_profiles", imported: 0, skipped: list.length };

  let profiles = state.profiles.slice();
  let imported = 0;
  let skipped = 0;
  for (const item of list) {
    if (!item || typeof item !== "object") {
      skipped += 1;
      continue;
    }
    const checked = validateProfileInput(item);
    if (!checked.ok) {
      skipped += 1;
      continue;
    }
    profiles = [...profiles, { id: newProfileId(), ...checked.profile }];
    imported += 1;
  }

  if (imported === 0) return { ok: false, error: "invalid_import", imported: 0, skipped };
  return {
    ok: true,
    imported,
    skipped,
    state: { ...state, profiles },
  };
}

export function updateProfile(state, input) {
  const id = input && typeof input.id === "string" ? input.id : "";
  const index = state.profiles.findIndex((profile) => profile.id === id);
  if (index === -1) return { ok: false, errors: { _form: ERROR_CODES.PROFILE_NOT_FOUND } };

  const checked = validateProfileInput(input);
  if (!checked.ok) return { ok: false, errors: checked.errors };

  const profile = { id, ...checked.profile };
  const profiles = state.profiles.slice();
  profiles[index] = profile;
  return { ok: true, profile, state: { ...state, profiles } };
}

export function computeNextActiveId(profiles) {
  if (!Array.isArray(profiles) || profiles.length === 0) return null;
  return profiles.some((profile) => profile.id === DEFAULT_PROFILE_IDS.direct)
    ? DEFAULT_PROFILE_IDS.direct
    : profiles[0].id;
}

export function deleteProfile(state, id) {
  const index = state.profiles.findIndex((profile) => profile.id === id);
  if (index === -1) return { ok: false, error: ERROR_CODES.PROFILE_NOT_FOUND };
  if (state.profiles.length <= 1) return { ok: false, error: ERROR_CODES.LAST_PROFILE };

  const profiles = state.profiles.filter((profile) => profile.id !== id);
  const wasActive = state.activeProfileId === id;
  const nextActiveId = wasActive ? computeNextActiveId(profiles) : null;

  return {
    ok: true,
    wasActive,
    nextActiveId,
    state: {
      ...state,
      profiles,
      activeProfileId: wasActive ? null : state.activeProfileId,
    },
  };
}

export function moveProfile(state, id, direction) {
  const index = state.profiles.findIndex((profile) => profile.id === id);
  if (index === -1) return state;
  const delta = direction === "up" ? -1 : direction === "down" ? 1 : 0;
  const target = index + delta;
  if (delta === 0 || target < 0 || target >= state.profiles.length) return state;

  const profiles = state.profiles.slice();
  [profiles[index], profiles[target]] = [profiles[target], profiles[index]];
  return { ...state, profiles };
}

export function cycleProfileId(state) {
  if (!state.profiles.length) return null;
  if (!state.activeProfileId) return state.profiles[0].id;
  const index = state.profiles.findIndex((profile) => profile.id === state.activeProfileId);
  if (index === -1) return state.profiles[0].id;
  return state.profiles[(index + 1) % state.profiles.length].id;
}

/** Picks black or white text for readable contrast on the given #rrggbb background. */
export function pickContrastText(hex) {
  const match = /^#([0-9a-f]{6})$/i.exec(asString(hex));
  if (!match) return "#ffffff";
  const value = parseInt(match[1], 16);
  const r = (value >> 16) & 255;
  const g = (value >> 8) & 255;
  const b = value & 255;
  const brightness = (r * 299 + g * 587 + b * 114) / 1000;
  return brightness > 150 ? "#000000" : "#ffffff";
}

export { PROXY_TYPES };
