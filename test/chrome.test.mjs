// End-to-end test in Chromium with the real extension loaded.
// Simulates switching tabs, switching windows and minimizing, with the
// extension off (baseline: the page must notice) and on (it must not).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import puppeteer from 'puppeteer';
import { root, serveFixtures, sleep, leaveCounts } from './helpers.mjs';

const ext = join(root, 'dist', 'chrome');
// Playwright is not used because it force-enables focus emulation on every page.
let server;
let browser;
let sw;

before(async () => {
  server = await serveFixtures();
  browser = await puppeteer.launch({ headless: !process.env.HEADED, pipe: true, enableExtensions: [ext] });
  const target = await browser.waitForTarget(
    (t) => t.type() === 'service_worker' && t.url().endsWith('/background.js'),
  );
  sw = await target.worker();
});

after(async () => {
  await browser?.close();
  server?.close();
});

// Every page gets its own URL, because setEnabled finds the tab by URL.
let seq = 0;
async function openFixture() {
  const page = await browser.newPage();
  await page.goto(`${server.url}?${++seq}`);
  await page.bringToFront();
  return page;
}

async function setEnabled(page, on) {
  // Drive the real toggle path in the background worker.
  const url = page.url();
  const state = await sw.evaluate(async ({ url, on }) => {
    const [tab] = await chrome.tabs.query({ url });
    if ((await isEnabled(tab.id)) !== on) await toggle(tab);
    return isEnabled(tab.id);
  }, { url, on });
  assert.equal(state, on, 'background state');
  await sleep(100);
}

async function leaveAndReturn(page) {
  const cdp = await page.createCDPSession();
  const { windowId } = await cdp.send('Browser.getWindowForTarget');
  // 1. Switch to another tab and back.
  const other = await browser.newPage();
  await other.bringToFront();
  await sleep(1500);
  const hiddenProbe = await page.evaluate(() => window.probe());
  const rafWhileHidden = await page.evaluate(() => window.rafMs());
  await page.bringToFront();
  await sleep(300);
  // 2. Switch to another browser window and back.
  const t = await browser.target().createCDPSession();
  await t.send('Target.createTarget', { url: 'about:blank#other-window', newWindow: true });
  const other2 = await (await browser.waitForTarget((x) => x.url() === 'about:blank#other-window')).page();
  await other2.bringToFront();
  await sleep(800);
  await other2.close();
  await page.bringToFront();
  await sleep(300);
  // 3. Minimize and restore.
  await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'minimized' } });
  await sleep(800);
  await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
  await sleep(300);
  await other.close();
  await page.bringToFront();
  await sleep(300);
  return { hiddenProbe, rafWhileHidden };
}

test('baseline: with Focus off the page sees the user leave', async () => {
  const page = await openFixture();
  await page.focus('#field');
  await page.evaluate(() => { window.counts = {}; });
  const { hiddenProbe } = await leaveAndReturn(page);
  const counts = leaveCounts(await page.evaluate(() => window.counts));
  console.log('baseline counts', counts, hiddenProbe);
  assert.equal(hiddenProbe.hidden, true, 'tab switch should hide the page when off');
  assert.ok((counts.visibilitychange || 0) > 0, 'visibilitychange should fire when off');
  await page.close();
});

test('with Focus on the page never sees the user leave', async () => {
  const page = await openFixture();
  await setEnabled(page, true);
  await page.focus('#field');
  await page.evaluate(() => { window.counts = {}; window.frames_ = []; });
  const { hiddenProbe, rafWhileHidden } = await leaveAndReturn(page);
  const counts = leaveCounts(await page.evaluate(() => window.counts));
  console.log('enabled counts', counts, hiddenProbe, 'rAF ms while hidden', rafWhileHidden);
  assert.deepEqual(counts, {}, 'no leave events may reach the page');
  assert.deepEqual(hiddenProbe, { hidden: false, visibilityState: 'visible', hasFocus: true });
  assert.ok(rafWhileHidden < 25, `rAF must keep running while hidden (got ${rafWhileHidden} ms)`);
  // Element focus inside the page still works normally.
  // Let the OS window-focus event land before focusing inside the page.
  await page.waitForFunction(() => Object.getOwnPropertyDescriptor(Document.prototype, 'hasFocus').value.call(document));
  await sleep(500);
  await page.evaluate(() => { window.counts = {}; document.body.insertAdjacentHTML('beforeend', '<input id="b">'); });
  await page.focus('#b');
  const inPage = await page.evaluate(() => window.counts);
  assert.ok(inPage.focusin >= 1 && inPage.focusout >= 1, 'in-page focus changes must still fire');
  await page.close();
});

test('focus moving into the page\'s own iframe and back is not hidden', async () => {
  const page = await openFixture();
  await setEnabled(page, true);
  await page.click('#field');
  await page.evaluate(() => { window.counts = {}; });
  const frame = page.frames().find((f) => f !== page.mainFrame());
  await frame.click('#inner');
  await sleep(100);
  const afterLeave = await page.evaluate(() => ({ ...window.counts }));
  await page.click('#field');
  await sleep(100);
  const afterBack = await page.evaluate(() => window.counts);
  console.log('iframe focus counts', afterLeave, afterBack);
  assert.equal(afterLeave.focusout, 1, 'input blur when clicking into the iframe');
  assert.equal(afterBack.focusin, 1, 'input focus when clicking back');
  await page.close();
});

test('an animation frame requested before Focus turns on still runs while hidden', async () => {
  const page = await openFixture();
  const other = await browser.newPage();
  await other.bringToFront();
  await sleep(300);
  await page.evaluate(() => { window.frames_ = []; });
  await setEnabled(page, true);
  await sleep(500);
  const ms = await page.evaluate(() => window.rafMs());
  assert.ok(ms < 25, `rAF must resume in a hidden tab (got ${ms} ms)`);
  await other.close();
  await page.close();
});

test('detector finds no tampering, enabled or not', async () => {
  const page = await openFixture();
  assert.deepEqual(await page.evaluate(() => window.runDetector(false)), [], 'off');
  await setEnabled(page, true);
  assert.deepEqual(await page.evaluate(() => window.runDetector(true)), [], 'on');
  await page.close();
});

test('toggle off restores real behaviour and state survives reload', async () => {
  const page = await openFixture();
  await setEnabled(page, true);
  await page.reload();
  await sleep(200);
  const other = await browser.newPage();
  await other.bringToFront();
  await sleep(500);
  assert.equal(await page.evaluate(() => document.hidden), false, 'still on after reload');
  await setEnabled(page, false);
  assert.equal(await page.evaluate(() => document.hidden), true, 'off shows real state');
  await other.close();
  await page.close();
});
