import { createServer } from 'node:http';
import { appendFileSync, cpSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = join(dirname(fileURLToPath(import.meta.url)), '..');

export function serveFixtures() {
  const server = createServer((req, res) => {
    try {
      const name = new URL(req.url, 'http://x').pathname.replace(/^\/+/, '') || 'detector.html';
      if (!/^[\w.-]+$/.test(name)) throw new Error('bad path');
      const body = readFileSync(join(root, 'test', 'fixtures', name));
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ url: `http://127.0.0.1:${server.address().port}/detector.html`, close: () => server.close() });
    });
  });
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Events a page would see when the user leaves the tab/window.
export const LEAVE_EVENTS = [
  'visibilitychange', 'webkitvisibilitychange', 'mozvisibilitychange', 'onvisibilitychange',
  'window.blur', 'window.focus', 'onblur', 'onfocus', 'element.blur', 'element.focus',
  'focusin', 'focusout', 'freeze', 'resume',
];
export const leaveCounts = (counts) => Object.fromEntries(
  Object.entries(counts).filter(([k]) => LEAVE_EVENTS.some((e) => k === e || k === `window.${e}`)),
);

// Clicks field -> iframe -> field -> iframe and returns the element focus
// events that the page and the iframe each saw.
export async function iframeRoundTrip(page) {
  const main = page.mainFrame();
  const frame = page.frames().find((f) => f !== main);
  await main.click('#field');
  for (const f of [main, frame]) {
    await f.evaluate(() => {
      window.seen = [];
      for (const t of ['focusin', 'focusout']) document.addEventListener(t, () => window.seen.push(t));
    });
  }
  for (const [f, id] of [[frame, '#inner'], [main, '#field'], [frame, '#inner']]) {
    await f.click(id);
    await sleep(100);
  }
  const seen = (f) => f.evaluate(() => window.seen);
  return { page: (await seen(main)).slice(0, 2), iframe: await seen(frame) };
}

// Firefox automation can't open extension pages or reach the background, so
// tests run a temp copy of dist/firefox with a hook appended to background.js:
// a tab whose URL hash ends in #focus-on / #focus-off is toggled through the
// real toggle(), and #activate-<n> switches to that tab/window via the tabs
// API. Everything else is the shipped code.
export function prepareFirefoxExtension() {
  const dir = mkdtempSync(join(tmpdir(), 'focus-ff-'));
  cpSync(join(root, 'dist', 'firefox'), dir, { recursive: true });
  appendFileSync(join(dir, 'background.js'), `
// --- test hook (not shipped) ---
api.tabs.onUpdated.addListener(async (id, info, tab) => {
  if (!info.url && info.status !== 'complete') return;
  const url = tab.url || '';
  const want = url.endsWith('#focus-on') ? true : url.endsWith('#focus-off') ? false : null;
  if (want !== null && (await isEnabled(id)) !== want) await toggle(tab);
  if (/#activate-\\d+$/.test(url)) {
    await api.windows.update(tab.windowId, { focused: true });
    await api.tabs.update(id, { active: true });
  }
});
`);
  return dir;
}
