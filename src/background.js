// Focus — background (Chrome service worker / Firefox event page).
// Tracks which tabs are enabled, toggles on toolbar click, shows a per-tab badge.
const api = globalThis.browser ?? globalThis.chrome;
const KEY = 'enabledTabs';

async function getEnabled() {
  const data = await api.storage.session.get(KEY);
  return data[KEY] || {};
}

async function isEnabled(tabId) {
  return !!(await getEnabled())[tabId];
}

async function setEnabled(tabId, on) {
  const tabs = await getEnabled();
  if (on) tabs[tabId] = true;
  else delete tabs[tabId];
  await api.storage.session.set({ [KEY]: tabs });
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

async function toggle(tab) {
  if (!tab || tab.id === undefined || tab.id < 0) return;
  const on = !(await isEnabled(tab.id));
  await setEnabled(tab.id, on);
  await renderBadge(tab.id, on);
  try {
    // Reaches every frame of the tab that has the bridge loaded.
    await api.tabs.sendMessage(tab.id, { type: 'focus:state', enabled: on });
  } catch (_) {
    // No content script in this tab (e.g. browser pages).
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
    isEnabled(tabId).then((enabled) => sendResponse({ enabled }));
    return true; // async response
  }
  return false;
});

// Tab-specific badges can reset on navigation; re-apply them.
api.tabs.onUpdated.addListener(async (tabId, info) => {
  if (info.status === 'loading' && (await isEnabled(tabId))) renderBadge(tabId, true);
});

api.tabs.onRemoved.addListener((tabId) => {
  setEnabled(tabId, false).catch(() => {});
});
