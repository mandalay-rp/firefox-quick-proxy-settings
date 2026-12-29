import { t } from "./i18n.js";

export function summarizeProfile(profile) {
  const settings = (profile && profile.settings) || {};
  switch (settings.proxyType) {
    case "none":
      return t("summaryNone");
    case "autoDetect":
      return t("summaryAutoDetect");
    case "system":
      return t("summarySystem");
    case "manual": {
      const parts = [];
      if (settings.http) {
        parts.push(
          settings.httpProxyAll
            ? t("summaryHttpAll", [settings.http])
            : t("summaryHttp", [settings.http]),
        );
      }
      if (settings.socks) {
        parts.push(t("summarySocks", [String(settings.socksVersion || 5), settings.socks]));
      }
      return parts.join(" · ") || t("modeManual");
    }
    case "autoConfig":
      return t("summaryPac", [settings.autoConfigUrl || ""]);
    default:
      return "";
  }
}
