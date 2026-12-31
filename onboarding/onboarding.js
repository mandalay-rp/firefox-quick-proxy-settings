import { localizeDocument, t } from "../lib/i18n.js";
import { rpc, subscribeStateChanged } from "../lib/ui-rpc.js";

const $banner = document.getElementById("status-banner");
const $checkResult = document.getElementById("check-result");
const $openAddons = document.getElementById("open-addons");
const $checkAccess = document.getElementById("check-access");
const $openFailed = document.getElementById("open-failed");
const $openOptions = document.getElementById("open-options");

let allowed = false;
let checked = false;
let checking = false;
let rpcError = false;

localizeDocument();

function render() {
  $banner.hidden = !allowed;
  $banner.textContent = allowed ? t("onboardingGrantedBanner") : "";

  if (rpcError) {
    $checkResult.textContent = t("err_unknown");
  } else {
    $checkResult.textContent = checked
      ? t(allowed ? "onboardingResultGranted" : "onboardingResultDenied")
      : "";
  }
  $checkResult.classList.toggle("is-ok", allowed && checked && !rpcError);
  $checkResult.classList.toggle("is-error", !allowed && checked || rpcError);
}

async function checkAccess() {
  if (checking) return;
  checking = true;
  $checkAccess.disabled = true;
  try {
    const response = await rpc("checkAccess");
    allowed = Boolean(response.allowed);
    checked = true;
    rpcError = false;
    render();
  } catch (error) {
    console.error(error);
    rpcError = true;
    render();
  } finally {
    checking = false;
    $checkAccess.disabled = false;
  }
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

$checkAccess.addEventListener("click", () => {
  checkAccess();
});

$openOptions.addEventListener("click", () => {
  browser.runtime.openOptionsPage().catch((error) => {
    console.error(error);
    rpcError = true;
    render();
  });
});

// Returning from about:addons should pick up the newly granted permission
// without making the user click "Check again" manually.
window.addEventListener("focus", () => {
  checkAccess();
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") checkAccess();
});

subscribeStateChanged((message) => {
  allowed = Boolean(message.status && message.status.allowedIncognito);
  render();
});

(async () => {
  try {
    const response = await rpc("getState");
    allowed = Boolean(response.status && response.status.allowedIncognito);
  } catch (error) {
    console.error(error);
    rpcError = true;
  }
  render();
})();
