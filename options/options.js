import { ERROR_CODES } from "../lib/constants.js";
import { localizeDocument, t } from "../lib/i18n.js";
import {
  activeProfile,
  exportProfiles,
  pickContrastText,
  validateProfileInput,
} from "../lib/model.js";
import { describeStatus, renderBanners } from "../lib/status-ui.js";
import { summarizeProfile } from "../lib/summary.js";
import { openOnboardingTab, rpc, subscribeStateChanged } from "../lib/ui-rpc.js";

const PALETTE = [
  "#0a84ff",
  "#30d158",
  "#ff9f0a",
  "#ff375f",
  "#bf5af2",
  "#64d2ff",
  "#ffd60a",
  "#8e8e93",
];

const MODE_HINT_KEYS = {
  none: "optionsModeNoneHint",
  autoDetect: "optionsModeAutoDetectHint",
  system: "optionsModeSystemHint",
  manual: "optionsModeManualHint",
  autoConfig: "optionsModeAutoConfigHint",
};

const ERROR_FOCUS = {
  name: "f-name",
  badge: "f-badge",
  color: "f-color",
  http: "f-http",
  socks: "f-socks",
  pacUrl: "f-pac",
  passthrough: "f-passthrough",
};

const $ = (id) => document.getElementById(id);

const $banners = $("banners");
const $toast = $("toast");
const $profiles = $("profiles");
const $addProfile = $("add-profile");
const $exportProfiles = $("export-profiles");
const $importProfiles = $("import-profiles");
const $importFile = $("import-file");
const $openOnboarding = $("open-onboarding");
const $editor = $("editor");
const $editorTitle = $("editor-title");
const $form = $("profile-form");
const $saveProfile = $("save-profile");
const $cancelEdit = $("cancel-edit");

const $name = $("f-name");
const $badge = $("f-badge");
const $color = $("f-color");
const $modeHint = $("mode-hint");
const $groupManual = $("group-manual");
const $groupAutoConfig = $("group-autoconfig");
const $http = $("f-http");
const $socks = $("f-socks");
const $httpAll = $("f-http-all");
const $proxyDns = $("f-proxy-dns");
const $rowPassthrough = $("row-passthrough");
const $passthrough = $("f-passthrough");
const $passthroughWarning = $("passthrough-warning");
const $pac = $("f-pac");
const $rowAutoLogin = $("row-autologin");
const $autoLogin = $("f-autologin");

let state = null;
let status = null;
let editingId = null; // null = editor closed, "new" = adding, otherwise profile id
let busy = false;
let toastTimer = null;
let focusReturn = null; // { action: "add" | "edit", profileId? } for restoring focus

localizeDocument();

function updateFrom(payload) {
  if (!payload) return;
  if (payload.state) state = payload.state;
  if (payload.status) status = payload.status;
}

function showToast(text, isError = false) {
  $toast.textContent = text;
  $toast.classList.toggle("is-error", isError);
  $toast.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    $toast.hidden = true;
  }, 4500);
}

/* ---------- rendering ---------- */

function render() {
  if (!state || !status) return;

  renderBanners($banners, describeStatus(state, status), {
    onAction: (action) => {
      if (action === "onboarding") openOnboardingTab();
    },
  });

  const active = status.controlledByUs ? activeProfile(state) : null;

  $profiles.replaceChildren();
  state.profiles.forEach((profile, index) => {
    const li = document.createElement("li");
    li.className = "profile-row";

    const chip = document.createElement("span");
    chip.className = "badge-chip";
    chip.textContent = profile.badge;
    chip.style.backgroundColor = profile.color;
    chip.style.color = pickContrastText(profile.color);

    const main = document.createElement("div");
    main.className = "profile-main";
    const nameLine = document.createElement("div");
    nameLine.className = "profile-name-line";
    const name = document.createElement("span");
    name.className = "profile-name";
    name.textContent = profile.name;
    nameLine.appendChild(name);
    if (active && active.id === profile.id) {
      const tag = document.createElement("span");
      tag.className = "active-tag";
      tag.textContent = t("optionsActiveTag");
      nameLine.appendChild(tag);
    }
    const summary = document.createElement("div");
    summary.className = "profile-summary";
    summary.textContent = summarizeProfile(profile);
    main.append(nameLine, summary);

    const actions = document.createElement("div");
    actions.className = "profile-actions";

    const up = document.createElement("button");
    up.type = "button";
    up.className = "btn btn-icon";
    up.dataset.action = "up";
    up.textContent = "↑";
    up.title = t("optionsMoveUp");
    up.setAttribute("aria-label", `${t("optionsMoveUp")}: ${profile.name}`);
    up.disabled = busy || index === 0;
    up.addEventListener("click", () => handleMove(profile.id, "up"));

    const down = document.createElement("button");
    down.type = "button";
    down.className = "btn btn-icon";
    down.dataset.action = "down";
    down.textContent = "↓";
    down.title = t("optionsMoveDown");
    down.setAttribute("aria-label", `${t("optionsMoveDown")}: ${profile.name}`);
    down.disabled = busy || index === state.profiles.length - 1;
    down.addEventListener("click", () => handleMove(profile.id, "down"));

    const isActivePac = Boolean(
      active &&
        active.id === profile.id &&
        profile.settings &&
        profile.settings.proxyType === "autoConfig",
    );
    if (isActivePac) {
      const refresh = document.createElement("button");
      refresh.type = "button";
      refresh.className = "btn";
      refresh.dataset.action = "reload-pac";
      refresh.textContent = t("popupRefreshPac");
      refresh.title = t("popupRefreshPacHint");
      refresh.setAttribute("aria-label", `${t("popupRefreshPac")}: ${profile.name}`);
      refresh.disabled = busy;
      refresh.addEventListener("click", () => handleRefreshPac(profile.id));
      actions.append(refresh);
    }

    const duplicate = document.createElement("button");
    duplicate.type = "button";
    duplicate.className = "btn";
    duplicate.dataset.action = "duplicate";
    duplicate.textContent = t("optionsDuplicate");
    duplicate.setAttribute("aria-label", `${t("optionsDuplicate")}: ${profile.name}`);
    duplicate.disabled = busy;
    duplicate.addEventListener("click", () => handleDuplicate(profile.id));

    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "btn";
    edit.dataset.action = "edit";
    edit.dataset.profileId = profile.id;
    edit.textContent = t("optionsEdit");
    edit.setAttribute("aria-label", `${t("optionsEdit")}: ${profile.name}`);
    edit.disabled = busy;
    edit.addEventListener("click", (event) => openEditorForEdit(profile.id, event.currentTarget));

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "btn btn-danger";
    remove.dataset.action = "delete";
    remove.textContent = t("optionsDelete");
    remove.setAttribute("aria-label", `${t("optionsDelete")}: ${profile.name}`);
    remove.disabled = busy || state.profiles.length <= 1;
    remove.addEventListener("click", () => handleDelete(profile.id));

    actions.append(up, down, duplicate, edit, remove);
    li.append(chip, main, actions);
    $profiles.appendChild(li);
  });

  $addProfile.disabled = busy;
  $saveProfile.disabled = busy;
  $exportProfiles.disabled = busy || !state;
  $importProfiles.disabled = busy || !state;
}

/* ---------- profile actions ---------- */

async function handleRefreshPac(id) {
  if (busy) return;
  busy = true;
  render();
  try {
    const response = await rpc("apply", { profileId: id });
    updateFrom(response);
    if (response.ok) {
      showToast(t("optionsPacReloaded"));
    } else {
      showToast(t("optionsPacReloadFailed"), true);
    }
  } catch (error) {
    console.error(error);
    showToast(t("err_unknown"), true);
  } finally {
    busy = false;
    render();
  }
}

async function handleDuplicate(id) {
  if (busy) return;
  busy = true;
  render();
  try {
    const response = await rpc("duplicateProfile", { id });
    updateFrom(response);
    if (response.ok) {
      showToast(t("optionsDuplicated"));
    } else {
      showToast(t("err_unknown"), true);
    }
  } catch (error) {
    console.error(error);
    showToast(t("err_unknown"), true);
  } finally {
    busy = false;
    render();
  }
}

function handleExport() {
  if (!state) return;
  try {
    const blob = new Blob([exportProfiles(state)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "quick-proxy-settings-profiles.json";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(t("optionsExported"));
  } catch (error) {
    console.error(error);
    showToast(t("err_unknown"), true);
  }
}

async function handleImportFile(event) {
  const file = event.target.files && event.target.files[0];
  event.target.value = "";
  if (!file || busy) return;
  if (file.size > 1024 * 1024) {
    showToast(t("optionsImportTooLarge"), true);
    return;
  }
  busy = true;
  render();
  try {
    const text = await file.text();
    const response = await rpc("importProfiles", { payload: text });
    updateFrom(response);
    if (response.ok) {
      if (response.skipped > 0) {
        showToast(
          t("optionsImportedSkipped", [
            String(response.imported),
            String(response.skipped),
          ]),
        );
      } else {
        showToast(t("optionsImported", [String(response.imported)]));
      }
    } else {
      showToast(t("optionsImportFailed"), true);
    }
  } catch (error) {
    console.error(error);
    showToast(t("err_unknown"), true);
  } finally {
    busy = false;
    render();
  }
}

async function handleMove(id, direction) {
  if (busy) return;
  busy = true;
  render();
  try {
    updateFrom(await rpc("moveProfile", { id, direction }));
  } catch (error) {
    console.error(error);
    showToast(t("err_unknown"), true);
  } finally {
    busy = false;
    render();
  }
}

async function handleDelete(id) {
  if (busy || !state) return;
  const profile = state.profiles.find((item) => item.id === id);
  if (!profile) return;
  if (!window.confirm(t("optionsDeleteConfirm", [profile.name]))) return;
  if (editingId === id) closeEditor({ restoreFocus: false });

  busy = true;
  render();
  try {
    const response = await rpc("deleteProfile", { id });
    updateFrom(response);
    if (response.ok) {
      showToast(t("optionsDeleted"));
    } else if (response.error === ERROR_CODES.LAST_PROFILE) {
      showToast(t("optionsErrorCannotDeleteLast"), true);
    } else if (response.error === ERROR_CODES.PROFILE_NOT_FOUND) {
      showToast(t("err_profile_not_found"), true);
    } else {
      showToast(t("err_unknown"), true);
    }
  } catch (error) {
    console.error(error);
    showToast(t("err_unknown"), true);
  } finally {
    busy = false;
    render();
  }
}

/* ---------- editor ---------- */

function getMode() {
  const checked = $form.querySelector('input[name="mode"]:checked');
  return checked ? checked.value : "manual";
}

function setMode(mode) {
  const input = $form.querySelector(`input[name="mode"][value="${mode}"]`);
  const target = input || $form.querySelector('input[name="mode"][value="manual"]');
  if (target) target.checked = true;
}

function getSocksVersion() {
  const checked = $form.querySelector('input[name="socksVersion"]:checked');
  return Number(checked ? checked.value : 5) === 4 ? 4 : 5;
}

function setSocksVersion(version) {
  const value = Number(version) === 4 ? "4" : "5";
  const input = $form.querySelector(`input[name="socksVersion"][value="${value}"]`);
  if (input) input.checked = true;
}

function updateSocksUI() {
  const version = getSocksVersion();
  if (version === 4) {
    $proxyDns.checked = false;
    $proxyDns.disabled = true;
  } else {
    $proxyDns.disabled = false;
  }
}

function updatePassthroughWarning() {
  const entries = $passthrough.value
    .split(/[\n,]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  $passthroughWarning.hidden = !entries.some((entry) => entry.includes("*"));
}

function updateModeUI() {
  const mode = getMode();
  const isNone = mode === "none";
  $groupManual.hidden = mode !== "manual";
  $groupAutoConfig.hidden = mode !== "autoConfig";
  $rowPassthrough.hidden = isNone;
  $rowAutoLogin.hidden = isNone;
  $modeHint.textContent = t(MODE_HINT_KEYS[mode] || "optionsModeManualHint");
  updateSocksUI();
  updatePassthroughWarning();
}

function clearErrors() {
  for (const el of $form.querySelectorAll("[data-error-for]")) {
    el.textContent = "";
  }
}

function errorText(code) {
  return t(`err_${code}`);
}

function showErrors(errors) {
  let focused = false;
  for (const [key, code] of Object.entries(errors || {})) {
    const message = errorText(code);
    const target = $form.querySelector(`[data-error-for="${CSS.escape(key)}"]`);
    if (target) {
      target.textContent = message;
    } else {
      showToast(message, true);
    }
    if (!focused && ERROR_FOCUS[key]) {
      const field = $(ERROR_FOCUS[key]);
      if (field) {
        field.focus();
        focused = true;
      }
    }
  }
}

function fillForm(draft) {
  $name.value = draft.name;
  $badge.value = draft.badge;
  $color.value = draft.color;
  $http.value = draft.http;
  $httpAll.checked = draft.httpProxyAll;
  $socks.value = draft.socks;
  setSocksVersion(draft.socksVersion);
  $proxyDns.checked = draft.proxyDNS;
  $passthrough.value = draft.passthrough;
  $pac.value = draft.pacUrl;
  $autoLogin.checked = draft.autoLogin;
  setMode(draft.mode);
  updateModeUI();
}

function emptyDraft() {
  const used = new Set((state ? state.profiles : []).map((profile) => profile.color.toLowerCase()));
  const color = PALETTE.find((item) => !used.has(item)) || PALETTE[0];
  return {
    name: "",
    badge: "",
    color,
    mode: "manual",
    http: "",
    httpProxyAll: false,
    socks: "",
    socksVersion: 5,
    proxyDNS: true,
    passthrough: "",
    pacUrl: "",
    autoLogin: false,
  };
}

function draftFromProfile(profile) {
  const settings = profile.settings || {};
  const mode = settings.proxyType || "manual";
  return {
    name: profile.name,
    badge: profile.badge,
    color: profile.color,
    mode,
    http: settings.http || "",
    httpProxyAll: Boolean(settings.httpProxyAll),
    socks: settings.socks || "",
    socksVersion: Number(settings.socksVersion) === 4 ? 4 : 5,
    proxyDNS:
      Number(settings.socksVersion) === 4
        ? false
        : settings.proxyDNS === undefined
          ? true
          : Boolean(settings.proxyDNS),
    passthrough: settings.passthrough || "",
    pacUrl: settings.autoConfigUrl || "",
    autoLogin: Boolean(settings.autoLogin),
  };
}

function showEditor(trigger) {
  if (trigger === $addProfile) {
    focusReturn = { action: "add" };
  } else if (
    trigger &&
    trigger.dataset &&
    trigger.dataset.action === "edit" &&
    trigger.dataset.profileId
  ) {
    focusReturn = { action: "edit", profileId: trigger.dataset.profileId };
  } else {
    focusReturn = null;
  }
  $editor.hidden = false;
  clearErrors();
  $editor.scrollIntoView({ behavior: "smooth", block: "nearest" });
  $name.focus();
}

function openEditorForNew() {
  if (busy || !state) return;
  editingId = "new";
  $editorTitle.textContent = t("optionsNewProfileTitle");
  fillForm(emptyDraft());
  showEditor($addProfile);
}

function openEditorForEdit(id, trigger) {
  if (busy || !state) return;
  const profile = state.profiles.find((item) => item.id === id);
  if (!profile) return;
  editingId = id;
  $editorTitle.textContent = t("optionsEditProfileTitle");
  fillForm(draftFromProfile(profile));
  showEditor(trigger || document.activeElement);
}

function closeEditor({ restoreFocus = true } = {}) {
  const target = focusReturn;
  focusReturn = null;
  editingId = null;
  $editor.hidden = true;
  $form.reset();
  clearErrors();
  if (restoreFocus && target) {
    // Wait for any following render() to rebuild the profile list before
    // looking the trigger button up again.
    setTimeout(() => {
      let el = null;
      if (target.action === "add") {
        el = $addProfile;
      } else if (target.action === "edit") {
        el = document.querySelector(
          `#profiles [data-action="edit"][data-profile-id="${CSS.escape(target.profileId)}"]`,
        );
      }
      if (el && el.isConnected && !el.disabled) el.focus();
    }, 0);
  }
}

function readForm() {
  const mode = getMode();
  const settings = { proxyType: mode };
  if (mode === "manual") {
    settings.http = $http.value;
    settings.httpProxyAll = $httpAll.checked;
    settings.socks = $socks.value;
    settings.socksVersion = getSocksVersion();
    settings.proxyDNS = $proxyDns.checked;
  } else if (mode === "autoConfig") {
    settings.autoConfigUrl = $pac.value;
  }
  if (mode !== "none") {
    settings.passthrough = $passthrough.value;
    settings.autoLogin = $autoLogin.checked;
  }
  const draft = {
    name: $name.value,
    badge: $badge.value,
    color: $color.value,
    settings,
  };
  if (editingId && editingId !== "new") draft.id = editingId;
  return draft;
}

for (const radio of $form.querySelectorAll('input[name="mode"]')) {
  radio.addEventListener("change", updateModeUI);
}
for (const radio of $form.querySelectorAll('input[name="socksVersion"]')) {
  radio.addEventListener("change", updateSocksUI);
}
$passthrough.addEventListener("input", updatePassthroughWarning);

$form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (busy || editingId === null) return;

  clearErrors();
  const draft = readForm();
  const checked = validateProfileInput(draft);
  if (!checked.ok) {
    showErrors(checked.errors);
    return;
  }

  const payload = { ...(draft.id ? { id: draft.id } : {}), ...checked.profile };

  busy = true;
  render();
  try {
    const response = await rpc("saveProfile", { profile: payload });
    updateFrom(response);
    if (!response.ok) {
      showErrors(response.errors || { _form: "unknown" });
      return;
    }
    closeEditor();
    if (response.apply && !response.apply.ok) {
      showToast(t("optionsSavedNotApplied"), true);
    } else {
      showToast(t("optionsSaved"));
    }
  } catch (error) {
    console.error(error);
    showToast(t("err_unknown"), true);
  } finally {
    busy = false;
    render();
  }
});

$cancelEdit.addEventListener("click", () => {
  closeEditor();
  render();
});

$addProfile.addEventListener("click", () => {
  openEditorForNew();
  render();
});

$exportProfiles.addEventListener("click", handleExport);
$importProfiles.addEventListener("click", () => {
  if (!busy && state) $importFile.click();
});
$importFile.addEventListener("change", handleImportFile);

$openOnboarding.addEventListener("click", openOnboardingTab);

/* ---------- external updates ---------- */

function applyExternalUpdate(payload) {
  updateFrom(payload);
  if (
    editingId &&
    editingId !== "new" &&
    state &&
    !state.profiles.some((profile) => profile.id === editingId)
  ) {
    closeEditor({ restoreFocus: false });
    showToast(t("err_profile_not_found"), true);
  }
  render();
}

subscribeStateChanged(applyExternalUpdate);

async function refreshState() {
  if (busy) return;
  try {
    const response = await rpc("getState");
    updateFrom(response);
    render();
  } catch (error) {
    console.error(error);
    showToast(t("err_unknown"), true);
  }
}

window.addEventListener("focus", () => {
  if (!busy) refreshState();
});

(async () => {
  await refreshState();
})();
