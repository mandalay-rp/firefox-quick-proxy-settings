import {
  ERROR_KEY,
  NOTIFY_ACCESS_ID,
  NOTIFY_ERROR_ID,
} from "./lib/constants.js";
import {
  activeProfile,
  addProfile,
  cycleProfileId,
  deleteProfile,
  moveProfile,
  pickContrastText,
  updateProfile,
} from "./lib/model.js";
import { loadState, saveState } from "./lib/store.js";
import { t } from "./lib/i18n.js";

const ERROR_TITLE_KEYS = {
  "pac-error": "error_pac",
  "set-failed": "error_set",
  "no-private-access": "error_no_access",
};

/* Serialize all state mutations so concurrent events cannot interleave. */
let chain = Promise.resolve();
function serial(task) {
  const run = chain.then(task, task);
  chain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function truncate(text, max) {
  const value = String(text ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

/* ---------- storage helpers ---------- */

async function getLastError() {
  try {
    const data = await browser.storage.local.get(ERROR_KEY);
    return (data && data[ERROR_KEY]) || null;
  } catch {
    return null;
  }
}

async function setLastError(error) {
  await browser.storage.local.set({ [ERROR_KEY]: error });
}

async function clearLastError() {
  try {
    await browser.storage.local.remove(ERROR_KEY);
  } catch {
    /* ignore */
  }
}

/* ---------- browser state helpers ---------- */

async function isAllowedPrivate() {
  try {
    return Boolean(await browser.extension.isAllowedIncognitoAccess());
  } catch (error) {
    console.warn("isAllowedIncognitoAccess failed", error);
    return false;
  }
}

async function getProxyState() {
  try {
    const current = await browser.proxy.settings.get({});
    return {
      levelOfControl: (current && current.levelOfControl) || "unknown",
      value: (current && current.value) || null,
    };
  } catch (error) {
    console.warn("proxy.settings.get failed", error);
    return { levelOfControl: "unknown", value: null };
  }
}

async function getStatus(proxyState) {
  const [proxy, allowedRaw, storedError] = await Promise.all([
    proxyState ? Promise.resolve(proxyState) : getProxyState(),
    isAllowedPrivate(),
    getLastError(),
  ]);

  let error = storedError;
  if (error && error.code === "no-private-access" && allowedRaw) {
    error = null;
    await clearLastError();
    try {
      await browser.notifications.clear(NOTIFY_ACCESS_ID);
    } catch {
      /* ignore */
    }
  }

  const level = proxy.levelOfControl;
  return {
    levelOfControl: level,
    controlledByUs: level === "controlled_by_this_extension",
    conflict: level === "controlled_by_other_extensions",
    notControllable: level === "not_controllable",
    browserManaged: level === "controllable_by_this_extension",
    allowedIncognito: allowedRaw,
    error,
    value: proxy.value,
  };
}

async function updateAction(state, status) {
  const profile = status.controlledByUs ? activeProfile(state) : null;
  let text = "";
  let color = "#6b7280";
  let title = t("extName");
  let textColor = "#ffffff";

  if (status.conflict) {
    text = "!";
    color = "#b45309";
    title = `${t("extName")} — ${t("badgeConflict")}`;
  } else if (status.notControllable) {
    text = "!";
    color = "#b45309";
    title = `${t("extName")} — ${t("badgeLocked")}`;
  } else if (status.error) {
    text = "!";
    color = "#d70022";
    const errorKey = ERROR_TITLE_KEYS[status.error.code] || "error_unknown";
    title = `${t("extName")} — ${t(errorKey)}${profile ? ` (${profile.name})` : ""}`;
  } else if (profile) {
    text = profile.badge;
    color = profile.color;
    textColor = pickContrastText(profile.color);
    title = `${profile.name} — ${t("extName")}`;
  }

  try {
    await browser.action.setBadgeText({ text });
    await browser.action.setBadgeBackgroundColor({ color });
    if (typeof browser.action.setBadgeTextColor === "function") {
      await browser.action.setBadgeTextColor({ color: textColor });
    }
    await browser.action.setTitle({ title });
  } catch (error) {
    console.warn("updateAction failed", error);
  }
}

async function publish() {
  const state = await loadState();
  const status = await getStatus();
  await updateAction(state, status);
  try {
    await browser.runtime.sendMessage({ type: "stateChanged", state, status });
  } catch {
    /* no receivers (popup/options/onboarding are closed) */
  }
  return { state, status };
}

/**
 * Loads state and drops activeProfileId when the extension is not actually
 * controlling proxy settings anymore (e.g. after disable/enable, another
 * extension taking over, or a restart that dropped control).
 */
async function loadReconciled() {
  const state = await loadState();
  const proxy = await getProxyState();
  if (state.activeProfileId !== null && proxy.levelOfControl !== "controlled_by_this_extension") {
    const next = { ...state, activeProfileId: null };
    await saveState(next);
    return { state: next, proxy };
  }
  return { state, proxy };
}

/* ---------- notifications ---------- */

async function showNotification(id, title, message) {
  try {
    await browser.notifications.create(id, {
      type: "basic",
      iconUrl: browser.runtime.getURL("icons/icon-96.png"),
      title,
      message,
    });
  } catch (error) {
    console.warn("showNotification failed", error);
  }
}

async function notifyAccessRequired() {
  await showNotification(
    NOTIFY_ACCESS_ID,
    t("notifyAccessTitle"),
    t("notifyAccessMessage"),
  );
}

let lastErrorNotice = { key: "", at: 0 };

async function notifyProxyError(detail) {
  const safeDetail = truncate(detail, 180) || t("error_set");
  const key = safeDetail;
  const now = Date.now();
  if (lastErrorNotice.key === key && now - lastErrorNotice.at < 60000) return;
  lastErrorNotice = { key, at: now };
  await showNotification(
    NOTIFY_ERROR_ID,
    t("notifyErrorTitle"),
    t("notifySetErrorMessage", [safeDetail]),
  );
}

async function notifyApplyFailure(code) {
  if (code === "conflict") {
    await showNotification(
      NOTIFY_ERROR_ID,
      t("notifyErrorTitle"),
      t("notifyConflictMessage"),
    );
  } else if (code === "not-controllable") {
    await showNotification(
      NOTIFY_ERROR_ID,
      t("notifyErrorTitle"),
      t("notifyLockedMessage"),
    );
  }
}

async function openOnboardingTab() {
  try {
    await browser.tabs.create({ url: browser.runtime.getURL("onboarding/index.html") });
  } catch (error) {
    console.warn("openOnboardingTab failed", error);
  }
}

async function openOptionsTab() {
  try {
    await browser.runtime.openOptionsPage();
  } catch (error) {
    console.warn("openOptionsTab failed", error);
  }
}

async function handleNotificationClick(notificationId) {
  if (notificationId === NOTIFY_ACCESS_ID) {
    await openOnboardingTab();
  } else if (notificationId === NOTIFY_ERROR_ID) {
    if (await isAllowedPrivate()) await openOptionsTab();
    else await openOnboardingTab();
  }
}

/* ---------- core operations (must be called inside serial) ---------- */

async function applyProfileNow(profileId, options = {}) {
  const { state, proxy } = await loadReconciled();
  const profile = state.profiles.find((item) => item.id === profileId);

  if (!profile) {
    const published = await publish();
    return { ok: false, error: "profile-not-found", ...published };
  }

  if (!(await isAllowedPrivate())) {
    await setLastError({ code: "no-private-access", time: Date.now() });
    await notifyAccessRequired();
    const published = await publish();
    return { ok: false, error: "no-private-access", ...published };
  }

  if (proxy.levelOfControl === "controlled_by_other_extensions") {
    if (options.notifyFailure) await notifyApplyFailure("conflict");
    const published = await publish();
    return { ok: false, error: "conflict", ...published };
  }
  if (proxy.levelOfControl === "not_controllable") {
    if (options.notifyFailure) await notifyApplyFailure("not-controllable");
    const published = await publish();
    return { ok: false, error: "not-controllable", ...published };
  }

  // Re-applying the active PAC profile must actually reload the PAC file.
  // proxy.settings.set() only writes changed prefs, so re-setting the same
  // value is a no-op; clear() first (restores user's original proxy prefs)
  // and set() again to force the PAC manager to fetch the file anew.
  const isReapply =
    proxy.levelOfControl === "controlled_by_this_extension" &&
    state.activeProfileId === profile.id;
  const forcePacReload =
    isReapply &&
    profile.settings.proxyType === "autoConfig" &&
    proxy.value &&
    proxy.value.proxyType === "autoConfig" &&
    proxy.value.autoConfigUrl === profile.settings.autoConfigUrl;

  let failureDetail = "";
  if (forcePacReload) {
    try {
      await browser.proxy.settings.clear({});
    } catch (error) {
      failureDetail = (error && error.message) || String(error);
    }
  }
  try {
    await browser.proxy.settings.set({ value: profile.settings });
  } catch (error) {
    failureDetail = (error && error.message) || String(error);
  }

  const after = await getProxyState();

  if (after.levelOfControl === "controlled_by_this_extension") {
    const nextState = { ...(await loadState()), activeProfileId: profile.id };
    await saveState(nextState);
    await clearLastError();
    try {
      await browser.notifications.clear(NOTIFY_ERROR_ID);
      await browser.notifications.clear(NOTIFY_ACCESS_ID);
    } catch {
      /* ignore */
    }
    const published = await publish();
    return { ok: true, ...published };
  }

  let code;
  if (after.levelOfControl === "controlled_by_other_extensions") {
    code = "conflict";
  } else if (after.levelOfControl === "not_controllable") {
    code = "not-controllable";
  } else {
    code = "set-failed";
    const detail = truncate(failureDetail || `levelOfControl: ${after.levelOfControl}`, 300);
    await setLastError({ code: "set-failed", detail, time: Date.now() });
    await notifyProxyError(detail);
  }

  if (options.notifyFailure) await notifyApplyFailure(code);
  const published = await publish();
  return { ok: false, error: code, ...published };
}

async function handleGetState() {
  const { state, proxy } = await loadReconciled();
  const status = await getStatus(proxy);
  await updateAction(state, status);
  return { state, status };
}

async function handleCheckAccess() {
  const allowed = await isAllowedPrivate();
  if (allowed) {
    const error = await getLastError();
    if (error && error.code === "no-private-access") {
      await clearLastError();
      try {
        await browser.notifications.clear(NOTIFY_ACCESS_ID);
      } catch {
        /* ignore */
      }
    }
  }
  const published = await publish();
  return { allowed, ...published };
}

async function handleSaveProfile(input) {
  const { state } = await loadReconciled();
  const hasId = Boolean(input && typeof input.id === "string" && input.id);
  const result = hasId ? updateProfile(state, input) : addProfile(state, input);

  if (!result.ok) {
    const status = await getStatus();
    return { ok: false, errors: result.errors, state, status };
  }

  await saveState(result.state);

  const editedIsActive = hasId && state.activeProfileId === result.profile.id;
  if (editedIsActive) {
    const applied = await applyProfileNow(result.profile.id);
    return {
      ok: true,
      profile: result.profile,
      apply: { ok: applied.ok, error: applied.error || null },
      state: applied.state,
      status: applied.status,
    };
  }

  const published = await publish();
  return { ok: true, profile: result.profile, apply: null, ...published };
}

async function handleDeleteProfile(id) {
  const { state } = await loadReconciled();
  const result = deleteProfile(state, id);

  if (!result.ok) {
    if (result.error === "profile_not_found") {
      const published = await publish();
      return { ok: false, error: result.error, ...published };
    }
    const status = await getStatus();
    return { ok: false, error: result.error, state, status };
  }

  await saveState(result.state);

  if (result.wasActive && result.nextActiveId) {
    const applied = await applyProfileNow(result.nextActiveId);
    return {
      ok: true,
      apply: { ok: applied.ok, error: applied.error || null },
      state: applied.state,
      status: applied.status,
    };
  }

  const published = await publish();
  return { ok: true, apply: null, ...published };
}

async function handleMoveProfile(id, direction) {
  const { state } = await loadReconciled();
  const next = moveProfile(state, id, direction);
  if (next !== state) await saveState(next);
  const published = await publish();
  return { ok: true, ...published };
}

async function handleClear() {
  const { state } = await loadReconciled();

  let failure = "";
  try {
    await browser.proxy.settings.clear({});
  } catch (error) {
    failure = (error && error.message) || String(error);
  }

  if (state.activeProfileId !== null) {
    await saveState({ ...state, activeProfileId: null });
  }

  const proxy = await getProxyState();
  let ok = true;
  if (proxy.levelOfControl === "controlled_by_this_extension") {
    ok = false;
    const detail = truncate(failure || "clear() did not release proxy control", 300);
    await setLastError({ code: "set-failed", detail, time: Date.now() });
    await notifyProxyError(detail);
  } else {
    await clearLastError();
    try {
      await browser.notifications.clear(NOTIFY_ERROR_ID);
    } catch {
      /* ignore */
    }
  }

  const published = await publish();
  return { ok, ...published };
}

async function handleNextProfile() {
  const { state } = await loadReconciled();
  const targetId = cycleProfileId(state);
  if (!targetId) return;
  await applyProfileNow(targetId, { notifyFailure: true });
}

async function reconcileFromProxy() {
  const state = await loadState();
  const proxy = await getProxyState();

  if (proxy.levelOfControl !== "controlled_by_this_extension") {
    if (state.activeProfileId !== null) {
      await saveState({ ...state, activeProfileId: null });
    }
    const error = await getLastError();
    if (error && error.code !== "no-private-access") {
      await clearLastError();
    }
  }

  await publish();
}

async function handleInstalled(details) {
  const state = await loadState();

  // Never touch proxy settings on install or update: the browser keeps
  // whatever the user had before.
  if (details && details.reason === "install" && !(await isAllowedPrivate())) {
    await openOnboardingTab();
  }

  const proxy = await getProxyState();
  if (state.activeProfileId !== null && proxy.levelOfControl !== "controlled_by_this_extension") {
    await saveState({ ...state, activeProfileId: null });
  }

  await publish();
}

async function handleStartup() {
  const state = await loadState();
  const proxy = await getProxyState();
  const activeId =
    state.activeProfileId && state.profiles.some((p) => p.id === state.activeProfileId)
      ? state.activeProfileId
      : null;

  if (state.activeProfileId !== activeId) {
    state.activeProfileId = activeId;
    await saveState(state);
  }

  if (activeId) {
    if (proxy.levelOfControl === "controllable_by_this_extension") {
      // Our control did not survive (e.g. extension was re-enabled or access
      // was revoked and restored): try to apply the desired profile again.
      const result = await applyProfileNow(activeId);
      if (!result.ok) {
        const fresh = await loadState();
        if (fresh.activeProfileId !== null) {
          await saveState({ ...fresh, activeProfileId: null });
        }
        await publish();
      }
      return;
    }
    if (proxy.levelOfControl === "controlled_by_this_extension") {
      await publish();
      return;
    }
    // Controlled by another extension or blocked by policy: our profile is not active.
    await saveState({ ...state, activeProfileId: null });
    await publish();
    return;
  }

  if (proxy.levelOfControl === "controlled_by_this_extension") {
    // We control proxy settings but do not know which profile is active
    // (corrupted/reset state): release control instead of staying locked.
    try {
      await browser.proxy.settings.clear({});
    } catch (error) {
      console.warn("proxy.settings.clear failed on startup", error);
    }
  }

  await publish();
}

async function handleProxyError(error) {
  const detail = truncate(
    (error && error.message) || String(error ?? t("error_pac")),
    300,
  );
  await setLastError({ code: "pac-error", detail, time: Date.now() });

  if (lastErrorNotice.key !== detail || Date.now() - lastErrorNotice.at >= 60000) {
    lastErrorNotice = { key: detail, at: Date.now() };
    await showNotification(
      NOTIFY_ERROR_ID,
      t("notifyErrorTitle"),
      t("notifyPacErrorMessage", [truncate(detail, 180) || t("error_pac")]),
    );
  }

  await publish();
}

/* ---------- event listeners (registered synchronously) ---------- */

browser.runtime.onInstalled.addListener((details) => {
  serial(() => handleInstalled(details));
});

browser.runtime.onStartup.addListener(() => {
  serial(() => handleStartup());
});

browser.runtime.onMessage.addListener((message) => {
  if (!message || typeof message !== "object") return undefined;
  switch (message.type) {
    case "getState":
      return serial(() => handleGetState());
    case "apply":
      return serial(() => applyProfileNow(message.profileId));
    case "clear":
      return serial(() => handleClear());
    case "saveProfile":
      return serial(() => handleSaveProfile(message.profile));
    case "deleteProfile":
      return serial(() => handleDeleteProfile(message.id));
    case "moveProfile":
      return serial(() => handleMoveProfile(message.id, message.direction));
    case "checkAccess":
      return serial(() => handleCheckAccess());
    default:
      return undefined;
  }
});

browser.commands.onCommand.addListener((command) => {
  if (command === "next-profile") serial(() => handleNextProfile());
});

browser.proxy.settings.onChange.addListener(() => {
  serial(() => reconcileFromProxy());
});

browser.proxy.onError.addListener((error) => {
  serial(() => handleProxyError(error));
});

browser.notifications.onClicked.addListener((notificationId) => {
  serial(() => handleNotificationClick(notificationId));
});
