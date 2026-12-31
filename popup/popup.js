import { localizeDocument, t } from "../lib/i18n.js";
import { activeProfile, pickContrastText } from "../lib/model.js";
import { describeStatus, renderBanners } from "../lib/status-ui.js";
import { summarizeProfile } from "../lib/summary.js";
import { openOnboardingTab, rpc, subscribeStateChanged } from "../lib/ui-rpc.js";

const $profiles = document.getElementById("profiles");
const $banners = document.getElementById("banners");
const $statusLine = document.getElementById("status-line");
const $refreshPac = document.getElementById("refresh-pac");
const $openOptions = document.getElementById("open-options");
const $clearProxy = document.getElementById("clear-proxy");

let state = null;
let status = null;
let busy = false;
let actionError = "";

localizeDocument();

function updateFrom(payload) {
  if (!payload) return;
  if (payload.state) state = payload.state;
  if (payload.status) status = payload.status;
  actionError = "";
}

function render() {
  if (!state || !status) {
    const banners = actionError ? [{ kind: "error", text: actionError }] : [];
    renderBanners($banners, banners, {});
    $statusLine.textContent = actionError;
    $profiles.replaceChildren();
    $refreshPac.hidden = true;
    $refreshPac.disabled = true;
    $clearProxy.disabled = true;
    return;
  }

  const banners = describeStatus(state, status);
  if (actionError) banners.push({ kind: "error", text: actionError });
  renderBanners($banners, banners, {
    onAction: (action) => {
      if (action === "onboarding") openOnboardingTab();
    },
  });

  const active = status.controlledByUs ? activeProfile(state) : null;
  const activeIsPac = Boolean(
    active && active.settings && active.settings.proxyType === "autoConfig",
  );

  if (active) {
    $statusLine.textContent = t("statusActiveProfile", [active.name]);
  } else if (status.apiError) {
    $statusLine.textContent = t("statusApiError");
  } else if (status.conflict) {
    $statusLine.textContent = t("statusOtherExtension");
  } else if (status.notControllable) {
    $statusLine.textContent = t("statusLocked");
  } else {
    $statusLine.textContent = t("statusBrowserManaged");
  }

  $profiles.replaceChildren();
  for (const profile of state.profiles) {
    const li = document.createElement("li");
    const button = document.createElement("button");
    const isActive = Boolean(active && active.id === profile.id);

    button.type = "button";
    button.className = `profile${isActive ? " is-active" : ""}`;
    button.dataset.profileId = profile.id;
    button.disabled = busy;
    if (isActive) {
      button.setAttribute("aria-current", "true");
      button.title = t(
        profile.settings.proxyType === "autoConfig"
          ? "popupReapplyPacHint"
          : "popupReapplyHint",
      );
    }

    const chip = document.createElement("span");
    chip.className = "badge-chip";
    chip.textContent = profile.badge;
    chip.style.backgroundColor = profile.color;
    chip.style.color = pickContrastText(profile.color);
    chip.setAttribute("aria-hidden", "true");

    const info = document.createElement("span");
    info.className = "profile-info";
    const name = document.createElement("span");
    name.className = "profile-name";
    name.textContent = profile.name;
    const summaryText = summarizeProfile(profile);
    const summary = document.createElement("span");
    summary.className = "profile-summary";
    summary.textContent = summaryText;
    info.append(name, summary);
    button.setAttribute(
      "aria-label",
      isActive
        ? `${profile.name}: ${summaryText} (${t("optionsActiveTag")})`
        : `${profile.name}: ${summaryText}`,
    );

    const check = document.createElement("span");
    check.className = "profile-check";
    check.setAttribute("aria-hidden", "true");
    check.textContent = isActive ? "✓" : "";

    button.append(chip, info, check);
    button.addEventListener("click", () => handleApply(profile.id));
    li.appendChild(button);
    $profiles.appendChild(li);
  }

  $refreshPac.hidden = !activeIsPac;
  $refreshPac.disabled = busy || !activeIsPac;
  $refreshPac.title = t("popupRefreshPacHint");
  $clearProxy.disabled = busy || !status.controlledByUs;
}

async function handleApply(profileId) {
  if (busy) return;
  busy = true;
  actionError = "";
  render();
  try {
    updateFrom(await rpc("apply", { profileId }));
  } catch (error) {
    console.error(error);
    actionError = t("err_unknown");
  } finally {
    busy = false;
    render();
  }
}

$refreshPac.addEventListener("click", () => {
  const active = status && status.controlledByUs ? activeProfile(state) : null;
  if (!active || active.settings.proxyType !== "autoConfig") return;
  handleApply(active.id);
});

$clearProxy.addEventListener("click", async () => {
  if (busy) return;
  busy = true;
  actionError = "";
  render();
  try {
    updateFrom(await rpc("clear"));
  } catch (error) {
    console.error(error);
    actionError = t("err_unknown");
  } finally {
    busy = false;
    render();
  }
});

$openOptions.addEventListener("click", () => {
  browser.runtime
    .openOptionsPage()
    .then(() => window.close())
    .catch((error) => {
      console.error(error);
      actionError = t("err_unknown");
      render();
    });
});

// A click on an empty part of the popup dismisses a transient RPC error.
$banners.addEventListener("click", (event) => {
  if (actionError && event.target === $banners) {
    actionError = "";
    render();
  }
});

subscribeStateChanged((message) => {
  updateFrom(message);
  render();
});

(async () => {
  try {
    updateFrom(await rpc("getState"));
  } catch (error) {
    console.error(error);
    actionError = t("err_unknown");
  }
  render();
})();
