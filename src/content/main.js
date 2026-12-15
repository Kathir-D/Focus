// Focus — MAIN-world patch module.
// Runs at document_start in every frame, before any page script. Installs all
// patches immediately in pass-through mode; they only start spoofing once the
// ISOLATED-world bridge says this tab is enabled.
(() => {
  'use strict';

  // ---- Natives captured before any page script can touch them -------------
  const top = window;
  const R = Reflect;
  const ObjectDefineProperty = Object.defineProperty;
  const ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
  const WeakMapCtor = WeakMap;
  const WeakSetCtor = WeakSet;
  const wmGet = WeakMap.prototype.get;
  const wmHas = WeakMap.prototype.has;
  const wmSet = WeakMap.prototype.set;
  const wsHas = WeakSet.prototype.has;
  const wsAdd = WeakSet.prototype.add;
  const strSplit = String.prototype.split;
  const strIncludes = String.prototype.includes;
  const arrFilter = Array.prototype.filter;
  const arrJoin = Array.prototype.join;
  const arrPush = Array.prototype.push;
  const MapCtor = Map;
  const mapSet = Map.prototype.set;
  const mapDelete = Map.prototype.delete;
  const mapClear = Map.prototype.clear;
  const mapGet = Map.prototype.get;
  const mapHas = Map.prototype.has;
  const mapForEach = Map.prototype.forEach;
  const mapSizeGet = Object.getOwnPropertyDescriptor(Map.prototype, 'size').get;
  const WorkerCtor = typeof Worker === 'function' ? Worker : null;
  const BlobCtor = Blob;
  const createObjectURL = URL.createObjectURL;
  const revokeObjectURL = URL.revokeObjectURL;
  const workerPostMessage = WorkerCtor ? Worker.prototype.postMessage : null;
  const mathRandom = Math.random;
  const numToString = Number.prototype.toString;
  const perfNow = Performance.prototype.now;
  const topSetTimeout = top.setTimeout;
  const topClearTimeout = top.clearTimeout;

  const fakes = new WeakMapCtor(); // fake function -> native-looking source
  const patchedRealms = new WeakSetCtor();
  const crossOriginRealms = new WeakSetCtor();
  let realms = []; // per-realm state for the rAF ticker
  let enabled = false;

  // Our own script URL prefix, so we can scrub our frames from error stacks.
  let ownOrigin = '';
  try {
    throw new Error();
  } catch (e) {
    const m = /(?:chrome|moz|safari-web)-extension:\/\/[^/\s)]+/.exec(String(e.stack));
    if (m) ownOrigin = m[0];
  }

  const scrub = (err) => {
    if (!ownOrigin || err === null || (typeof err !== 'object' && typeof err !== 'function')) return err;
    try {
      const stack = err.stack;
      if (typeof stack === 'string' && R.apply(strIncludes, stack, [ownOrigin])) {
        const lines = R.apply(strSplit, stack, ['\n']);
        const kept = R.apply(arrFilter, lines, [(l) => !R.apply(strIncludes, l, [ownOrigin])]);
        err.stack = R.apply(arrJoin, kept, ['\n']);
      }
    } catch (_) { /* stack not writable — leave it */ }
    return err;
  };

  const markNative = (fn, name) => {
    R.apply(wmSet, fakes, [fn, `function ${name}() { [native code] }`]);
    return fn;
  };

  // Build a native-looking method: correct name/length, non-constructible,
  // registered for toString spoofing, our frames scrubbed from thrown errors.
  const makeMethod = (name, length, impl) => {
    const fn = {
      [name](...args) {
        try {
          return impl(this, args);
        } catch (e) {
          throw scrub(e);
        }
      },
    }[name];
    ObjectDefineProperty(fn, 'length', { value: length, writable: false, enumerable: false, configurable: true });
    return markNative(fn, name);
  };

  const makeGetter = (prop, impl) => {
    const getter = ObjectGetOwnPropertyDescriptor({
      get [prop]() {
        try {
          return impl(this);
        } catch (e) {
          throw scrub(e);
        }
      },
    }, prop).get;
    return markNative(getter, `get ${prop}`);
  };

  const makeSetter = (prop, impl) => {
    const setter = ObjectGetOwnPropertyDescriptor({
      set [prop](v) {
        try {
          impl(this, v);
        } catch (e) {
          throw scrub(e);
        }
      },
    }, prop).set;
    return markNative(setter, `set ${prop}`);
  };

  // ---- Events we hide from the page ---------------------------------------
  const VISIBILITY_EVENTS = ['visibilitychange', 'webkitvisibilitychange', 'mozvisibilitychange'];
  const LIFECYCLE_EVENTS = ['freeze', 'resume'];
  const FOCUS_EVENTS = ['blur', 'focus', 'focusin', 'focusout'];
  const POINTER_EVENTS = [
    'mouseleave', 'mouseout', 'mouseenter', 'mouseover',
    'pointerleave', 'pointerout', 'pointerenter', 'pointerover',
  ];

  // ---- Per-realm patching ---------------------------------------------------
  // Visibility is the same for every frame in a tab, so one document is enough.
  const topDocument = document;
  const topHiddenGet = ObjectGetOwnPropertyDescriptor(Document.prototype, 'hidden').get;
  const isReallyHidden = () => R.apply(topHiddenGet, topDocument, []);

  // document.open() removes every listener from the document and its window, so
  // ours go back right after it. Adding one that is still there does nothing.
  const listeners = new WeakMapCtor(); // window -> function that adds them
  const defaultViewGet = ObjectGetOwnPropertyDescriptor(Document.prototype, 'defaultView').get;
  const listenAgain = (openedDoc) => {
    const win = R.apply(defaultViewGet, openedDoc, []);
    if (win === null) return;
    const listen = R.apply(wmGet, listeners, [win]);
    if (listen) listen();
    if (openedDoc === docRef) R.apply(addEL, docRef, [nonce, onState, true]);
  };

  const patchRealm = (win) => {
    let D;
    if (R.apply(wsHas, patchedRealms, [win]) || R.apply(wsHas, crossOriginRealms, [win])) return;
    try {
      // Throws for cross-origin realms; those get their own content script.
      D = win.Document;
      if (!D) return;
    } catch (_) {
      R.apply(wsAdd, crossOriginRealms, [win]);
      return;
    }
    R.apply(wsAdd, patchedRealms, [win]);

    const FP = win.Function.prototype;
    const DP = D.prototype;
    const EP = win.Event.prototype;
    const nativeToString = FP.toString;
    const addEventListener = win.EventTarget.prototype.addEventListener;
    const stopImmediatePropagation = EP.stopImmediatePropagation;
    const typeGet = ObjectGetOwnPropertyDescriptor(EP, 'type').get;
    const targetGet = ObjectGetOwnPropertyDescriptor(EP, 'target').get;
    const relatedTargetGet = ObjectGetOwnPropertyDescriptor(win.MouseEvent.prototype, 'relatedTarget').get;
    const focusRelatedTargetGet = ObjectGetOwnPropertyDescriptor(win.FocusEvent.prototype, 'relatedTarget').get;
    const pointerTypeGet = win.PointerEvent
      ? ObjectGetOwnPropertyDescriptor(win.PointerEvent.prototype, 'pointerType').get
      : null;
    const PointerEventCtor = win.PointerEvent;
    const MouseEventCtor = win.MouseEvent;
    const FocusEventCtor = win.FocusEvent;
    const docGet = ObjectGetOwnPropertyDescriptor(win.Window.prototype, 'document')?.get ||
      ObjectGetOwnPropertyDescriptor(win, 'document').get;
    // Read live: a script-inserted iframe gets a new document in the same window.
    const currentDoc = () => R.apply(docGet, win, []);

    // -- Function.prototype.toString -----------------------------------------
    // Must be a real function named `toString` (not a Proxy) so that
    // otherRealm.Function.prototype.toString.call(ours) still mentions it.
    const fakeToString = {
      toString() {
        if (R.apply(wmHas, fakes, [this])) return R.apply(wmGet, fakes, [this]);
        try {
          return R.apply(nativeToString, this, []);
        } catch (e) {
          throw scrub(e);
        }
      },
    }.toString;
    markNative(fakeToString, 'toString');
    const tsDesc = ObjectGetOwnPropertyDescriptor(FP, 'toString');
    ObjectDefineProperty(FP, 'toString', { ...tsDesc, value: fakeToString });

    // -- Document visibility / focus getters ---------------------------------
    const overrideGetter = (proto, prop, spoofValue) => {
      const desc = ObjectGetOwnPropertyDescriptor(proto, prop);
      if (!desc || !desc.get) return;
      const nativeGet = desc.get;
      ObjectDefineProperty(proto, prop, {
        ...desc,
        get: makeGetter(prop, (self) => {
          const real = R.apply(nativeGet, self, []); // keeps "Illegal invocation" semantics
          return enabled ? spoofValue : real;
        }),
      });
    };
    overrideGetter(DP, 'hidden', false);
    overrideGetter(DP, 'visibilityState', 'visible');
    overrideGetter(DP, 'webkitHidden', false);
    overrideGetter(DP, 'webkitVisibilityState', 'visible');
    overrideGetter(DP, 'mozHidden', false);
    overrideGetter(DP, 'mozVisibilityState', 'visible');
    overrideGetter(DP, 'wasDiscarded', false);

    const hasFocusDesc = ObjectGetOwnPropertyDescriptor(DP, 'hasFocus');
    const nativeHasFocus = hasFocusDesc.value;
    ObjectDefineProperty(DP, 'hasFocus', {
      ...hasFocusDesc,
      value: makeMethod('hasFocus', 0, (self, args) => {
        const real = R.apply(nativeHasFocus, self, args);
        return enabled ? true : real;
      }),
    });

    // -- Event suppression ----------------------------------------------------
    // Capture listeners on window registered before any page script run first
    // for every event in the frame, so stopImmediatePropagation hides it from
    // addEventListener listeners and on* handlers alike.
    let blurTimer = 0;
    let windowBlurred = false; // true between a swallowed window blur and focus
    let restoring = false; // set briefly after a swallowed window focus
    let restoreTimer = 0;

    // `isTrusted` is [LegacyUnforgeable]: an own, non-configurable property on
    // every event instance, so reading it directly can't be spoofed by the page.
    const swallow = (e) => {
      R.apply(stopImmediatePropagation, e, []);
    };
    const listenAll = (types, fn) => {
      for (let i = 0; i < types.length; i++) R.apply(addEventListener, win, [types[i], fn, true]);
    };

    const onVisibility = (e) => {
      if (!e.isTrusted) return;
      kickTicker();
      if (enabled) swallow(e);
    };

    const onLifecycle = (e) => {
      if (enabled && e.isTrusted) swallow(e);
    };

    // True while the user is anywhere in this page: the outermost same-origin
    // document has focus, or one of its iframes does.
    const pageHasFocus = () => {
      let d = currentDoc();
      try {
        d = win.top.document;
      } catch (_) { /* cross-origin top: only this frame can be checked */ }
      return R.apply(nativeHasFocus, d, []);
    };

    const onFocus = (e) => {
      if (!e.isTrusted) return;
      const doc = currentDoc();
      const type = R.apply(typeGet, e, []);
      const target = R.apply(targetGet, e, []);
      const isWindowLevel = target === win || target === doc;
      let related = null;
      try {
        if (e instanceof FocusEventCtor) related = R.apply(focusRelatedTargetGet, e, []);
      } catch (_) { /* ignore */ }

      if (type === 'blur' && isWindowLevel) {
        // Focus moving between the page and its own iframes isn't leaving, so
        // the page sees it as usual.
        // Nor is a blur hidden while the tab is off: the page saw it, so it must
        // also see the focus that follows.
        windowBlurred = enabled && !pageHasFocus();
        if (!windowBlurred) return;
        // Firefox reports no focus at all until the move is complete. Check
        // again after it, so at least the return is seen.
        R.apply(topClearTimeout, top, [blurTimer]);
        blurTimer = R.apply(topSetTimeout, top, [() => {
          if (pageHasFocus()) windowBlurred = false;
        }, 0]);
        swallow(e);
        return;
      }
      if (type === 'focus' && isWindowLevel) {
        // Back from the page's own iframe. Firefox sends this event to the
        // document and then to the window, so `restoring` covers the second.
        if (!windowBlurred && !restoring) return;
        windowBlurred = false;
        restoring = true;
        R.apply(topClearTimeout, top, [restoreTimer]);
        restoreTimer = R.apply(topSetTimeout, top, [() => { restoring = false; }, 0]);
        if (enabled) swallow(e);
        return;
      }
      if (!enabled || related !== null) return;
      // Element-level blur/focusout caused by the window losing system focus:
      // the document no longer has focus at the moment they fire.
      if (type === 'blur' || type === 'focusout') {
        if (windowBlurred || !pageHasFocus()) swallow(e);
        return;
      }
      // Element-level focus/focusin restored when the window regains focus.
      if (type === 'focus' || type === 'focusin') {
        if (restoring || windowBlurred) swallow(e);
      }
    };

    // Pointer leaving/entering the viewport (relatedTarget === null). Pointer
    // events from touch/pen are left alone since they always end this way.
    const onPointer = (e) => {
      if (!enabled || !e.isTrusted) return;
      if (PointerEventCtor && e instanceof PointerEventCtor && R.apply(pointerTypeGet, e, []) !== 'mouse') return;
      if (!(e instanceof MouseEventCtor)) return;
      if (R.apply(relatedTargetGet, e, []) === null) swallow(e);
    };

    const listen = () => {
      listenAll(VISIBILITY_EVENTS, onVisibility);
      listenAll(LIFECYCLE_EVENTS, onLifecycle);
      listenAll(FOCUS_EVENTS, onFocus);
      listenAll(POINTER_EVENTS, onPointer);
    };
    listen();
    R.apply(wmSet, listeners, [win, listen]);

    // -- requestAnimationFrame shim -------------------------------------------
    // Browsers stop rAF in hidden tabs. The page's own callback always goes to
    // the native function, and `pending` records it by native id. If the tab is
    // enabled and really hidden, the ticker cancels the native request and runs
    // the callback. Recording starts before the tab is enabled, so a frame that
    // is already waiting when Focus turns on isn't lost.
    const nativeRAF = win.requestAnimationFrame;
    const nativeCAF = win.cancelAnimationFrame;
    const reportError = typeof win.reportError === 'function' ? win.reportError : null;
    const realmPerformance = win.performance;
    const rafDesc = ObjectGetOwnPropertyDescriptor(win, 'requestAnimationFrame');
    const cafDesc = ObjectGetOwnPropertyDescriptor(win, 'cancelAnimationFrame');
    if (typeof nativeRAF === 'function' && typeof nativeCAF === 'function' && rafDesc && cafDesc) {
      const pending = new MapCtor();
      // A native frame runs everything requested before it. This marker is
      // requested ahead of those callbacks, so it empties `pending` first.
      let markerQueued = false;
      const marker = () => {
        markerQueued = false;
        R.apply(mapClear, pending, []);
      };
      // Forget removed iframes, so their windows can be freed.
      realms = R.apply(arrFilter, realms, [(r) => !r.win.closed]);
      R.apply(arrPush, realms, [{
        win,
        hasPending: () => R.apply(mapSizeGet, pending, []) > 0,
        flush: () => {
          const ts = R.apply(perfNow, realmPerformance, []);
          const ids = [];
          R.apply(mapForEach, pending, [(cb, id) => { R.apply(arrPush, ids, [id]); }]);
          for (let i = 0; i < ids.length; i++) {
            // A callback may cancel another one due in the same frame.
            if (!R.apply(mapHas, pending, [ids[i]])) continue;
            const cb = R.apply(mapGet, pending, [ids[i]]);
            R.apply(mapDelete, pending, [ids[i]]);
            R.apply(nativeCAF, win, [ids[i]]);
            try {
              R.apply(cb, undefined, [ts]);
            } catch (err) {
              if (reportError) R.apply(reportError, win, [err]);
              else R.apply(topSetTimeout, top, [() => { throw err; }, 0]);
            }
          }
        },
      }]);

      ObjectDefineProperty(win, 'requestAnimationFrame', {
        ...rafDesc,
        value: makeMethod('requestAnimationFrame', 1, (self, args) => {
          const cb = args[0];
          if (typeof cb !== 'function') return R.apply(nativeRAF, win, args);
          if (!markerQueued) {
            markerQueued = true;
            R.apply(nativeRAF, win, [marker]);
          }
          const id = R.apply(nativeRAF, win, args);
          R.apply(mapSet, pending, [id, cb]);
          kickTicker();
          return id;
        }),
      });
      ObjectDefineProperty(win, 'cancelAnimationFrame', {
        ...cafDesc,
        value: makeMethod('cancelAnimationFrame', 1, (self, args) => {
          if (args.length > 0) R.apply(mapDelete, pending, [+args[0]]);
          return R.apply(nativeCAF, win, args);
        }),
      });
    }

    // -- Child realms (same-origin iframes) -----------------------------------
    // Pages can create an iframe and read its document synchronously, before
    // any content script runs in it. Patch child realms right after every DOM
    // insertion path.
    const lengthGet = ObjectGetOwnPropertyDescriptor(win, 'length')?.get;
    const patchChildren = () => {
      let n = 0;
      try {
        n = lengthGet ? R.apply(lengthGet, win, []) : 0;
      } catch (_) {
        return;
      }
      for (let i = 0; i < n; i++) {
        try {
          patchRealm(win[i]);
        } catch (_) { /* cross-origin */ }
      }
    };

    const wrapInsertion = (proto, name) => {
      const desc = proto && ObjectGetOwnPropertyDescriptor(proto, name);
      if (!desc || typeof desc.value !== 'function') return;
      const nativeFn = desc.value;
      ObjectDefineProperty(proto, name, {
        ...desc,
        value: makeMethod(name, nativeFn.length, (self, args) => {
          const result = R.apply(nativeFn, self, args);
          patchChildren();
          return result;
        }),
      });
    };
    const wrapOpen = (name) => {
      const desc = ObjectGetOwnPropertyDescriptor(DP, name);
      const nativeFn = desc.value;
      ObjectDefineProperty(DP, name, {
        ...desc,
        value: makeMethod(name, nativeFn.length, (self, args) => {
          const result = R.apply(nativeFn, self, args);
          listenAgain(self);
          patchChildren();
          return result;
        }),
      });
    };
    const wrapSetter = (proto, prop) => {
      const desc = proto && ObjectGetOwnPropertyDescriptor(proto, prop);
      if (!desc || !desc.set) return;
      const nativeSet = desc.set;
      ObjectDefineProperty(proto, prop, {
        ...desc,
        set: makeSetter(prop, (self, v) => {
          R.apply(nativeSet, self, [v]);
          patchChildren();
        }),
      });
    };

    const NodeP = win.Node.prototype;
    const ElP = win.Element.prototype;
    const CDP = win.CharacterData && win.CharacterData.prototype;
    const DFP = win.DocumentFragment && win.DocumentFragment.prototype;
    const wrapAll = (proto, names) => {
      for (let i = 0; i < names.length; i++) wrapInsertion(proto, names[i]);
    };
    wrapAll(NodeP, ['appendChild', 'insertBefore', 'replaceChild']);
    wrapAll(ElP, ['append', 'prepend', 'replaceChildren', 'before', 'after', 'replaceWith',
      'insertAdjacentElement', 'insertAdjacentHTML', 'setHTMLUnsafe']);
    wrapAll(DP, ['append', 'prepend', 'replaceChildren']);
    wrapOpen('open');
    // These open the document first if it has finished loading.
    wrapOpen('write');
    wrapOpen('writeln');
    wrapAll(DFP, ['append', 'prepend', 'replaceChildren']);
    wrapAll(CDP, ['before', 'after', 'replaceWith']);
    wrapSetter(ElP, 'innerHTML');
    wrapSetter(ElP, 'outerHTML');
    if (win.ShadowRoot) wrapSetter(win.ShadowRoot.prototype, 'innerHTML');
    if (win.Range) wrapInsertion(win.Range.prototype, 'insertNode');

    // Realms that already exist (e.g. frames created before us) also get patched.
    patchChildren();
  };

  // ---- Unthrottled tick source for the rAF shim -----------------------------
  // Dedicated-worker timers aren't subject to background-tab throttling, so a
  // tiny blob worker gives ~60 Hz ticks. Falls back to setTimeout if the page
  // CSP blocks blob workers.
  let worker = null;
  let workerFailed = false;
  let tickerRunning = false;
  let fallbackTimer = 0;

  const anyRealmNeedsTicks = () => {
    if (!enabled || !isReallyHidden()) return false;
    for (let i = 0; i < realms.length; i++) {
      const r = realms[i];
      if (r.hasPending()) return true;
    }
    return false;
  };

  const onTick = () => {
    if (!anyRealmNeedsTicks()) {
      stopTicker();
      return;
    }
    const batch = realms; // a callback may add an iframe and replace `realms`
    for (let i = 0; i < batch.length; i++) {
      if (batch[i].hasPending()) batch[i].flush();
    }
  };

  const fallbackLoop = () => {
    fallbackTimer = R.apply(topSetTimeout, top, [() => {
      if (!tickerRunning) return;
      onTick();
      if (tickerRunning) fallbackLoop();
    }, 16]);
  };

  const startWorker = () => {
    if (worker || workerFailed) return !!worker;
    if (!WorkerCtor) {
      workerFailed = true;
      return false;
    }
    try {
      const src = 'let t=0;onmessage=e=>{clearInterval(t);t=0;if(e.data)t=setInterval(()=>postMessage(0),16)}';
      const url = R.apply(createObjectURL, URL, [new BlobCtor([src], { type: 'text/javascript' })]);
      worker = new WorkerCtor(url);
      R.apply(revokeObjectURL, URL, [url]);
      worker.onmessage = onTick;
      worker.onerror = () => {
        workerFailed = true;
        worker = null;
        if (tickerRunning) fallbackLoop();
      };
      return true;
    } catch (_) {
      workerFailed = true;
      worker = null;
      return false;
    }
  };

  const stopTicker = () => {
    if (!tickerRunning) return;
    tickerRunning = false;
    if (worker) R.apply(workerPostMessage, worker, [0]);
    R.apply(topClearTimeout, top, [fallbackTimer]);
  };

  // Called whenever something may need ticks (rAF while hidden, visibility
  // change). Checks lazily so it's cheap on visible pages.
  function kickTicker() {
    if (tickerRunning || !anyRealmNeedsTicks()) return;
    tickerRunning = true;
    if (startWorker()) R.apply(workerPostMessage, worker, [1]);
    else fallbackLoop();
  }

  // ---- Bridge handshake -----------------------------------------------------
  // Both content scripts run at document_start before page scripts, in either
  // order. Each announces itself; whoever runs second completes the handshake,
  // after which all messages use a random event name the page can't guess.
  const docRef = document;
  const addEL = EventTarget.prototype.addEventListener;
  const removeEL = EventTarget.prototype.removeEventListener;
  const dispatch = EventTarget.prototype.dispatchEvent;
  const CustomEventCtor = CustomEvent;
  const detailGet = ObjectGetOwnPropertyDescriptor(CustomEvent.prototype, 'detail').get;

  let nonce = 'focus-';
  for (let i = 0; i < 4; i++) {
    nonce += R.apply(numToString, (mathRandom() * 2 ** 52) >>> 0, [36]);
  }

  const onState = (e) => {
    // Handshake done: stop answering, so the page can't learn the channel.
    R.apply(removeEL, docRef, ['focus-ext:bridge-ready', onBridgeReady, true]);
    const d = R.apply(detailGet, e, []);
    if (d === 'on') enabled = true;
    else if (d === 'off') {
      enabled = false;
      stopTicker();
    }
    if (enabled) kickTicker();
  };
  R.apply(addEL, docRef, [nonce, onState, true]);

  const announce = () => {
    R.apply(dispatch, docRef, [new CustomEventCtor('focus-ext:main-ready', { detail: nonce })]);
  };
  const onBridgeReady = () => {
    R.apply(removeEL, docRef, ['focus-ext:bridge-ready', onBridgeReady, true]);
    announce();
  };
  R.apply(addEL, docRef, ['focus-ext:bridge-ready', onBridgeReady, true]);

  patchRealm(top);
  announce();
})();
