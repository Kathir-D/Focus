// Edge cases, run in Chrome and (if FIREFOX_BIN is set) in Firefox.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import puppeteer from 'puppeteer';
import { root, launchChrome, prepareFirefoxExtension, serveFixtures, sleep } from './helpers.mjs';

let seq = 0;
const FIREFOX = process.env.FIREFOX_BIN;

// One driver per browser: launch, toggle a tab, and bring a tab to the front.
const drivers = {
  chrome: {
    async launch() {
      const browser = await launchChrome({ enableExtensions: [join(root, 'dist', 'chrome')] });
      const target = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().endsWith('/background.js'));
      this.sw = await target.worker();
      return browser;
    },
    stock: () => launchChrome(),
    async setEnabled(page, on) {
      await this.sw.evaluate(async ({ url, on }) => {
        const [tab] = await chrome.tabs.query({ url });
        if ((await isEnabled(tab.id)) !== on) await toggle(tab);
      }, { url: page.url(), on });
      await sleep(150);
    },
    activate: (page) => page.bringToFront(),
  },
  firefox: {
    async launch() {
      this.dir = prepareFirefoxExtension();
      const browser = await this.stock();
      await browser.installExtension(this.dir);
      return browser;
    },
    stock: () => puppeteer.launch({ browser: 'firefox', headless: !process.env.HEADED, executablePath: FIREFOX }),
    async setEnabled(page, on) {
      await page.evaluate((h) => { location.hash = h; }, on ? 'focus-on' : 'focus-off');
      await sleep(400);
    },
    async activate(page) {
      await page.evaluate((n) => { location.hash = `activate-${n}`; }, ++seq);
      await sleep(150);
    },
    cleanup() { rmSync(this.dir, { recursive: true, force: true }); },
  },
};

for (const [name, driver] of Object.entries(drivers)) {
  const skip = name === 'firefox' && !FIREFOX ? 'set FIREFOX_BIN to run Firefox tests' : false;
  describe(`${name} edge cases`, { skip }, () => {
    let server;
    let browser;
    let other; // stays open and hides the tab under test

    before(async () => {
      server = await serveFixtures();
      browser = await driver.launch();
      other = await browser.newPage();
      await other.goto(server.url);
    });
    after(async () => {
      await browser?.close();
      server?.close();
      driver.cleanup?.();
    });

    const openPage = async (path = '/edge.html') => {
      const page = await browser.newPage();
      await page.goto(`${server.base}${path}?${++seq}`);
      await driver.activate(page);
      return page;
    };
    const hide = async () => {
      await driver.activate(other);
      await sleep(500);
    };
    // An enabled tab, in the background.
    const openHidden = async (path) => {
      const page = await openPage(path);
      await driver.setEnabled(page, true);
      await hide();
      return page;
    };
    const steady = (fps) => fps > 50 && fps < 70;

    test('every way to make an iframe gives a window that looks active', async () => {
      const page = await openHidden();
      const routes = await page.evaluate(() => window.iframeRoutes());
      assert.deepEqual(Object.entries(routes).filter(([, ok]) => ok !== true), []);
      await page.close();
    });

    test('existing frames look active: own URL, empty, and cross-origin', async () => {
      const page = await openPage();
      await page.evaluate((src) => new Promise((resolve) => {
        const f = document.createElement('iframe');
        f.onload = resolve;
        f.src = src;
        document.body.append(f);
      }), `${server.otherOrigin}/edge.html`);
      await driver.setEnabled(page, true);
      await hide();
      const frames = page.frames();
      assert.ok(frames.some((f) => f.url().startsWith(server.otherOrigin)), 'has a cross-origin frame');
      for (const f of frames) {
        assert.deepEqual(await f.evaluate(() => [document.hidden, document.visibilityState, document.hasFocus()]),
          [false, 'visible', true], f.url());
      }
      await page.close();
    });

    test('animation runs at 60 Hz in every kind of frame, never faster', async () => {
      const page = await openHidden();
      await page.evaluate(() => document.body.append('insert something'));
      const rates = await page.evaluate(async () => {
        const fresh = document.createElement('iframe');
        document.body.append(fresh);
        // Two Focus scripts can reach this one: the page's and the frame's.
        const byFrame = frames[0].document.createElement('iframe');
        document.body.append(byFrame);
        const reached = Object.getOwnPropertyDescriptor(frames[0].HTMLIFrameElement.prototype, 'contentWindow').get.call(byFrame);
        if (reached !== byFrame.contentWindow) throw new Error('not the same window');
        const out = {
          page: await fps(), 'added by another frame': await fps(byFrame.contentWindow), 'own URL': await fps(frames[0]), empty: await fps(frames[1]), inserted: await fps(fresh.contentWindow),
        };
        if (window.webkitRequestAnimationFrame) out.prefixed = await fps(window, 'webkitRequestAnimationFrame');
        return out;
      });
      for (const [frame, rate] of Object.entries(rates)) assert.ok(steady(rate), `${frame}: ${rate} fps`);
      await page.close();
    });

    test('an iframe keeps working when the frame that made it is gone', async () => {
      const page = await openPage();
      await page.evaluate(async () => {
        // Frame 0 builds a box in the page, as a widget loader does.
        const w = frames[0];
        const box = w.document.createElement('div');
        document.body.append(box);
        const f = w.document.createElement('iframe');
        f.src = '/edge.html';
        const loaded = new Promise((resolve) => { f.onload = resolve; });
        box.append(f);
        const get = (p) => Object.getOwnPropertyDescriptor(w.HTMLIFrameElement.prototype, p).get.call(f);
        window.made = get('contentWindow');
        void get('contentDocument');
        await loaded;
        document.querySelector('#own').remove();
      });
      const off = await page.evaluate(() => fps(made));
      assert.ok(off > 20, `${off} fps with Focus off`);
      await driver.setEnabled(page, true);
      await hide();
      assert.equal(await page.evaluate(() => looksActive(made)), true);
      const on = await page.evaluate(() => fps(made));
      assert.ok(steady(on), `${on} fps while hidden`);
      await driver.setEnabled(page, false);
      assert.equal(await page.evaluate(() => made.document.hidden), true, 'off again');
      await page.close();
    });

    test('the old script of a frame that loaded another page changes nothing', async () => {
      const page = await openPage();
      await page.evaluate(async () => {
        const own = document.querySelector('#own');
        const box = own.contentDocument.createElement('div');
        const oldGet = Object.getOwnPropertyDescriptor(own.contentWindow.HTMLIFrameElement.prototype, 'contentWindow').get;
        const oldInsert = own.contentWindow.Node.prototype.appendChild;
        document.body.append(box);
        const load = (f, src) => new Promise((resolve) => { f.onload = resolve; f.src = src; });
        await load(own, '/detector.html?new');
        // Both of these run the old script while the nested frames are still empty.
        window.nested = [];
        for (const touch of [() => box.append('x'), (f) => oldGet.call(f)]) {
          const f = own.contentDocument.createElement('iframe');
          const loaded = load(f, '/edge.html');
          oldInsert.call(own.contentDocument.body, f);
          touch(f);
          await loaded;
          nested.push(f.contentWindow);
        }
      });
      for (const i of [0, 1]) {
        const rate = await page.evaluate((n) => fps(nested[n]), i);
        assert.ok(rate > 20, `frame ${i}: ${rate} fps with Focus off`);
      }
      await driver.setEnabled(page, true);
      await hide();
      for (const i of [0, 1]) {
        assert.equal(await page.evaluate((n) => looksActive(nested[n]), i), true, `frame ${i}`);
        const rate = await page.evaluate((n) => fps(nested[n]), i);
        assert.ok(steady(rate), `frame ${i}: ${rate} fps while hidden`);
      }
      await driver.setEnabled(page, false);
      await page.close();
    });

    test('animation runs when the page blocks workers and blob URLs', async () => {
      const page = await openHidden('/csp');
      const rate = await page.evaluate(async () => {
        const start = window.frames_.length = 0;
        const t = performance.now();
        await new Promise((r) => { setTimeout(r, 1000); });
        return (window.frames_.length - start) / ((performance.now() - t) / 1000);
      });
      assert.ok(steady(rate), `${rate} fps`);
      await page.close();
    });

    test('animation callbacks keep their rules while hidden', async () => {
      const page = await openHidden();
      const got = await page.evaluate(() => window.frameRules());
      assert.deepEqual(got.order, ['first', 'promise', 'second', 'third']);
      assert.deepEqual(got.events, [true], 'window.event must not show our tick');
      assert.equal(got.timestamp, true);
      assert.doesNotMatch(got.stack, /-extension:|anonymous code/);
      assert.equal(got.reported.length, 1);
      assert.match(got.reported[0], /from a callback/);
      await page.close();
    });

    test('a busy page does not collect a backlog of frames', async () => {
      const page = await openHidden();
      // A callback that can't be called must not stop the others.
      await page.evaluate(() => {
        const { proxy, revoke } = Proxy.revocable(() => {}, {});
        revoke();
        requestAnimationFrame(proxy);
      });
      const extra = await page.evaluate(() => new Promise((resolve) => {
        const start = performance.now();
        let n = 0;
        // 50 ms of work per frame for 1.5 s, then count the frames of one second.
        const loop = () => {
          const t = performance.now() - start;
          if (t > 2500) return resolve(n);
          if (t > 1500) n++;
          else while (performance.now() - start < t + 50);
          requestAnimationFrame(loop);
        };
        requestAnimationFrame(loop);
      }));
      assert.ok(steady(extra), `${extra} fps after the busy time`);
      await page.close();
    });

    test('an iframe that loads another page drops its old callbacks', async () => {
      const page = await openHidden();
      const old = await page.evaluate(async () => {
        const f = document.createElement('iframe');
        document.body.append(f);
        let n = 0;
        const raf = f.contentWindow.requestAnimationFrame;
        const loop = () => { n++; raf(loop); };
        raf(loop);
        await new Promise((r) => { f.onload = r; f.src = '/detector.html'; });
        n = 0;
        await fps(window, 'requestAnimationFrame', 500);
        const afterLoad = n;
        f.remove();
        return { afterLoad, page: await fps() };
      });
      assert.ok(old.afterLoad <= 1, `old callback ran ${old.afterLoad} times`);
      assert.ok(steady(old.page), `the page itself: ${old.page} fps`);
      await page.close();
    });

    test('no leave events after document.write() replaces the page', async () => {
      for (const how of ['write', 'open and write']) {
        const page = await openPage();
        await driver.setEnabled(page, true);
        await page.evaluate((how) => {
          if (how !== 'write') document.open();
          document.write(`<!doctype html><script>window.log = [];
            for (const t of ['visibilitychange', 'blur', 'focus']) window.addEventListener(t, () => log.push(t), true);
            document.addEventListener('visibilitychange', () => log.push('doc'), true);<\/script><p>new`);
          document.close();
        }, how);
        await sleep(100);
        await hide();
        assert.deepEqual(await page.evaluate(() => [window.log, document.hidden]), [[], false], how);
        await driver.activate(page);
        await sleep(300);
        await hide();
        assert.deepEqual(await page.evaluate(() => window.log), [], how);
        await page.close();
      }
    });

    test('document.write() that the browser refuses leaves the page as it is', async () => {
      const page = await openPage('/trusted');
      await driver.setEnabled(page, true);
      const got = await page.evaluate(async () => {
        const violations = [];
        document.addEventListener('securitypolicyviolation', (e) => violations.push(e.sample));
        const tries = [() => document.write('text'), () => document.write(Symbol('s')), () => document.write({ toString() { throw new Error('mine'); } })];
        const refused = tries.map((fn) => { try { fn(); return 'written'; } catch (e) { return e.name; } });
        await new Promise((r) => { setTimeout(r, 100); });
        const kept = !!document.querySelector('#field');
        const allowed = window.trustedTypes
          ? trustedTypes.createPolicy('p', { createHTML: (x) => x }).createHTML('<p id=new>') : '<p id=new>';
        document.write(allowed);
        document.close();
        return { refused, kept, written: !!document.querySelector('#new'), violations: violations.length };
      });
      const enforced = got.refused[0] !== 'written';
      assert.deepEqual(got.refused.slice(1), ['TypeError', 'Error']);
      assert.ok(enforced || name === 'firefox', 'Chrome must refuse it'); // Firefox 140 has no Trusted Types
      if (enforced) {
        assert.equal(got.kept, true);
        assert.ok(got.violations <= 1, `${got.violations} violations`);
      }
      assert.equal(got.written, true);
      await driver.setEnabled(page, false);
      await page.close();
    });

    test('the visibility timeline shows only "visible"', async () => {
      const page = await openPage();
      await driver.setEnabled(page, true);
      await page.evaluate(() => {
        window.calls = [];
        if (!window.VisibilityStateEntry) return;
        new PerformanceObserver((list) => calls.push(list.getEntries().map((e) => e.name)))
          .observe({ type: 'visibility-state', buffered: true });
      });
      await hide();
      await driver.activate(page);
      await sleep(300);
      await hide();
      const seen = await page.evaluate(() => {
        performance.mark('hidden');
        const names = (l) => l.map((e) => `${e.entryType}:${e.name}:${e.toJSON().name}`);
        return {
          type: names(performance.getEntriesByType('visibility-state')),
          all: names(performance.getEntries().filter((e) => e.entryType === 'visibility-state')),
          byName: names(performance.getEntriesByName('hidden')),
          calls: window.calls,
        };
      });
      const first = name === 'chrome' ? ['visibility-state:visible:visible'] : [];
      assert.deepEqual(seen, {
        type: first, all: first, byName: ['mark:hidden:hidden'], calls: name === 'chrome' ? [['visible']] : [],
      });
      await page.close();
    });

    test('other performance observers still work', async () => {
      const page = await openHidden();
      const got = await page.evaluate(() => new Promise((resolve) => {
        class Mine extends PerformanceObserver {}
        const o = new Mine(function cb(list, self) {
          const r = [list.getEntries().map((e) => e.name), self === o, this === o, o instanceof PerformanceObserver,
            o.constructor === Mine, Array.isArray(PerformanceObserver.supportedEntryTypes)];
          o.disconnect();
          resolve(r);
        });
        o.observe({ entryTypes: ['mark'] });
        performance.mark('a');
      }));
      assert.deepEqual(got, [['a'], true, true, true, true, true]);
      await page.close();
    });

    test('functions look native from other frames, in both directions', async () => {
      const page = await openHidden();
      for (const i of [0, 1]) assert.deepEqual(await page.evaluate((n) => window.crossRealm(frames[n]), i), [], `frame ${i}`);
      const fresh = await page.evaluate(() => {
        const f = document.createElement('iframe');
        document.body.append(f);
        return window.crossRealm(f.contentWindow);
      });
      assert.deepEqual(fresh, []);
      await page.close();
    });

    test('a page cannot watch Focus through Reflect.apply or the array iterator', async () => {
      const page = await openHidden();
      const seen = await page.evaluate(async () => {
        const calls = [];
        const { apply } = Reflect;
        const iterator = Array.prototype[Symbol.iterator];
        Reflect.apply = function (...a) { calls.push('apply'); return apply(...a); };
        Array.prototype[Symbol.iterator] = function () { calls.push('iterator'); return iterator.call(this); };
        try {
          void document.hidden;
          document.hasFocus();
          const f = document.createElement('iframe');
          document.body.append(f);
          void f.contentWindow.document.hidden;
          await new Promise((r) => { requestAnimationFrame(r); });
        } finally {
          Reflect.apply = apply;
          Array.prototype[Symbol.iterator] = iterator;
        }
        return calls;
      });
      assert.deepEqual(seen, []);
      await page.close();
    });

    test('every built-in has the same shape and errors as in a stock browser', async () => {
      const stock = await driver.stock();
      try {
        const read = (page) => page.evaluate(() => ({ ...window.snapshot(), ...window.errors() }));
        const take = async (page) => {
          await page.goto(`${server.base}/edge.html`);
          return read(page);
        };
        const want = await take(await stock.newPage());
        const page = await browser.newPage();
        const off = await take(page);
        await driver.activate(page);
        await driver.setEnabled(page, true);
        const on = await read(page);
        const diff = (got) => [...new Set([...Object.keys(want), ...Object.keys(got)])]
          .filter((k) => want[k] !== got[k]).map((k) => ({ k, want: want[k], got: got[k] }));
        assert.ok(Object.keys(want).length > 3000, 'the snapshot is complete');
        assert.deepEqual(diff(off), [], 'off');
        assert.deepEqual(diff(on), [], 'on');
        await driver.setEnabled(page, false);
        await page.close();
      } finally {
        await stock.close();
      }
    });

    test('the state survives a link, Back, and a toggle in between', async () => {
      const page = await openPage();
      // Firefox automation waits for hidden events on goto(), so use links.
      const go = async (script) => {
        await page.evaluate(`setTimeout(() => { ${script} }, 50)`);
        await sleep(1000);
      };
      await driver.setEnabled(page, true);
      const first = await page.evaluate(() => location.href);
      await go(`location.href = '/detector.html?${++seq}'`);
      assert.equal(await page.evaluate(() => location.pathname), '/detector.html');
      await hide();
      assert.equal(await page.evaluate(() => document.hidden), false, 'on after a link');
      await driver.activate(page);
      await driver.setEnabled(page, false);
      for (let i = 0; i < 9 && await page.evaluate(() => location.pathname) !== '/edge.html'; i++) await go('history.back()');
      assert.equal(await page.evaluate(() => location.href), first, 'went back');
      // In Firefox the old URL turns the tab on through the test hook.
      if (name === 'firefox') await driver.setEnabled(page, false);
      await hide();
      assert.equal(await page.evaluate(() => document.hidden), true, 'off after Back');
      await page.close();
    });

    test('only the chosen tab is changed', async () => {
      const off = await openPage();
      const on = await openPage();
      await driver.setEnabled(on, true);
      await hide();
      assert.deepEqual([await on.evaluate(() => document.hidden), await off.evaluate(() => document.hidden)], [false, true]);
      await on.close();
      await off.close();
    });

    if (name === 'chrome') {
      const inBackground = (page, fn) => driver.sw.evaluate(`(async () => { const [tab] = await chrome.tabs.query({ url: ${JSON.stringify(page.url())} }); return (${fn})(tab); })()`);

      test('a busy tab does not block the button for another tab', async () => {
        const busy = await openPage();
        const page = await openPage();
        await busy.evaluate(() => { setTimeout(() => { const end = Date.now() + 4000; while (Date.now() < end); }, 0); });
        await sleep(100);
        const waited = await driver.sw.evaluate(async (urls) => {
          const [[a], [b]] = await Promise.all(urls.map((url) => chrome.tabs.query({ url })));
          toggle(a);
          const start = performance.now();
          await toggle(b);
          return performance.now() - start;
        }, [busy.url(), page.url()]);
        assert.ok(waited < 2000, `waited ${waited} ms`);
        await page.close();
        await busy.close();
      });

      test('animation runs after Back from the cache', async () => {
        const page = await openHidden();
        assert.ok(steady(await page.evaluate(() => fps())), 'before');
        await driver.activate(page);
        await page.evaluate((url) => { window.sameDocument = true; setTimeout(() => { location.href = url; }, 20); }, `/detector.html?${++seq}`);
        await sleep(800);
        await page.evaluate(() => { setTimeout(() => history.back(), 20); });
        await sleep(800);
        assert.equal(await page.evaluate(() => window.sameDocument), true, 'the page came back from the cache');
        await hide();
        const rate = await page.evaluate(() => fps());
        assert.ok(steady(rate), `${rate} fps`);
        await page.close();
      });

      test('quick clicks are handled one after the other', async () => {
        const page = await openPage();
        assert.equal(await inBackground(page, 'async (t) => { await Promise.all([toggle(t), toggle(t)]); return isEnabled(t.id); }'), false);
        assert.equal(await inBackground(page, 'async (t) => { await Promise.all([toggle(t), toggle(t), toggle(t)]); return isEnabled(t.id); }'), true);
        assert.equal(await page.evaluate(() => document.hasFocus()), true);
        await page.close();
      });

      test('the badge follows the tab, and shows "!" on browser pages', async () => {
        const badge = (page) => inBackground(page, '(t) => chrome.action.getBadgeText({ tabId: t.id })');
        const page = await openPage();
        assert.equal(await badge(page), '');
        await driver.setEnabled(page, true);
        assert.equal(await badge(page), 'ON');
        await page.reload();
        await sleep(300);
        assert.equal(await badge(page), 'ON', 'after a reload');
        await driver.setEnabled(page, false);
        assert.equal(await badge(page), '');
        await page.goto('chrome://version');
        // Its URL is hidden from the extension, so find it as the active tab.
        const text = await driver.sw.evaluate(async () => {
          const tabs = await chrome.tabs.query({ active: true });
          const tab = tabs.find((t) => !t.url);
          await toggle(tab);
          return chrome.action.getBadgeText({ tabId: tab.id });
        });
        assert.equal(text, '!');
        await page.close();
      });

      test('an enabled tab is not unloaded, and keeps its state if it is', async () => {
        const page = await openPage();
        const auto = (p) => inBackground(p, '(t) => t.autoDiscardable');
        await driver.setEnabled(page, true);
        assert.equal(await auto(page), false);
        await driver.setEnabled(page, false);
        assert.equal(await auto(page), true);
        await driver.setEnabled(page, true);
        await hide();
        const state = await inBackground(page, 'async (t) => { const d = await chrome.tabs.discard(t.id); return isEnabled((d || t).id); }');
        assert.equal(state, true);
      });

      test('a page that used document.open() gets a toggle missed before Back', async () => {
        const page = await openPage();
        await page.evaluate(() => {
          document.open();
          document.write('<!doctype html><p>new');
          document.close();
          window.sameDocument = true;
        });
        await driver.setEnabled(page, true);
        assert.equal(await page.evaluate(() => Document.prototype.hasFocus.call(document)), true);
        await page.evaluate((url) => { setTimeout(() => { location.href = url; }, 20); }, `/detector.html?${++seq}`);
        await sleep(800);
        await driver.setEnabled(page, false);
        await page.evaluate(() => { setTimeout(() => history.back(), 20); });
        await sleep(800);
        assert.equal(await page.evaluate(() => window.sameDocument), true, 'the page came back from the cache');
        await hide();
        assert.equal(await page.evaluate(() => document.hidden), true, 'off');
        await page.close();
      });

      test('closing a tab forgets its state', async () => {
        const page = await openPage();
        await driver.setEnabled(page, true);
        const id = await inBackground(page, '(t) => t.id');
        await page.close();
        await sleep(200);
        assert.equal(await driver.sw.evaluate((n) => isEnabled(n), id), false);
      });

      // Last, because it stops the worker that the other tests use.
      test('the clock and the state survive a restart of the service worker', async () => {
        const page = await openHidden();
        await driver.sw.close();
        await sleep(2500);
        const rate = await page.evaluate(() => fps());
        assert.ok(steady(rate), `${rate} fps after the restart`);
        await page.reload();
        await sleep(500);
        assert.equal(await page.evaluate(() => document.hidden), false, 'still on');
        await page.close();
      });
    } else {
      test('installing the extension again keeps open tabs working', async () => {
        const page = await openPage();
        await driver.setEnabled(page, true);
        await browser.installExtension(driver.dir);
        await sleep(1000);
        await driver.activate(page);
        // The state is stored per session of the extension, so the tab is off.
        await driver.setEnabled(page, false);
        await driver.setEnabled(page, true);
        await page.evaluate(() => { window.log.length = 0; });
        await hide();
        assert.deepEqual(await page.evaluate(() => [document.hidden, window.log]), [false, []]);
        const rate = await page.evaluate(() => fps());
        assert.ok(steady(rate), `${rate} fps`);
        await driver.setEnabled(page, false);
        assert.equal(await page.evaluate(() => document.hidden), true, 'can still be turned off');
        await page.close();
      });
    }
  });
}
