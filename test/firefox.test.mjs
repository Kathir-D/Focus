// End-to-end test in Firefox with the real extension installed over WebDriver
// BiDi (see prepareFirefoxExtension for the test-only hook).
// Skipped unless FIREFOX_BIN points at a Firefox binary.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import puppeteer from 'puppeteer';
import { prepareFirefoxExtension, serveFixtures, sleep, leaveCounts, iframeRoundTrip } from './helpers.mjs';

const bin = process.env.FIREFOX_BIN;
const opts = { skip: bin ? false : 'set FIREFOX_BIN to run Firefox tests' };
let server;
let browser;
let extDir;

before(async () => {
  if (!bin) return;
  extDir = prepareFirefoxExtension();
  server = await serveFixtures();
  browser = await puppeteer.launch({ browser: 'firefox', headless: !process.env.HEADED, executablePath: bin });
  await browser.installExtension(extDir);
});

after(async () => {
  await browser?.close();
  server?.close();
  if (extDir) rmSync(extDir, { recursive: true, force: true });
});

async function setEnabled(page, on) {
  await page.evaluate((h) => { location.hash = h; }, on ? 'focus-on' : 'focus-off');
  await sleep(400);
}

// Firefox's BiDi tab switching (browsingContext.create/activate) waits for a
// visibilitychange event in the tab being left, which Focus hides, so it would
// hang. The test hook switches tabs/windows through the real tabs API instead,
// which is what happens when a user clicks another tab.
let seq = 0;
async function activate(page) {
  await page.evaluate((n) => { location.hash = `activate-${n}`; }, ++seq);
  await sleep(150);
}

// The hook can't see about:blank URLs, so the other tabs load the fixture too.
async function openOthers() {
  const other = await browser.newPage();
  await other.goto(server.url);
  const win = await browser.newPage({ type: 'window' });
  await win.goto(server.url);
  return { other, win };
}

async function leaveAndReturn(page, { other, win }) {
  await activate(page);
  await sleep(300);
  await activate(other);
  await sleep(1500);
  const hiddenProbe = await page.evaluate(() => window.probe());
  const rafWhileHidden = await page.evaluate(() => window.rafMs());
  await activate(page);
  await sleep(300);
  await activate(win);
  await sleep(800);
  await activate(page);
  await sleep(400);
  await win.close();
  await other.close();
  return { hiddenProbe, rafWhileHidden };
}

test('firefox baseline: with Focus off the page sees the user leave', opts, async () => {
  const page = await browser.newPage();
  await page.goto(server.url);
  const others = await openOthers();
  await activate(page);
  await page.focus('#field');
  await page.evaluate(() => { window.counts = {}; });
  const { hiddenProbe } = await leaveAndReturn(page, others);
  const counts = leaveCounts(await page.evaluate(() => window.counts));
  console.log('firefox baseline counts', counts, hiddenProbe);
  assert.equal(hiddenProbe.hidden, true);
  assert.ok((counts.visibilitychange || 0) > 0);
  await page.close();
});

test('firefox: with Focus on the page never sees the user leave', opts, async () => {
  const page = await browser.newPage();
  await page.goto(server.url);
  const others = await openOthers();
  await activate(page);
  await setEnabled(page, true);
  await page.focus('#field');
  await page.evaluate(() => { window.counts = {}; window.frames_ = []; });
  const { hiddenProbe, rafWhileHidden } = await leaveAndReturn(page, others);
  const counts = leaveCounts(await page.evaluate(() => window.counts));
  console.log('firefox enabled counts', counts, hiddenProbe, 'rAF ms while hidden', rafWhileHidden);
  assert.deepEqual(counts, {});
  assert.deepEqual(hiddenProbe, { hidden: false, visibilityState: 'visible', hasFocus: true });
  assert.ok(rafWhileHidden < 25, `rAF must keep running while hidden (got ${rafWhileHidden} ms)`);
  await page.close();
});

test('firefox: focus moving between the page and its own iframe is not hidden', opts, async () => {
  const page = await browser.newPage();
  await page.goto(server.url);
  await activate(page);
  await setEnabled(page, true);
  assert.deepEqual(await iframeRoundTrip(page), { page: ['focusout', 'focusin'], iframe: ['focusin', 'focusout', 'focusin'] });
  await setEnabled(page, false); // an enabled tab in front blocks the next newPage()
  await page.close();
});

test('firefox: detector matches stock Firefox, enabled or not', opts, async () => {
  const page = await browser.newPage();
  await page.goto(server.url);
  // Stock Firefox already reports 42.3 (its stack format has no "at Object.toString").
  assert.deepEqual(await page.evaluate(() => window.runDetector(false)), ['42.3'], 'off');
  await setEnabled(page, true);
  assert.deepEqual(await page.evaluate(() => window.runDetector(true)), ['42.3'], 'on');
  await page.close();
});

test('firefox: toggle off restores real behaviour', opts, async () => {
  const page = await browser.newPage();
  await page.goto(server.url);
  const other = await browser.newPage();
  await other.goto(server.url);
  await activate(page);
  await setEnabled(page, true);
  await activate(other);
  await sleep(500);
  assert.equal(await page.evaluate(() => document.hidden), false);
  await setEnabled(page, false);
  assert.equal(await page.evaluate(() => document.hidden), true);
  await other.close();
  await page.close();
});
