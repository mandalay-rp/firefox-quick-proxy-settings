export async function rpc(type, payload = {}) {
  const response = await browser.runtime.sendMessage({ type, ...payload });
  if (!response) throw new Error(`No response for ${type}`);
  return response;
}

export function subscribeStateChanged(handler) {
  const listener = (message) => {
    if (message && message.type === "stateChanged") handler(message);
  };
  browser.runtime.onMessage.addListener(listener);
  return () => browser.runtime.onMessage.removeListener(listener);
}

export function openOnboardingTab() {
  return browser.tabs
    .create({ url: browser.runtime.getURL("onboarding/index.html") })
    .catch((error) => console.error(error));
}
