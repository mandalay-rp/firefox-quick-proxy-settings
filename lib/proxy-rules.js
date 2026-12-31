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
 * Applying a PAC profile whose URL already matches the current proxy value
 * must force a reload. This covers both re-applying the active PAC profile
 * and taking control when Firefox's own prefs already point at the same URL:
 * proxy.settings.set() only writes changed prefs and clear() restores the
 * previous prefs, so otherwise the PAC manager never re-fetches the file.
 */
export function shouldForcePacReload(proxy, profile) {
  if (!proxy || proxy.apiError || !profile || !profile.settings) return false;
  return Boolean(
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
