# Focus

A Chrome and Firefox extension that keeps a tab looking visible and focused,
even after you switch tabs, switch windows or minimize. It's off by default and
works one tab at a time.

## Install

Focus isn't in the browser stores yet, so you build it and load it yourself. You
need [Git](https://git-scm.com) and [Node.js](https://nodejs.org) 22 or later.

```sh
git clone https://github.com/Kathir-D/Focus.git
cd Focus
npm run build
```

This makes two folders: `dist/chrome` and `dist/firefox`.

### Chrome, Edge, Brave and other Chromium browsers (111 or later)

1. Open `chrome://extensions`. In Edge, open `edge://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and select the `dist/chrome` folder.
4. Click the puzzle icon in the toolbar and pin **Focus**.
5. Reload the tabs that were already open.

Keep the folder, because the browser loads Focus from it each time it starts. To
use Focus in Incognito windows or on local files, open its **Details** page and
turn on **Allow in Incognito** or **Allow access to file URLs**.

### Firefox (140 or later)

To try it until Firefox closes:

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on**.
3. Select the file `dist/firefox/manifest.json`.
4. Reload the tabs that were already open.

To keep it, Firefox needs a signed add-on. Run `npm install` once, then use one of
these ways:

- **Any Firefox:** run `npm run package`. Upload the zip from `dist/artifacts`
  (not `focus-chrome.zip`) to [addons.mozilla.org](https://addons.mozilla.org/developers/)
  and choose distribution "On your own". Mozilla signs it and gives you an `.xpi`
  file. Open that file in Firefox. If the add-on ID is already taken, change it in
  `manifest.firefox.json`.
- **Firefox Developer Edition, Nightly or ESR:** set
  `xpinstall.signatures.required` to `false` in `about:config`. Run
  `npm run package`. In `about:addons`, click the gear, then **Install Add-on From
  File**, and select the same zip.

To use Focus in private windows, open `about:addons`, select Focus and set **Run in
Private Windows** to **Allow**.

### Update

```sh
git pull
npm run build
```

Then click the reload icon for Focus on the extensions page (Chrome), or load or
install it again (Firefox). Reload your open tabs.

### If it doesn't work

| What you see | What to do |
| --- | --- |
| **!** on the button | Reload the page. Browser pages and the extension stores can't be changed. |
| The shortcut does nothing | Another extension may use it. Set it at `chrome://extensions/shortcuts`, or in Firefox at `about:addons` → gear → **Manage Extension Shortcuts**. |
| **!** on every site in Firefox | Open `about:addons` → Focus → **Permissions** and allow access to all websites. |
| **!** on a local file in Chrome | Turn on **Allow access to file URLs**. |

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
- `requestAnimationFrame` keeps firing at about 60 Hz in a background tab, also on
  pages that block workers. The extension's background script keeps the time.
- Chrome's `visibility-state` performance entries show only "visible".
- The overrides look native. Members are patched on the prototypes (nothing is
  added to `document`). Source text, names, lengths, property flags, errors and
  stacks match a stock browser; a test compares all of them. New same-origin
  iframes are patched before the page can use them.

Focus also asks the browser not to unload an enabled tab to save memory.

It passes the event counters and the hidden tamper checks on
[webbrowsertools.com/test-always-active](https://webbrowsertools.com/test-always-active/)
in Chrome and Firefox.

## Limits

- The browser still slows `setTimeout` and `setInterval` in background tabs, and may
  freeze them. Only `requestAnimationFrame` is kept running. Work that needs real
  drawing also stops: video frames, `IntersectionObserver`, CSS animation events.
- A few other signs of a hidden tab stay visible: a released screen wake lock, and
  `visibilityState` in the site's own service worker.
- The on/off state reaches a page just after it starts to load. If an enabled tab
  loads or reloads while it's hidden, the page's first scripts can briefly see
  the real state.
- Hidden events are hidden from everything in the page, including other
  extensions' content scripts. Firefox's WebDriver BiDi tab switching waits for
  one of these events and hangs on an enabled tab; real tab switching is fine.
- Cross-origin iframes are covered by their own copy of the content script. They
  can't tell a move to the parent page from leaving the tab, so they may miss the
  focus events when the user comes back. Every iframe misses the first mouse-over
  event when the pointer comes in from the page around it.
- In Firefox, the window `blur` is also hidden when focus moves into one of the
  page's own iframes.
- A site that looks for Focus itself can still find it. For example, text conversion
  inside a call such as `append()` shows an extension frame in the stack.
- Reload a page that was open before an update, or its animations slow down in the
  background.
- Using this to get around exam proctoring or workplace monitoring may break
  those services' terms.

## Develop

Requires Node 22+.

```sh
npm install
npm run build          # dist/chrome and dist/firefox
npm run lint           # web-ext lint on the Firefox build
npm test               # end-to-end tests (Chrome; Firefox if FIREFOX_BIN is set)
npm run test:live      # against webbrowsertools.com (network)
npm run package        # zips in dist/artifacts
```

Tests run headless. Set `HEADED=1` to watch them; keep the screen unlocked,
because a locked screen hides every window. For Firefox tests, install a Firefox
build and point `FIREFOX_BIN` at it:

```sh
npx @puppeteer/browsers install firefox@stable
FIREFOX_BIN=/path/to/firefox npm test
```

## Layout

| Path | Role |
| --- | --- |
| `src/content/main.js` | Page-world patches, installed at `document_start` in every frame |
| `src/content/bridge.js` | Isolated-world relay of the tab's on/off state over a random event name |
| `src/background.js` | Per-tab state, toolbar toggle, badge, animation clock |
| `manifest.*.json` | Shared manifest plus Chrome/Firefox overrides, merged by `scripts/build.mjs` |
| `test/` | Puppeteer end-to-end tests. `edge.test.mjs` runs the edge cases in both browsers |
