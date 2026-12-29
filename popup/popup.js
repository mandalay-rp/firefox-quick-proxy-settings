import { localizeDocument, t } from "../lib/i18n.js";
import { activeProfile, pickContrastText } from "../lib/model.js";
import { describeStatus, renderBanners } from "../lib/status-ui.js";
import { summarizeProfile } from "../lib/summary.js";

const $profiles = document.getElementById("profiles");
const $banners = document.getElementById("banners");
const $statusLine = document.getElementById("status-line");
const $openOptions = document.getElementById("open-options");
const $clearProxy = document.getElementById("clear-proxy");

let state = null;
let status = null;
let busy = false;

localizeDocument();

async function rpc(type, payload = {}) {
  const response = await browser.runtime.sendMessage({ type, ...payload });
  if (!response) throw new Error(`No response for ${type}`);
  return response;
}

function updateFrom(payload) {
  if (!payload) return;
  if (payload.state) state = payload.state;
  if (payload.status) status = payload.status;
}

function openOnboarding() {
  browser.tabs
    .create({ url: browser.runtime.getURL("onboarding/index.html") })
    .catch((error) => console.error(error));
}

function render() {
  if (!state || !status) return;

  renderBanners($banners, describeStatus(state, status), {
    onAction: (action) => {
      if (action === "onboarding") openOnboarding();
    },
  });

  const active = status.controlledByUs ? activeProfile(state) : null;

  if (active) {
    $statusLine.textContent = t("statusActiveProfile", [active.name]);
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
      button.title = t("popupReapplyHint");
    }

    const chip = document.createElement("span");
    chip.className = "badge-chip";
    chip.textContent = profile.badge;
    chip.style.backgroundColor = profile.color;
    chip.style.color = pickContrastText(profile.color);

    const info = document.createElement("span");
    info.className = "profile-info";
    const name = document.createElement("span");
    name.className = "profile-name";
    name.textContent = profile.name;
    const summary = document.createElement("span");
    summary.className = "profile-summary";
    summary.textContent = summarizeProfile(profile);
    info.append(name, summary);

    const check = document.createElement("span");
    check.className = "profile-check";
    check.setAttribute("aria-hidden", "true");
    check.textContent = isActive ? "✓" : "";

    button.append(chip, info, check);
    button.addEventListener("click", () => handleApply(profile.id));
    li.appendChild(button);
    $profiles.appendChild(li);
  }

  $clearProxy.disabled = busy || !status.controlledByUs;
}

async function handleApply(profileId) {
  if (busy) return;
  busy = true;
  render();
  try {
    updateFrom(await rpc("apply", { profileId }));
  } catch (error) {
    console.error(error);
  } finally {
    busy = false;
    render();
  }
}

$clearProxy.addEventListener("click", async () => {
  if (busy) return;
  busy = true;
  render();
  try {
    updateFrom(await rpc("clear"));
  } catch (error) {
    console.error(error);
  } finally {
    busy = false;
    render();
  }
});

$openOptions.addEventListener("click", () => {
  browser.runtime
    .openOptionsPage()
    .then(() => window.close())
    .catch((error) => console.error(error));
});

browser.runtime.onMessage.addListener((message) => {
  if (message && message.type === "stateChanged") {
    updateFrom(message);
    render();
  }
});

(async () => {
  try {
    updateFrom(await rpc("getState"));
  } catch (error) {
    console.error(error);
  }
  render();
})();
