import { t } from "./i18n.js";

function withPassthrough(settings, base) {
  if (settings.proxyType === "none" || !settings.passthrough) return base;
  const bypass = t("summaryPassthrough", [settings.passthrough]);
  return base ? `${base} · ${bypass}` : bypass;
}

export function summarizeProfile(profile) {
  const settings = (profile && profile.settings) || {};
  switch (settings.proxyType) {
    case "none":
      return t("summaryNone");
    case "autoDetect":
      return withPassthrough(settings, t("summaryAutoDetect"));
    case "system":
      return withPassthrough(settings, t("summarySystem"));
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
      return withPassthrough(settings, parts.join(" · ") || t("modeManual"));
    }
    case "autoConfig":
      return withPassthrough(settings, t("summaryPac", [settings.autoConfigUrl || ""]));
    default:
      return "";
  }
}
