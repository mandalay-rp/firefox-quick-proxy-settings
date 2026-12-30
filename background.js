import {
  onCommand,
  onInstalled,
  onMessage,
  onNotificationClicked,
  onProxyError,
  onProxySettingsChanged,
  onStartup,
} from "./lib/proxy-control.js";

browser.runtime.onInstalled.addListener(onInstalled);
browser.runtime.onStartup.addListener(onStartup);
browser.runtime.onMessage.addListener(onMessage);
browser.commands.onCommand.addListener(onCommand);
browser.proxy.settings.onChange.addListener(onProxySettingsChanged);
browser.proxy.onError.addListener(onProxyError);
browser.notifications.onClicked.addListener(onNotificationClicked);
