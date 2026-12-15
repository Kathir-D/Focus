// Focus — background (Chrome service worker / Firefox event page).
// Tracks which tabs are enabled, toggles on toolbar click, shows a per-tab badge.
const api = globalThis.browser ?? globalThis.chrome;
// One storage key per tab, so concurrent updates to different tabs can't race.
const key = (tabId) => `tab:${tabId}`;

async function isEnabled(tabId) {
  const k = key(tabId);
  return !!(await api.storage.session.get(k))[k];
}

async function setEnabled(tabId, on) {
  if (on) await api.storage.session.set({ [key(tabId)]: true });
  else await api.storage.session.remove(key(tabId));
}

async function renderBadge(tabId, on) {
  try {
    await api.action.setBadgeText({ tabId, text: on ? 'ON' : '' });
    await api.action.setBadgeBackgroundColor({ tabId, color: '#1a7f37' });
    await api.action.setTitle({
      tabId,
      title: on ? 'Focus: ON — this tab always looks active (click to turn off)'
        : 'Focus: OFF — click to keep this tab always active',
    });
  } catch (_) {
    // Tab closed in the meantime.
  }
}

async function renderNotRunning(tabId) {
  try {
    await api.action.setBadgeText({ tabId, text: '!' });
    await api.action.setBadgeBackgroundColor({ tabId, color: '#b35900' });
    await api.action.setTitle({ tabId, title: 'Focus is not running here yet — reload this page to start it' });
  } catch (_) {
    // Tab closed in the meantime.
  }
}

async function toggle(tab) {
  if (!tab || tab.id === undefined || tab.id < 0) return;
  const on = !(await isEnabled(tab.id));
  await setEnabled(tab.id, on);
  await renderBadge(tab.id, on);
  try {
    // Reaches every frame of the tab that has the bridge loaded.
    await api.tabs.sendMessage(tab.id, { type: 'focus:state', enabled: on });
  } catch (_) {
    // No content script: a browser page, or a tab that Chrome already had open
    // when the extension was installed or updated.
    if (on) await renderNotRunning(tab.id);
  }
}

api.action.onClicked.addListener(toggle);

api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'focus:get-state') {
    const tabId = sender.tab && sender.tab.id;
    if (tabId === undefined) {
      sendResponse({ enabled: false });
      return false;
    }
    isEnabled(tabId).then((enabled) => {
      sendResponse({ enabled });
      // Navigation resets the badge. This message proves the page is covered.
      if (enabled && sender.frameId === 0) renderBadge(tabId, true);
    });
    return true; // async response
  }
  return false;
});

api.tabs.onRemoved.addListener((tabId) => {
  setEnabled(tabId, false).catch(() => {});
});
