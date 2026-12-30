import { ERROR_CODES } from "./constants.js";

/**
 * Drops activeProfileId when proxy settings are not controlled by this
 * extension. On an API error the state is left untouched: not being able to
 * read proxy settings does not mean the extension lost control.
 */
export function reconcileActiveProfile(state, proxy) {
  if (!state || !proxy || proxy.apiError) return state;
  if (state.activeProfileId !== null && proxy.levelOfControl !== "controlled_by_this_extension") {
    return { ...state, activeProfileId: null };
  }
  return state;
}

/**
 * Re-applying the already active PAC profile must clear settings first so
 * Firefox actually reloads the PAC file instead of treating set() as a no-op.
 */
export function shouldForcePacReload(state, proxy, profile) {
  if (!state || !proxy || proxy.apiError || !profile || !profile.settings) return false;
  const isReapply =
    proxy.levelOfControl === "controlled_by_this_extension" &&
    state.activeProfileId === profile.id;
  return Boolean(
    isReapply &&
      profile.settings.proxyType === "autoConfig" &&
      proxy.value &&
      proxy.value.proxyType === "autoConfig" &&
      proxy.value.autoConfigUrl === profile.settings.autoConfigUrl,
  );
}

export function applyFailureCode(levelOfControl) {
  if (levelOfControl === "controlled_by_other_extensions") return ERROR_CODES.CONFLICT;
  if (levelOfControl === "not_controllable") return ERROR_CODES.NOT_CONTROLLABLE;
  return ERROR_CODES.SET_FAILED;
}
