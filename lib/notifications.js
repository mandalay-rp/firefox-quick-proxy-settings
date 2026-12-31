import {
  ERROR_CODES,
  NOTICE_KEY,
  NOTIFY_ACCESS_ID,
  NOTIFY_ERROR_ID,
} from "./constants.js";
import { t } from "./i18n.js";
import { truncate } from "./util.js";

const NOTICE_THROTTLE_MS = 60000;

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

export async function notifyAccessRequired() {
  await notifyThrottled(
    NOTIFY_ACCESS_ID,
    "access",
    "",
    t("notifyAccessTitle"),
    t("notifyAccessMessage"),
  );
}

async function getLastErrorNotice() {
  try {
    const data = await browser.storage.local.get(NOTICE_KEY);
    const notice = data && data[NOTICE_KEY];
    return notice && typeof notice === "object" ? notice : { key: "", at: 0 };
  } catch {
    return { key: "", at: 0 };
  }
}

async function saveLastErrorNotice(notice) {
  try {
    await browser.storage.local.set({ [NOTICE_KEY]: notice });
  } catch {
    /* ignore */
  }
}

export function isErrorNoticeThrottled(lastNotice, key, now) {
  return Boolean(
    lastNotice &&
      lastNotice.key === key &&
      Number.isFinite(Number(lastNotice.at)) &&
      now - Number(lastNotice.at) < NOTICE_THROTTLE_MS,
  );
}

async function notifyThrottled(id, kind, detail, title, message) {
  const safeDetail = truncate(detail, 180);
  const key = `${kind}:${safeDetail}`;
  const now = Date.now();
  const lastNotice = await getLastErrorNotice();
  if (isErrorNoticeThrottled(lastNotice, key, now)) return;
  await saveLastErrorNotice({ key, at: now });
  await showNotification(id, title, message);
}

async function notifyErrorThrottled(detail, messageKey) {
  const safeDetail = truncate(detail, 180) || t("error_set");
  await notifyThrottled(
    NOTIFY_ERROR_ID,
    "error",
    safeDetail,
    t("notifyErrorTitle"),
    t(messageKey, [safeDetail]),
  );
}

export async function notifyProxyError(detail) {
  await notifyErrorThrottled(detail, "notifySetErrorMessage");
}

export async function notifyPacError(detail) {
  await notifyErrorThrottled(detail, "notifyPacErrorMessage");
}

export async function notifyApplyFailure(code) {
  if (code === ERROR_CODES.CONFLICT) {
    await notifyThrottled(
      NOTIFY_ERROR_ID,
      "conflict",
      "",
      t("notifyErrorTitle"),
      t("notifyConflictMessage"),
    );
  } else if (code === ERROR_CODES.NOT_CONTROLLABLE) {
    await notifyThrottled(
      NOTIFY_ERROR_ID,
      "locked",
      "",
      t("notifyErrorTitle"),
      t("notifyLockedMessage"),
    );
  }
}

export async function clearErrorNotification() {
  try {
    await browser.notifications.clear(NOTIFY_ERROR_ID);
  } catch {
    /* ignore */
  }
}

export async function clearAccessNotification() {
  try {
    await browser.notifications.clear(NOTIFY_ACCESS_ID);
  } catch {
    /* ignore */
  }
}
