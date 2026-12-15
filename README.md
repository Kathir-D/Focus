# Focus

A Chrome and Firefox extension that keeps a tab looking visible and focused,
even after you switch tabs, switch windows or minimize. It's off by default and
works one tab at a time.

## Use

Click the toolbar button, or press <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd>,
on the tab you want to keep active. An **ON** badge marks enabled tabs. The
setting lasts through reloads and navigation in that tab until you turn it off
or close the tab.

A **!** badge means Focus isn't running on that page. Reload a tab that was open
before the install. Browser pages aren't supported.

## What the page sees while it's on

- `document.hidden` is `false`, `document.visibilityState` is `"visible"`, and
  `document.hasFocus()` is `true`. The same goes for the prefixed variants and
  `document.wasDiscarded`.
- `visibilitychange` (and the `webkit`/`moz` versions), window `blur`/`focus`,
  the `blur`/`focus`/`focusin`/`focusout` events caused by the window losing
  focus, `freeze`/`resume`, and mouse enter/leave at the viewport edge never
  reach the page. Focus moving between elements inside the page still works.
- `requestAnimationFrame` keeps firing at about 60 Hz in a background tab,
  driven by a worker timer.
- The overrides look native. Members are patched on the prototypes (nothing is
  added to `document`), `toString()` reports `[native code]`, names, lengths and
  property flags match the originals, errors keep their native shape with
  extension frames removed, and new same-origin iframes are patched as soon as
  they're inserted.

It passes the event counters and the hidden tamper checks on
[webbrowsertools.com/test-always-active](https://webbrowsertools.com/test-always-active/)
in Chrome and Firefox.

## Limits

- The browser still throttles `setTimeout`/`setInterval` in background tabs, and
  may freeze or discard them. Only `requestAnimationFrame` is kept running.
- The on/off state reaches a page just after it starts to load. If an enabled tab
  loads or reloads while it's hidden, the page's first scripts can briefly see
  the real state.
- Hidden events are hidden from everything in the page, including other
  extensions' content scripts. Firefox's WebDriver BiDi tab switching waits for
  one of these events and hangs on an enabled tab; real tab switching is fine.
- Cross-origin iframes are covered by their own copy of the content script. They
  can't tell a move to the parent page from leaving the tab, so they may miss the
  focus events when the user comes back.
- In Firefox, the window `blur` is also hidden when focus moves into one of the
  page's own iframes.
- If a page calls `document.write()` on a loaded document without
  `document.open()`, scripts in the new content can still see leave events.
- A page can still detect the overrides if it checks them with functions from a
  same-origin iframe that loaded from its own URL.
- Using this to get around exam proctoring or workplace monitoring may break
  those services' terms.

## Develop

Requires Node 20+. Firefox 140+ and Chrome 111+ are supported.

```sh
npm install
npm run build          # dist/chrome and dist/firefox
npm run lint           # web-ext lint on the Firefox build
npm test               # end-to-end tests (Chrome; Firefox if FIREFOX_BIN is set)
npm run test:live      # against webbrowsertools.com (network)
npm run package        # zips in dist/artifacts
```

Load unpacked: in Chrome open `chrome://extensions`, turn on Developer mode and
load `dist/chrome`. In Firefox open `about:debugging#/runtime/this-firefox` and
load `dist/firefox/manifest.json`.

Tests run headless. Set `HEADED=1` to watch them; keep the screen unlocked,
because a locked screen hides every window. For Firefox tests, install a Firefox build and point `FIREFOX_BIN` at it:

```sh
npx @puppeteer/browsers install firefox@stable
FIREFOX_BIN=/path/to/firefox npm test
```

## Layout

| Path | Role |
| --- | --- |
| `src/content/main.js` | Page-world patches, installed at `document_start` in every frame |
| `src/content/bridge.js` | Isolated-world relay of the tab's on/off state over a random event name |
| `src/background.js` | Per-tab state, toolbar toggle, badge |
| `manifest.*.json` | Shared manifest plus Chrome/Firefox overrides, merged by `scripts/build.mjs` |
| `test/` | Puppeteer end-to-end tests and a detector fixture page |
