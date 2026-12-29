import { t } from "./i18n.js";

const ERROR_KEYS = {
  "pac-error": "error_pac",
  "set-failed": "error_set",
  "no-private-access": "error_no_access",
};

export function describeStatus(state, status) {
  const banners = [];
  if (!status) return banners;

  if (status.conflict) {
    banners.push({ kind: "warning", text: t("popupConflict") });
  } else if (status.notControllable) {
    banners.push({ kind: "warning", text: t("popupNotControllable") });
  }

  if (!status.allowedIncognito) {
    banners.push({
      kind: "warning",
      text: t("popupNoAccess"),
      action: "onboarding",
    });
  }

  if (status.error && status.error.code !== "no-private-access") {
    banners.push({
      kind: "error",
      text: t(ERROR_KEYS[status.error.code] || "error_unknown"),
      detail: status.error.detail || "",
    });
  }

  return banners;
}

export function renderBanners(container, banners, { onAction } = {}) {
  container.replaceChildren();
  container.hidden = banners.length === 0;

  for (const banner of banners) {
    const el = document.createElement("div");
    el.className = `banner banner-${banner.kind}`;
    el.setAttribute("role", banner.kind === "error" ? "alert" : "status");

    const text = document.createElement("div");
    text.className = "banner-text";
    const main = document.createElement("div");
    main.textContent = banner.text;
    text.appendChild(main);

    if (banner.detail) {
      const detail = document.createElement("div");
      detail.className = "banner-detail";
      detail.textContent = banner.detail;
      text.appendChild(detail);
    }
    el.appendChild(text);

    if (banner.action) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "btn btn-small";
      button.textContent =
        banner.action === "onboarding" ? t("popupNoAccessButton") : banner.action;
      button.addEventListener("click", () => {
        if (typeof onAction === "function") onAction(banner.action);
      });
      el.appendChild(button);
    }

    container.appendChild(el);
  }
}
