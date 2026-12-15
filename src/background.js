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
    await api.action.setTitle({ tabId, title: 'Focus is not running here. Reload the page. Browser pages are not supported.' });
  } catch (_) {
    // Tab closed in the meantime.
  }
}

// Two quick clicks must turn the tab on and off again, so the changes of one tab
// wait in line. Telling the page doesn't, because a busy page answers late.
const queues = new Map(); // tab id -> last change
async function toggle(tab) {
  if (!tab || tab.id === undefined || tab.id < 0) return;
  const change = (queues.get(tab.id) ?? Promise.resolve()).then(() => flip(tab));
  const settled = change.catch(() => {});
  queues.set(tab.id, settled);
  settled.then(() => { if (queues.get(tab.id) === settled) queues.delete(tab.id); });
  await tellPage(tab, await change);
}

async function flip(tab) {
  const on = !(await isEnabled(tab.id));
  await setEnabled(tab.id, on);
  await renderBadge(tab.id, on);
  // Ask the browser not to unload the tab to save memory.
  Promise.resolve(api.tabs.update(tab.id, { autoDiscardable: !on })).catch(() => {});
  return on;
}

async function tellPage(tab, on) {
  const msg = { type: 'focus:state', enabled: on };
  // Reaches every frame of the tab that has the bridge loaded.
  api.tabs.sendMessage(tab.id, msg).catch(() => {});
  try {
    // Only the top frame shows that the page itself is covered.
    await api.tabs.sendMessage(tab.id, msg, { frameId: 0 });
  } catch (_) {
    // No content script: a browser page, or a tab that Chrome already had open
    // when the extension was installed or updated.
    if (on && await isEnabled(tab.id)) await renderNotRunning(tab.id);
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

// The browser can give a tab a new id, for example when it unloads it.
api.tabs.onReplaced?.addListener(async (newId, oldId) => {
  if (!(await isEnabled(oldId))) return;
  await setEnabled(newId, true);
  await setEnabled(oldId, false);
});

// Clock for requestAnimationFrame in hidden tabs: one tick per request, at most
// 60 per second. See requestTick in content/bridge.js.
const FRAME = 1000 / 60;
api.runtime.onConnect.addListener((port) => {
  if (port.name !== 'focus:clock') return;
  let due = 0;
  port.onMessage.addListener(() => {
    const now = performance.now();
    due = Math.max(now, due + FRAME);
    setTimeout(() => {
      try {
        port.postMessage(0);
      } catch (_) {
        // The page is gone.
      }
    }, due - now);
  });
});
