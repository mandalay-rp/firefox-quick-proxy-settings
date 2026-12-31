export const SCHEMA_VERSION = 1;

export const STORAGE_KEY = "state";
export const ERROR_KEY = "lastError";
export const NOTICE_KEY = "lastErrorNotice";
export const STATE_BACKUP_KEY = "stateBackup";

export const NOTIFY_ACCESS_ID = "quick-proxy-settings-access";
export const NOTIFY_ERROR_ID = "quick-proxy-settings-error";

export const PROXY_TYPES = ["none", "autoDetect", "system", "manual", "autoConfig"];

export const MAX_NAME_LENGTH = 60;
export const MAX_BADGE_LENGTH = 4;

export const ERROR_CODES = {
  PAC_ERROR: "pac-error",
  SET_FAILED: "set-failed",
  NO_PRIVATE_ACCESS: "no-private-access",
  API_UNAVAILABLE: "api-unavailable",
  PROFILE_NOT_FOUND: "profile_not_found",
  LAST_PROFILE: "last_profile",
  CONFLICT: "conflict",
  NOT_CONTROLLABLE: "not-controllable",
};

export const ERROR_MESSAGE_KEYS = {
  [ERROR_CODES.PAC_ERROR]: "error_pac",
  [ERROR_CODES.SET_FAILED]: "error_set",
  [ERROR_CODES.NO_PRIVATE_ACCESS]: "error_no_access",
  [ERROR_CODES.API_UNAVAILABLE]: "error_api",
};

export const DEFAULT_PROFILE_IDS = {
  direct: "direct",
  system: "system",
  autodetect: "autodetect",
};
