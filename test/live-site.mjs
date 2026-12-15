// Manual check against https://webbrowsertools.com/test-always-active/ (needs
// network, so it's not part of `npm test`). For each browser it loads the page
// with the extension off and on, reads the page's hidden detector results
// (window.ntgrtchcks), starts the event counters, switches tabs and windows,
// and prints the counters.
//   node test/live-site.mjs chrome
//   FIREFOX_BIN=/path/to/firefox node test/live-site.mjs firefox
import { join } from 'node:path';
import { rmSync } from 'node:fs';
import puppeteer from 'puppeteer';
import { root, prepareFirefoxExtension, sleep } from './helpers.mjs';

const URL_ = 'https://webbrowsertools.com/test-always-active/';
const which = process.argv[2] || 'chrome';
const COUNTERS = ['visibilitychange.hidden', 'visibilitychange.visible', 'webkitvisibilitychange.hidden',
  'mozvisibilitychange.hidden', 'pagehide', 'mouseleave', 'focusin', 'focusout', 'focus', 'blur', 'requestAnimationFrame'];

let browser;
let extDir;
let toggle;
let activate;
if (which === 'chrome') {
  browser = await puppeteer.launch({ headless: !process.env.HEADED, pipe: true, enableExtensions: [join(root, 'dist', 'chrome')] });
  const t = await browser.waitForTarget((x) => x.type() === 'service_worker' && x.url().endsWith('/background.js'));
  const sw = await t.worker();
  toggle = async (page, on) => {
    await sw.evaluate(async ({ url, on }) => {
      const [tab] = await chrome.tabs.query({ url });
      if ((await isEnabled(tab.id)) !== on) await toggle(tab);
    }, { url: page.url(), on });
  };
  activate = async (page) => page.bringToFront();
} else {
  extDir = prepareFirefoxExtension();
  browser = await puppeteer.launch({ browser: 'firefox', headless: !process.env.HEADED, executablePath: process.env.FIREFOX_BIN });
  await browser.installExtension(extDir);
  toggle = async (page, on) => page.evaluate((h) => { location.hash = h; }, on ? 'focus-on' : 'focus-off');
  let n = 0;
  activate = async (page) => page.evaluate((k) => { location.hash = `activate-${k}`; }, ++n);
}

async function run(enabled) {
  const other = await browser.newPage();
  const win = await browser.newPage({ type: 'window' });
  // The Firefox test hook can't see about:blank URLs.
  await other.goto('https://example.com/');
  await win.goto('https://example.com/');
  const page = await browser.newPage();
  await page.goto(URL_, { waitUntil: 'load' });
  await activate(page);
  if (enabled) {
    await toggle(page, true);
    await sleep(500);
  }
  const detector = await page.evaluate(() => [...(window.ntgrtchcks || ['<missing>'])]);
  const title = await page.evaluate(() => document.title);
  await page.evaluate(() => {
    const raf = document.getElementById('requestAnimationFrame.c');
    if (raf) raf.checked = true;
    document.getElementById('start').click();
  });
  await sleep(500);
  await activate(other);
  await sleep(2000);
  const rafHidden = await page.evaluate(() => document.getElementById('requestAnimationFrame')?.textContent);
  await activate(page);
  await sleep(500);
  await activate(win);
  await sleep(1000);
  await activate(page);
  await sleep(500);
  const counters = await page.evaluate((ids) => Object.fromEntries(
    ids.map((id) => [id, document.getElementById(id)?.textContent ?? '<none>']),
  ), COUNTERS);
  console.log(JSON.stringify({ browser: which, enabled, title, detector, rafWhileHidden: rafHidden, counters }, null, 1));
  await win.close();
  await other.close();
  await page.close();
}

try {
  await run(false);
  await run(true);
} finally {
  await browser.close();
  if (extDir) rmSync(extDir, { recursive: true, force: true });
}
