import { localizeDocument, t } from "../lib/i18n.js";

const $banner = document.getElementById("status-banner");
const $checkResult = document.getElementById("check-result");
const $openAddons = document.getElementById("open-addons");
const $checkAccess = document.getElementById("check-access");
const $openFailed = document.getElementById("open-failed");
const $openOptions = document.getElementById("open-options");

let allowed = false;
let checked = false;

localizeDocument();

async function rpc(type, payload = {}) {
  const response = await browser.runtime.sendMessage({ type, ...payload });
  if (!response) throw new Error(`No response for ${type}`);
  return response;
}

function render() {
  $banner.hidden = !allowed;
  $banner.textContent = allowed ? t("onboardingGrantedBanner") : "";

  $checkResult.textContent = checked
    ? t(allowed ? "onboardingResultGranted" : "onboardingResultDenied")
    : "";
  $checkResult.classList.toggle("is-ok", allowed && checked);
  $checkResult.classList.toggle("is-error", !allowed && checked);
}

$openAddons.addEventListener("click", async () => {
  try {
    await browser.tabs.create({ url: "about:addons" });
    $openFailed.hidden = true;
  } catch (error) {
    console.error(error);
    $openFailed.hidden = false;
  }
});

$checkAccess.addEventListener("click", async () => {
  $checkAccess.disabled = true;
  try {
    const response = await rpc("checkAccess");
    allowed = Boolean(response.allowed);
    checked = true;
    render();
  } catch (error) {
    console.error(error);
  } finally {
    $checkAccess.disabled = false;
  }
});

$openOptions.addEventListener("click", () => {
  browser.runtime.openOptionsPage().catch((error) => console.error(error));
});

browser.runtime.onMessage.addListener((message) => {
  if (message && message.type === "stateChanged") {
    allowed = Boolean(message.status && message.status.allowedIncognito);
    render();
  }
});

(async () => {
  try {
    const response = await rpc("getState");
    allowed = Boolean(response.status && response.status.allowedIncognito);
  } catch (error) {
    console.error(error);
  }
  render();
})();
