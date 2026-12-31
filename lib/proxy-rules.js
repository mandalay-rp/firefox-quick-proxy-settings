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
 * Re-applying the already active PAC profile must actually reload the PAC
 * file. proxy.settings.set() only writes changed prefs and clear() restores
 * the user's previous prefs, so when those already match the profile the
 * PAC manager never re-fetches. Detect this case so the caller can force a
 * reload through a temporary URL fragment.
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

/**
 * Returns the PAC URL with a unique fragment to force Firefox to re-fetch it
 * even when the URL and all other proxy prefs are unchanged. The fragment is
 * never sent to the server; the caller restores the original URL afterwards.
 */
export function buildPacReloadUrl(url, nonce = Date.now()) {
  const text = String(url || "");
  const marker = `qps-reload-${encodeURIComponent(String(nonce))}`;
  const hashIndex = text.indexOf("#");
  const candidate =
    hashIndex === -1 ? `${text}#${marker}` : `${text.slice(0, hashIndex)}#${marker}`;
  return candidate === text ? `${text}&${marker}` : candidate;
}

export function applyFailureCode(levelOfControl) {
  if (levelOfControl === "controlled_by_other_extensions") return ERROR_CODES.CONFLICT;
  if (levelOfControl === "not_controllable") return ERROR_CODES.NOT_CONTROLLABLE;
  return ERROR_CODES.SET_FAILED;
}
