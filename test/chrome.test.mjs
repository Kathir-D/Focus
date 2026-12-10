// End-to-end test in Chromium with the real extension loaded.
// Simulates switching tabs, switching windows and minimizing, with the
// extension off (baseline: the page must notice) and on (it must not).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import puppeteer from 'puppeteer';
import { root, serveFixtures, sleep, leaveCounts } from './helpers.mjs';

const ext = join(root, 'dist', 'chrome');
// Headful: headless Chrome never hides background tabs. Playwright is not
// used because it force-enables focus emulation on every page.
let server;
let browser;
let sw;

before(async () => {
  server = await serveFixtures();
  browser = await puppeteer.launch({ headless: false, pipe: true, enableExtensions: [ext] });
  const target = await browser.waitForTarget(
    (t) => t.type() === 'service_worker' && t.url().endsWith('/background.js'),
  );
  sw = await target.worker();
});

after(async () => {
  await browser?.close();
  server?.close();
});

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
  const other2 = await (async () => {
    const t = await browser.target().createCDPSession();
    const { targetId } = await t.send('Target.createTarget', { url: 'about:blank', newWindow: true });
    const target = await browser.waitForTarget((x) => x._targetId === targetId || x.targetId?.() === targetId);
    return target.page();
  })();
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
  const page = await browser.newPage();
  await page.goto(server.url);
  await page.bringToFront();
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
  const page = await browser.newPage();
  await page.goto(server.url);
  await page.bringToFront();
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
  await page.evaluate(() => { window.counts = {}; document.body.insertAdjacentHTML('beforeend', '<input id="b">'); });
  await page.focus('#b');
  const inPage = await page.evaluate(() => window.counts);
  assert.ok(inPage.focusin >= 1 && inPage.focusout >= 1, 'in-page focus changes must still fire');
  await page.close();
});

test('detector finds no tampering, enabled or not', async () => {
  const page = await browser.newPage();
  await page.goto(server.url);
  await page.bringToFront();
  assert.deepEqual(await page.evaluate(() => window.runDetector(false)), [], 'off');
  await setEnabled(page, true);
  assert.deepEqual(await page.evaluate(() => window.runDetector(true)), [], 'on');
  await page.close();
});

test('toggle off restores real behaviour and state survives reload', async () => {
  const page = await browser.newPage();
  await page.goto(server.url);
  await page.bringToFront();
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
