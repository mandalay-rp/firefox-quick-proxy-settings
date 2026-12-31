import { STATE_BACKUP_KEY, STORAGE_KEY } from "./constants.js";
import { t } from "./i18n.js";
import { createDefaultState, normalizeState } from "./model.js";

export async function loadState() {
  const data = await browser.storage.local.get(STORAGE_KEY);
  const raw = data ? data[STORAGE_KEY] : undefined;
  if (!raw) {
    const state = createDefaultState(t);
    await saveState(state);
    return state;
  }
  const normalized = normalizeState(raw, t);
  if (JSON.stringify(normalized) !== JSON.stringify(raw)) {
    // Keep a copy before a migration/drop discards profiles so nothing is lost
    // if a future schema change cannot be understood by this version.
    if (
      raw &&
      typeof raw === "object" &&
      Array.isArray(raw.profiles) &&
      raw.profiles.length > 0
    ) {
      try {
        await browser.storage.local.set({ [STATE_BACKUP_KEY]: raw });
      } catch {
        /* ignore backup failures */
      }
    }
    await saveState(normalized);
  }
  return normalized;
}

export async function saveState(state) {
  await browser.storage.local.set({ [STORAGE_KEY]: state });
}
