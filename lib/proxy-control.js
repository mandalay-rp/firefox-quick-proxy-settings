import {
  ERROR_CODES,
  ERROR_KEY,
  ERROR_MESSAGE_KEYS,
  NOTIFY_ACCESS_ID,
  NOTIFY_ERROR_ID,
} from "./constants.js";
import {
  activeProfile,
  addProfile,
  cycleProfileId,
  deleteProfile,
  duplicateProfile,
  importProfiles,
  moveProfile,
  pickContrastText,
  updateProfile,
} from "./model.js";
import { loadState, saveState } from "./store.js";
import { t } from "./i18n.js";
import { truncate } from "./util.js";
import {
  applyFailureCode,
  buildPacReloadUrl,
  reconcileActiveProfile,
  shouldForcePacReload,
} from "./proxy-rules.js";
import {
  clearAccessNotification,
  clearErrorNotification,
  notifyAccessRequired,
  notifyApplyFailure,
  notifyPacError,
  notifyProxyError,
} from "./notifications.js";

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
      apiError: false,
      detail: "",
    };
  } catch (error) {
    console.warn("proxy.settings.get failed", error);
    return {
      levelOfControl: "unknown",
      value: null,
      apiError: true,
      detail: (error && error.message) || String(error),
    };
  }
}

/**
 * Reads the current status without side effects. Clearing a stale access error
 * is done explicitly by operations that know access was just granted.
 */
async function getStatus(proxyState, allowedRaw) {
  const [proxy, allowed, storedError] = await Promise.all([
    proxyState ? Promise.resolve(proxyState) : getProxyState(),
    allowedRaw === undefined ? isAllowedPrivate() : Promise.resolve(Boolean(allowedRaw)),
    getLastError(),
  ]);

  let error = storedError;
  if (proxy.apiError) {
    error = {
      code: ERROR_CODES.API_UNAVAILABLE,
      detail: truncate(proxy.detail, 300),
      time: Date.now(),
    };
  }

  const level = proxy.levelOfControl;
  return {
    levelOfControl: level,
    apiError: Boolean(proxy.apiError),
    controlledByUs: level === "controlled_by_this_extension",
    conflict: level === "controlled_by_other_extensions",
    notControllable: level === "not_controllable",
    browserManaged: level === "controllable_by_this_extension",
    allowedIncognito: allowed,
    error,
    value: proxy.value,
  };
}

async function clearStaleAccessError(allowed) {
  if (!allowed) return;
  const error = await getLastError();
  if (error && error.code === ERROR_CODES.NO_PRIVATE_ACCESS) {
    await clearLastError();
    await clearAccessNotification();
  }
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
    const errorKey = ERROR_MESSAGE_KEYS[status.error.code] || "error_unknown";
    title = `${t("extName")} — ${t(errorKey)}${profile ? ` (${profile.name})` : ""}`;
  } else if (profile) {
    text = profile.badge;
    color = profile.color;
    textColor = pickContrastText(profile.color);
    title = `${profile.name} — ${t("extName")}`;
  }

  try {
    const tasks = [
      browser.action.setBadgeText({ text }),
      browser.action.setBadgeBackgroundColor({ color }),
      browser.action.setTitle({ title }),
    ];
    if (typeof browser.action.setBadgeTextColor === "function") {
      tasks.push(browser.action.setBadgeTextColor({ color: textColor }));
    }
    await Promise.all(tasks);
  } catch (error) {
    console.warn("updateAction failed", error);
  }
}

async function publish(stateOverride, statusSources = {}) {
  const state = stateOverride ?? (await loadState());
  const status = await getStatus(statusSources.proxy, statusSources.allowed);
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
  const [state, proxy, allowed] = await Promise.all([
    loadState(),
    getProxyState(),
    isAllowedPrivate(),
  ]);
  const reconciled = reconcileActiveProfile(state, proxy);
  if (reconciled !== state) {
    await saveState(reconciled);
  }
  return { state: reconciled, proxy, allowed };
}

/* ---------- tabs ---------- */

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

/**
 * Best-effort recovery after proxy.settings.set() rejected: re-apply the
 * previously active profile if there was one, otherwise release any partial
 * control so Firefox falls back to its own (user) proxy settings.
 */
async function rollbackFailedApply(state, proxy, profile, previousProfile) {
  const hadControl = proxy.levelOfControl === "controlled_by_this_extension";
  if (hadControl) {
    const previous = previousProfile || activeProfile(state);
    if (previous) {
      try {
        await browser.proxy.settings.set({ value: previous.settings });
      } catch (error) {
        console.warn("restoring previous profile after failed set failed", error);
      }
    }
    return;
  }
  try {
    await browser.proxy.settings.clear({});
  } catch (error) {
    console.warn("releasing proxy control after failed set failed", error);
  }
}

async function applyProfileNow(profileId, options = {}) {
  let state;
  let proxy;
  let allowed;
  if (options.state) {
    state = options.state;
    proxy = options.proxy || (await getProxyState());
    allowed =
      options.allowed === undefined ? await isAllowedPrivate() : Boolean(options.allowed);
    const reconciled = reconcileActiveProfile(state, proxy);
    if (reconciled !== state) {
      state = reconciled;
      await saveState(state);
    }
  } else {
    ({ state, proxy, allowed } = await loadReconciled());
  }

  const profile = state.profiles.find((item) => item.id === profileId);

  const statusSources = { proxy, allowed };

  if (!profile) {
    const published = await publish(state, statusSources);
    return { ok: false, error: ERROR_CODES.PROFILE_NOT_FOUND, ...published };
  }

  if (!allowed) {
    await setLastError({ code: ERROR_CODES.NO_PRIVATE_ACCESS, time: Date.now() });
    await notifyAccessRequired();
    const published = await publish(state, statusSources);
    return { ok: false, error: ERROR_CODES.NO_PRIVATE_ACCESS, ...published };
  }

  if (proxy.levelOfControl === "controlled_by_other_extensions") {
    if (options.notifyFailure) await notifyApplyFailure(ERROR_CODES.CONFLICT);
    const published = await publish(state, statusSources);
    return { ok: false, error: ERROR_CODES.CONFLICT, ...published };
  }
  if (proxy.levelOfControl === "not_controllable") {
    if (options.notifyFailure) await notifyApplyFailure(ERROR_CODES.NOT_CONTROLLABLE);
    const published = await publish(state, statusSources);
    return { ok: false, error: ERROR_CODES.NOT_CONTROLLABLE, ...published };
  }
  if (proxy.apiError) {
    const detail = truncate(proxy.detail || "proxy.settings.get failed", 300);
    await setLastError({ code: ERROR_CODES.API_UNAVAILABLE, detail, time: Date.now() });
    const published = await publish(state, statusSources);
    return { ok: false, error: ERROR_CODES.API_UNAVAILABLE, ...published };
  }

  // Re-applying the active PAC profile must actually reload the PAC file.
  // proxy.settings.set() only writes changed prefs (and clear() restores the
  // user's original prefs), so when those already match the profile Firefox
  // treats both as no-ops. Briefly switch to a URL with a unique fragment
  // (never sent to the server) and restore the original URL; each URL change
  // makes Firefox fetch the PAC file again.
  const forcePacReload = shouldForcePacReload(proxy, profile);

  let failureDetail = "";
  try {
    if (forcePacReload) {
      const reloadSettings = {
        ...profile.settings,
        autoConfigUrl: buildPacReloadUrl(profile.settings.autoConfigUrl),
      };
      await browser.proxy.settings.set({ value: reloadSettings });
      try {
        await browser.proxy.settings.set({ value: profile.settings });
      } catch (error) {
        try {
          await browser.proxy.settings.set({ value: profile.settings });
        } catch (restoreError) {
          console.warn("restoring PAC URL after reload failed", restoreError);
          throw error;
        }
      }
    } else {
      await browser.proxy.settings.set({ value: profile.settings });
    }
  } catch (error) {
    failureDetail = (error && error.message) || String(error);
    await rollbackFailedApply(state, proxy, profile, options.previousProfile);
  }

  const after = await getProxyState();

  if (!failureDetail && after.levelOfControl === "controlled_by_this_extension") {
    const nextState = { ...state, activeProfileId: profile.id };
    await saveState(nextState);
    await clearLastError();
    await clearErrorNotification();
    await clearAccessNotification();
    const published = await publish(nextState, { proxy: after, allowed });
    return { ok: true, ...published };
  }

  const code = applyFailureCode(after.levelOfControl);
  if (code === ERROR_CODES.SET_FAILED) {
    const detail = truncate(
      failureDetail ||
        (after.apiError ? after.detail : "") ||
        `levelOfControl: ${after.levelOfControl}`,
      300,
    );
    await setLastError({ code: ERROR_CODES.SET_FAILED, detail, time: Date.now() });
    await notifyProxyError(detail);
  }

  if (options.notifyFailure) await notifyApplyFailure(code);
  const published = await publish(state, { proxy: after, allowed });
  return { ok: false, error: code, ...published };
}

async function handleGetState() {
  const { state, proxy, allowed } = await loadReconciled();
  await clearStaleAccessError(allowed);
  const status = await getStatus(proxy, allowed);
  await updateAction(state, status);
  return { state, status };
}

async function handleCheckAccess() {
  const allowed = await isAllowedPrivate();
  await clearStaleAccessError(allowed);
  const published = await publish(undefined, { allowed });
  return { allowed, ...published };
}

async function handleSaveProfile(input) {
  const { state, proxy, allowed } = await loadReconciled();
  const hasId = Boolean(input && typeof input.id === "string" && input.id);
  const result = hasId ? updateProfile(state, input) : addProfile(state, input);

  if (!result.ok) {
    const status = await getStatus(proxy, allowed);
    return { ok: false, errors: result.errors, state, status };
  }

  const previousProfile = hasId
    ? state.profiles.find((profile) => profile.id === result.profile.id) || null
    : null;
  await saveState(result.state);

  const editedIsActive = hasId && state.activeProfileId === result.profile.id;
  if (editedIsActive) {
    const applied = await applyProfileNow(result.profile.id, {
      state: result.state,
      proxy,
      allowed,
      previousProfile,
    });
    return {
      ok: true,
      profile: result.profile,
      apply: { ok: applied.ok, error: applied.error || null },
      state: applied.state,
      status: applied.status,
    };
  }

  const published = await publish(result.state, { proxy, allowed });
  return { ok: true, profile: result.profile, apply: null, ...published };
}

async function handleDeleteProfile(id) {
  const { state, proxy, allowed } = await loadReconciled();
  const result = deleteProfile(state, id);

  if (!result.ok) {
    if (result.error === ERROR_CODES.PROFILE_NOT_FOUND) {
      const published = await publish(state, { proxy, allowed });
      return { ok: false, error: result.error, ...published };
    }
    const status = await getStatus(proxy, allowed);
    return { ok: false, error: result.error, state, status };
  }

  await saveState(result.state);

  if (result.wasActive && result.nextActiveId) {
    const applied = await applyProfileNow(result.nextActiveId, {
      state: result.state,
      proxy,
      allowed,
    });
    return {
      ok: true,
      apply: { ok: applied.ok, error: applied.error || null },
      state: applied.state,
      status: applied.status,
    };
  }

  const published = await publish(result.state, { proxy, allowed });
  return { ok: true, apply: null, ...published };
}

async function handleDuplicateProfile(id) {
  const { state, proxy, allowed } = await loadReconciled();
  const result = duplicateProfile(state, id, (name) => t("optionsCopyName", [name]));
  if (!result.ok) {
    const status = await getStatus(proxy, allowed);
    return { ok: false, error: result.error, state, status };
  }
  await saveState(result.state);
  const published = await publish(result.state, { proxy, allowed });
  return { ok: true, profile: result.profile, ...published };
}

async function handleImportProfiles(payload) {
  const { state, proxy, allowed } = await loadReconciled();
  const result = importProfiles(state, payload);
  if (!result.ok) {
    const status = await getStatus(proxy, allowed);
    return {
      ok: false,
      error: result.error,
      imported: 0,
      skipped: result.skipped || 0,
      state,
      status,
    };
  }
  await saveState(result.state);
  const published = await publish(result.state, { proxy, allowed });
  return {
    ok: true,
    imported: result.imported,
    skipped: result.skipped,
    ...published,
  };
}

async function handleMoveProfile(id, direction) {
  const { state, proxy, allowed } = await loadReconciled();
  const next = moveProfile(state, id, direction);
  if (next !== state) {
    await saveState(next);
  }
  const published = await publish(next, { proxy, allowed });
  return { ok: true, ...published };
}

async function handleClear() {
  const { state, allowed } = await loadReconciled();

  let failure = "";
  try {
    await browser.proxy.settings.clear({});
  } catch (error) {
    failure = (error && error.message) || String(error);
  }

  const nextState =
    state.activeProfileId !== null ? { ...state, activeProfileId: null } : state;
  if (nextState !== state) {
    await saveState(nextState);
  }

  const proxy = await getProxyState();
  let ok = true;
  if (proxy.apiError) {
    ok = false;
    const detail = truncate(failure || proxy.detail || "proxy.settings.get failed", 300);
    await setLastError({ code: ERROR_CODES.API_UNAVAILABLE, detail, time: Date.now() });
    await notifyProxyError(detail);
  } else if (proxy.levelOfControl === "controlled_by_this_extension") {
    ok = false;
    const detail = truncate(failure || "clear() did not release proxy control", 300);
    await setLastError({ code: ERROR_CODES.SET_FAILED, detail, time: Date.now() });
    await notifyProxyError(detail);
  } else {
    await clearLastError();
    await clearErrorNotification();
  }

  const published = await publish(nextState, { proxy, allowed });
  return { ok, ...published };
}

async function handleNextProfile() {
  const { state, proxy, allowed } = await loadReconciled();
  const targetId = cycleProfileId(state);
  if (!targetId) return;
  await applyProfileNow(targetId, { notifyFailure: true, state, proxy, allowed });
}

async function reconcileFromProxy() {
  let state = await loadState();
  const proxy = await getProxyState();

  if (!proxy.apiError && proxy.levelOfControl !== "controlled_by_this_extension") {
    if (state.activeProfileId !== null) {
      state = { ...state, activeProfileId: null };
      await saveState(state);
    }
    const error = await getLastError();
    if (error && error.code !== ERROR_CODES.NO_PRIVATE_ACCESS) {
      await clearLastError();
    }
  }

  await publish(state, { proxy });
}

async function handleInstalled(details) {
  const state = await loadState();

  // Never touch proxy settings on install or update: the browser keeps
  // whatever the user had before.
  if (details && details.reason === "install" && !(await isAllowedPrivate())) {
    await openOnboardingTab();
  }

  const proxy = await getProxyState();
  let nextState = state;
  if (
    !proxy.apiError &&
    state.activeProfileId !== null &&
    proxy.levelOfControl !== "controlled_by_this_extension"
  ) {
    nextState = { ...state, activeProfileId: null };
    await saveState(nextState);
  }

  await publish(nextState, { proxy });
}

async function handleStartup() {
  const state = await loadState();
  const proxy = await getProxyState();
  const activeId =
    state.activeProfileId && state.profiles.some((p) => p.id === state.activeProfileId)
      ? state.activeProfileId
      : null;

  let nextState = state;
  if (state.activeProfileId !== activeId) {
    nextState = { ...state, activeProfileId: activeId };
    await saveState(nextState);
  }

  if (proxy.apiError) {
    await publish(nextState);
    return;
  }

  if (activeId) {
    if (proxy.levelOfControl === "controllable_by_this_extension") {
      // Our control did not survive (e.g. extension was re-enabled or access
      // was revoked and restored): try to apply the desired profile again.
      const result = await applyProfileNow(activeId, { state: nextState, proxy });
      if (!result.ok) {
        const fresh = await loadState();
        if (fresh.activeProfileId !== null) {
          const reset = { ...fresh, activeProfileId: null };
          await saveState(reset);
          await publish(reset);
        } else {
          await publish(fresh);
        }
      }
      return;
    }
    if (proxy.levelOfControl === "controlled_by_this_extension") {
      await publish(nextState);
      return;
    }
    // Controlled by another extension or blocked by policy: our profile is not active.
    const cleared = { ...nextState, activeProfileId: null };
    await saveState(cleared);
    await publish(cleared);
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

  await publish(nextState);
}

async function handleProxyError(error) {
  const detail = truncate(
    (error && error.message) || String(error ?? t("error_pac")),
    300,
  );
  await setLastError({ code: ERROR_CODES.PAC_ERROR, detail, time: Date.now() });
  await notifyPacError(detail);
  await publish();
}

/* ---------- event entry points (register synchronously from background.js) ---------- */

export function onInstalled(details) {
  return serial(() => handleInstalled(details));
}

export function onStartup() {
  return serial(() => handleStartup());
}

export function onMessage(message) {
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
    case "duplicateProfile":
      return serial(() => handleDuplicateProfile(message.id));
    case "importProfiles":
      return serial(() => handleImportProfiles(message.payload));
    case "moveProfile":
      return serial(() => handleMoveProfile(message.id, message.direction));
    case "checkAccess":
      return serial(() => handleCheckAccess());
    default:
      return undefined;
  }
}

export function onCommand(command) {
  if (command === "next-profile") return serial(() => handleNextProfile());
  return undefined;
}

export function onProxySettingsChanged() {
  return serial(() => reconcileFromProxy());
}

export function onProxyError(error) {
  return serial(() => handleProxyError(error));
}

export function onNotificationClicked(notificationId) {
  return serial(() => handleNotificationClick(notificationId));
}
