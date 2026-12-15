// Focus — MAIN-world patch module.
// Runs at document_start in every frame, before any page script. Installs all
// patches immediately in pass-through mode; they only start spoofing once the
// ISOLATED-world bridge says this tab is enabled.
(() => {
  'use strict';

  // ---- Natives captured before any page script can touch them -------------
  const top = window;
  // A page can replace Reflect.apply, so it's captured too.
  const apply = Reflect.apply;
  const setPrototypeOf = Object.setPrototypeOf;
  const ProxyCtor = Proxy;
  const ObjectDefineProperty = Object.defineProperty;
  const ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
  const WeakMapCtor = WeakMap;
  const WeakSetCtor = WeakSet;
  const wmGet = WeakMap.prototype.get;
  const wmHas = WeakMap.prototype.has;
  const wmSet = WeakMap.prototype.set;
  const wsHas = WeakSet.prototype.has;
  const wsAdd = WeakSet.prototype.add;
  const isPrototypeOf = Object.prototype.isPrototypeOf;
  const bind = Function.prototype.bind;
  const strSlice = String.prototype.slice;
  const regExec = RegExp.prototype.exec;
  const strSplit = String.prototype.split;
  const strIncludes = String.prototype.includes;
  const arrFilter = Array.prototype.filter;
  const arrJoin = Array.prototype.join;
  const arrPush = Array.prototype.push;
  const MapCtor = Map;
  const mapSet = Map.prototype.set;
  const mapDelete = Map.prototype.delete;
  const mapClear = Map.prototype.clear;
  const mapHas = Map.prototype.has;
  const mapForEach = Map.prototype.forEach;
  const mapSizeGet = Object.getOwnPropertyDescriptor(Map.prototype, 'size').get;
  const mathRandom = Math.random;
  const numToString = Number.prototype.toString;
  const perfNow = Performance.prototype.now;
  const topSetTimeout = top.setTimeout;
  const topClearTimeout = top.clearTimeout;
  const topQueueMicrotask = top.queueMicrotask;
  const addEL = EventTarget.prototype.addEventListener;
  const removeEL = EventTarget.prototype.removeEventListener;
  const dispatch = EventTarget.prototype.dispatchEvent;
  const CustomEventCtor = CustomEvent;
  const detailGet = ObjectGetOwnPropertyDescriptor(CustomEvent.prototype, 'detail').get;
  const topDocumentGet = ObjectGetOwnPropertyDescriptor(top, 'document').get;

  // Not for...of: a page can replace the array iterator.
  const each = (items, fn) => {
    for (let i = 0; i < items.length; i++) fn(items[i]);
  };

  let fakes = new WeakMapCtor(); // fake function -> native-looking source
  // Realms are known by their Document constructor. A window object stays the
  // same when an iframe navigates, but the realm behind it changes.
  let patchedRealms = new WeakSetCtor(); // patched by any Focus script
  const ownRealms = new WeakSetCtor(); // patched by this one
  const crossOriginRealms = new WeakSetCtor();
  let realms = []; // per-realm state for the rAF ticker
  let enabled = false;

  // Our own script URL prefix, so we can scrub our frames from error stacks.
  // Firefox shows "<anonymous code>" for these scripts instead of the URL.
  let ownOrigin = '';
  try {
    throw new Error();
  } catch (e) {
    const m = /(?:chrome|moz|safari-web)-extension:\/\/[^/\s)]+/.exec(String(e.stack));
    if (m) ownOrigin = m[0];
  }
  const ownFrame = ownOrigin || '<anonymous code>';

  const isForeign = (line) => !apply(strIncludes, line, [ownFrame]);
  const cleanStack = (stack) => (
    apply(arrJoin, apply(arrFilter, apply(strSplit, stack, ['\n']), [isForeign]), ['\n']));
  // File, line and column of the first frame in a Firefox stack.
  const firstPlace = (stack) => apply(regExec, /^[^\n]*@([^\n]*):(\d+):(\d+)(?:\n|$)/, [stack]);

  // Removes our frames from an error that a native function threw.
  const scrub = (err, ErrorCtor) => {
    if (err === null || (typeof err !== 'object' && typeof err !== 'function')) return err;
    try {
      if (!ownOrigin) {
        // Firefox: wrapStack cleans `stack`, but the place is stored on the error.
        if (err.fileName !== ownFrame) return err;
        const place = firstPlace(err.stack);
        if (place) {
          err.fileName = place[1];
          err.lineNumber = +place[2];
          err.columnNumber = +place[3];
        }
        return err;
      }
      // A page's Error.prepareStackTrace gets the raw frames the first time
      // `stack` is read. Read it here first, with our frames left out.
      const prepareDesc = ObjectGetOwnPropertyDescriptor(ErrorCtor, 'prepareStackTrace');
      if (prepareDesc && prepareDesc.configurable && typeof prepareDesc.value === 'function') {
        const isPageSite = (site) => isForeign(`${site.getFileName()}`);
        ObjectDefineProperty(ErrorCtor, 'prepareStackTrace', {
          ...prepareDesc,
          value: (e, sites) => apply(prepareDesc.value, ErrorCtor, [e, apply(arrFilter, sites, [isPageSite])]),
        });
        try {
          void err.stack;
        } finally {
          ObjectDefineProperty(ErrorCtor, 'prepareStackTrace', prepareDesc);
        }
      }
      const stack = err.stack;
      if (typeof stack === 'string' && !isForeign(stack)) err.stack = cleanStack(stack);
    } catch (_) { /* stack not writable — leave it */ }
    return err;
  };

  // The realm being patched. New functions belong to it, as native ones do.
  let realmFunctionProto = Function.prototype;
  let realmError = Error;
  let realmToString = Function.prototype.toString;
  // `native` is the function that `fn` replaces; its text differs by browser.
  const markNative = (fn, native) => {
    setPrototypeOf(fn, realmFunctionProto);
    apply(wmSet, fakes, [fn, apply(realmToString, native, [])]);
    return fn;
  };

  // Build a native-looking method: correct name/length, non-constructible,
  // registered for toString spoofing, our frames scrubbed from thrown errors.
  const makeMethod = (native, name, length, impl) => {
    const ErrorCtor = realmError;
    const fn = {
      [name](...args) {
        try {
          return impl(this, args);
        } catch (e) {
          throw scrub(e, ErrorCtor);
        }
      },
    }[name];
    ObjectDefineProperty(fn, 'length', { value: length, writable: false, enumerable: false, configurable: true });
    return markNative(fn, native);
  };

  const makeGetter = (native, prop, impl) => {
    const ErrorCtor = realmError;
    const getter = ObjectGetOwnPropertyDescriptor({
      get [prop]() {
        try {
          return impl(this);
        } catch (e) {
          throw scrub(e, ErrorCtor);
        }
      },
    }, prop).get;
    return markNative(getter, native);
  };

  const makeSetter = (native, prop, impl) => {
    const ErrorCtor = realmError;
    const setter = ObjectGetOwnPropertyDescriptor({
      set [prop](v) {
        try {
          impl(this, v);
        } catch (e) {
          throw scrub(e, ErrorCtor);
        }
      },
    }, prop).set;
    return markNative(setter, native);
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
  const topHiddenGet = ObjectGetOwnPropertyDescriptor(Document.prototype, 'hidden').get;
  // False once this frame has loaded another page. Old elements can still call
  // this script, but `top` then means the new page, which has its own script.
  const ownDocumentProto = Document.prototype;
  const isCurrent = () => {
    try {
      return apply(isPrototypeOf, ownDocumentProto, [apply(topDocumentGet, top, [])]);
    } catch (_) {
      return false; // cross-origin
    }
  };
  const isReallyHidden = () => apply(topHiddenGet, apply(topDocumentGet, top, []), []);

  // document.open() removes every listener from the document and its window, so
  // ours go back right after it. Adding one that is still there does nothing.
  const listeners = new WeakMapCtor(); // window -> function that adds them
  const defaultViewGet = ObjectGetOwnPropertyDescriptor(Document.prototype, 'defaultView').get;
  const listenAgain = (openedDoc) => {
    const win = apply(defaultViewGet, openedDoc, []);
    if (win === null) return;
    const listen = apply(wmGet, listeners, [win]);
    if (listen) listen();
    if (win === top) listenToFocus();
  };

  const patchRealm = (win) => {
    let D;
    if (apply(wsHas, crossOriginRealms, [win])) return;
    try {
      // Throws for cross-origin realms; those get their own content script.
      D = win.Document;
      if (!D) return;
    } catch (_) {
      apply(wsAdd, crossOriginRealms, [win]);
      return;
    }
    if (apply(wsHas, patchedRealms, [D])) return;
    apply(wsAdd, patchedRealms, [D]);
    apply(wsAdd, ownRealms, [D]);

    const FP = win.Function.prototype;
    const nativeToString = FP.toString;
    const ErrorCtor = win.Error;
    realmFunctionProto = FP;
    realmToString = nativeToString;
    realmError = ErrorCtor;
    const DP = D.prototype;
    const EP = win.Event.prototype;
    const addEventListener = win.EventTarget.prototype.addEventListener;
    const stopImmediatePropagation = EP.stopImmediatePropagation;
    const typeGet = ObjectGetOwnPropertyDescriptor(EP, 'type').get;
    const targetGet = ObjectGetOwnPropertyDescriptor(EP, 'target').get;
    const relatedTargetGet = ObjectGetOwnPropertyDescriptor(win.MouseEvent.prototype, 'relatedTarget').get;
    const focusRelatedTargetGet = ObjectGetOwnPropertyDescriptor(win.FocusEvent.prototype, 'relatedTarget').get;
    const pointerTypeGet = win.PointerEvent
      ? ObjectGetOwnPropertyDescriptor(win.PointerEvent.prototype, 'pointerType').get
      : null;
    const docGet = ObjectGetOwnPropertyDescriptor(win.Window.prototype, 'document')?.get ||
      ObjectGetOwnPropertyDescriptor(win, 'document').get;
    // Read live: a script-inserted iframe gets a new document in the same window.
    const currentDoc = () => apply(docGet, win, []);

    // -- Function.prototype.toString -----------------------------------------
    // Must be a real function named `toString` (not a Proxy) so that
    // otherRealm.Function.prototype.toString.call(ours) still mentions it.
    const fakeToString = {
      toString() {
        if (apply(wmHas, fakes, [this])) return apply(wmGet, fakes, [this]);
        try {
          return apply(nativeToString, this, []);
        } catch (e) {
          throw scrub(e, ErrorCtor);
        }
      },
    }.toString;
    markNative(fakeToString, nativeToString);
    const tsDesc = ObjectGetOwnPropertyDescriptor(FP, 'toString');
    ObjectDefineProperty(FP, 'toString', { ...tsDesc, value: fakeToString });

    // -- Error stacks (Firefox) -----------------------------------------------
    // Firefox reads stacks through a getter, so leave our frames out there. This
    // also covers stacks that the page makes inside one of our callbacks.
    if (!ownOrigin) {
      const wrapStack = (proto) => {
        const desc = ObjectGetOwnPropertyDescriptor(proto, 'stack');
        if (!desc || !desc.get) return;
        ObjectDefineProperty(proto, 'stack', {
          ...desc,
          get: makeGetter(desc.get, 'stack', (self) => {
            const stack = apply(desc.get, self, []);
            return typeof stack === 'string' ? cleanStack(stack) : stack;
          }),
        });
      };
      wrapStack(ErrorCtor.prototype);
      const DEP = win.DOMException.prototype;
      wrapStack(DEP);
      each([['filename', 1], ['lineNumber', 2], ['columnNumber', 3]], (item) => {
        const desc = ObjectGetOwnPropertyDescriptor(DEP, item[0]);
        const stackDesc = ObjectGetOwnPropertyDescriptor(DEP, 'stack');
        if (!desc || !desc.get || !stackDesc) return;
        ObjectDefineProperty(DEP, item[0], {
          ...desc,
          get: makeGetter(desc.get, item[0], (self) => {
            const real = apply(desc.get, self, []);
            const place = firstPlace(apply(stackDesc.get, self, []));
            // Firefox 140 always has column 0 here.
            if (!place || real === 0) return real;
            return item[1] === 1 ? place[1] : +place[item[1]];
          }),
        });
      });
    }

    // -- Document visibility / focus getters ---------------------------------
    const overrideGetter = (proto, prop, spoofValue) => {
      const desc = ObjectGetOwnPropertyDescriptor(proto, prop);
      if (!desc || !desc.get) return;
      const nativeGet = desc.get;
      ObjectDefineProperty(proto, prop, {
        ...desc,
        get: makeGetter(nativeGet, prop, (self) => {
          const real = apply(nativeGet, self, []); // keeps "Illegal invocation" semantics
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
      value: makeMethod(nativeHasFocus, 'hasFocus', 0, (self, args) => {
        const real = apply(nativeHasFocus, self, args);
        return enabled ? true : real;
      }),
    });

    // -- Event suppression ----------------------------------------------------
    // Capture listeners on window registered before any page script run first
    // for every event in the frame, so stopImmediatePropagation hides it from
    // addEventListener listeners and on* handlers alike.
    let sawBlur = false; // the page got a window blur and waits for the focus
    let blurTimer = 0;
    let windowBlurred = false; // true between a swallowed window blur and focus
    let restoring = false; // set briefly after a swallowed window focus
    let restoreTimer = 0;

    // `isTrusted` is [LegacyUnforgeable]: an own, non-configurable property on
    // every event instance, so reading it directly can't be spoofed by the page.
    const swallow = (e) => {
      apply(stopImmediatePropagation, e, []);
    };
    const listenAll = (types, fn) => {
      for (let i = 0; i < types.length; i++) apply(addEventListener, win, [types[i], fn, true]);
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
      return apply(nativeHasFocus, d, []);
    };

    const onFocus = (e) => {
      if (!e.isTrusted) return;
      const doc = currentDoc();
      const type = apply(typeGet, e, []);
      const target = apply(targetGet, e, []);
      const isWindowLevel = target === win || target === doc;
      let related = null;
      try {
        related = apply(focusRelatedTargetGet, e, []);
      } catch (_) { /* ignore */ }

      if (type === 'blur' && isWindowLevel) {
        // Focus moving between the page and its own iframes isn't leaving, so
        // the page sees it as usual.
        // Nor is a blur hidden while the tab is off: the page saw it, so it must
        // also see the focus that follows.
        windowBlurred = enabled && !pageHasFocus();
        if (!windowBlurred) {
          sawBlur = true;
          return;
        }
        // Firefox reports no focus at all until the move is complete. Check
        // again after it, so at least the return is seen.
        apply(topClearTimeout, top, [blurTimer]);
        blurTimer = apply(topSetTimeout, top, [() => {
          if (!pageHasFocus()) return;
          windowBlurred = false;
          sawBlur = true;
        }, 0]);
        swallow(e);
        return;
      }
      if (type === 'focus' && isWindowLevel) {
        // Back from the page's own iframe. Firefox sends this event to the
        // document and then to the window, so `restoring` covers the second.
        // The top page gets a focus only after a blur that it saw. A frame can
        // also get its first focus from its parent.
        const isExpected = sawBlur || (win !== win.top && !windowBlurred && !restoring);
        apply(topClearTimeout, top, [restoreTimer]);
        restoreTimer = apply(topSetTimeout, top, [() => {
          restoring = false;
          if (isExpected) sawBlur = false;
        }, 0]);
        if (isExpected) return;
        windowBlurred = false;
        restoring = true;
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
      if (apply(strIncludes, apply(typeGet, e, []), ['pointer']) && apply(pointerTypeGet, e, []) !== 'mouse') return;
      if (apply(relatedTargetGet, e, []) === null) swallow(e);
    };

    // An empty iframe fires `load` while it's being inserted, before the
    // insertion call returns. Patch it before the page's handler runs.
    const onLoad = () => patchChildren();

    const listen = () => {
      if (!apply(isPrototypeOf, DP, [currentDoc()])) return; // another page now
      sawBlur = false; // a new document hasn't seen anything yet
      listenAll(['load'], onLoad);
      listenAll(VISIBILITY_EVENTS, onVisibility);
      listenAll(LIFECYCLE_EVENTS, onLifecycle);
      listenAll(FOCUS_EVENTS, onFocus);
      listenAll(POINTER_EVENTS, onPointer);
    };
    listen();
    apply(wmSet, listeners, [win, listen]);

    // -- requestAnimationFrame shim -------------------------------------------
    // Browsers stop rAF in hidden tabs. The page's own callback always goes to
    // the native function, and `pending` records it by native id. If the tab is
    // enabled and really hidden, the ticker cancels the native request and runs
    // the callback. Recording starts before the tab is enabled, so a frame that
    // is already waiting when Focus turns on isn't lost.
    const nativeRAF = win.requestAnimationFrame;
    const nativeCAF = win.cancelAnimationFrame;
    const realmPerformance = win.performance;
    if (typeof nativeRAF === 'function' && typeof nativeCAF === 'function') {
      const timeOrigin = realmPerformance.timeOrigin;
      const pending = new MapCtor(); // native id -> { cb, legacy, doc }
      // A native frame runs everything requested before it. This marker is
      // requested ahead of those callbacks, so it empties `pending` first.
      let markerQueued = false;
      const marker = () => {
        markerQueued = false;
        apply(mapClear, pending, []);
      };
      // False once the iframe is removed or has loaded another page.
      const isAlive = () => {
        try {
          return !win.closed && apply(isPrototypeOf, DP, [currentDoc()]);
        } catch (_) {
          return false;
        }
      };
      realms = apply(arrFilter, realms, [(r) => r.isAlive()]);
      apply(arrPush, realms, [{
        isAlive,
        hasPending: () => apply(mapSizeGet, pending, []) > 0,
        // Adds this frame's callbacks to `jobs`. A job returns the callback, or
        // null if it no longer has to run.
        collect: (jobs) => {
          const ts = apply(perfNow, realmPerformance, []);
          apply(mapForEach, pending, [(entry, id) => {
            apply(arrPush, jobs, [() => {
              // A callback may cancel another one due in the same frame.
              if (!apply(mapHas, pending, [id]) || !isAlive()) return null;
              apply(mapDelete, pending, [id]);
              // A new page in the same window drops the frames of the old one.
              if (entry.doc !== currentDoc()) return null;
              apply(nativeCAF, win, [id]);
              try {
                return apply(bind, entry.cb, [undefined, entry.legacy ? timeOrigin + ts : ts]);
              } catch (_) {
                return entry.cb; // e.g. a revoked proxy; the browser reports it
              }
            }]);
          }]);
        },
      }]);

      const wrapRequest = (name, legacy) => {
        const desc = ObjectGetOwnPropertyDescriptor(win, name);
        if (!desc || typeof desc.value !== 'function') return;
        const nativeFn = desc.value;
        ObjectDefineProperty(win, name, {
          ...desc,
          value: makeMethod(nativeFn, name, 1, (self, args) => {
            const cb = args[0];
            // Wrong receivers and arguments get the browser's own error.
            if (typeof cb !== 'function' || (self !== undefined && self !== null && self !== win)) {
              return apply(nativeFn, self, args);
            }
            if (!markerQueued) {
              markerQueued = true;
              apply(nativeRAF, win, [marker]);
            }
            const id = apply(nativeFn, win, args);
            apply(mapSet, pending, [id, { cb, legacy, doc: currentDoc() }]);
            kickTicker();
            return id;
          }),
        });
      };
      const wrapCancel = (name) => {
        const desc = ObjectGetOwnPropertyDescriptor(win, name);
        if (!desc || typeof desc.value !== 'function') return;
        const nativeFn = desc.value;
        ObjectDefineProperty(win, name, {
          ...desc,
          value: makeMethod(nativeFn, name, 1, (self, args) => {
            const result = apply(nativeFn, self, args);
            apply(mapDelete, pending, [args[0] >>> 0]);
            return result;
          }),
        });
      };
      wrapRequest('requestAnimationFrame', false);
      wrapRequest('webkitRequestAnimationFrame', true);
      wrapCancel('cancelAnimationFrame');
      wrapCancel('webkitCancelAnimationFrame');
    }

    // -- Performance timeline (Chrome) ----------------------------------------
    // Chrome logs each visibility change as a `visibility-state` entry. While
    // Focus is on, only the first one is listed, and it says "visible".
    if (win.VisibilityStateEntry) {
      const PEP = win.PerformanceEntry.prototype;
      const LP = win.PerformanceObserverEntryList.prototype;
      const PO = win.PerformanceObserver;
      const VISIBILITY = 'visibility-state';
      const entryTypeGet = ObjectGetOwnPropertyDescriptor(PEP, 'entryType').get;
      const startTimeGet = ObjectGetOwnPropertyDescriptor(PEP, 'startTime').get;
      const nameDesc = ObjectGetOwnPropertyDescriptor(PEP, 'name');
      const toJSONDesc = ObjectGetOwnPropertyDescriptor(PEP, 'toJSON');
      const filterNative = win.Array.prototype.filter;
      const isVisibility = (entry) => apply(entryTypeGet, entry, []) === VISIBILITY;
      const isShown = (entry) => !isVisibility(entry) || apply(startTimeGet, entry, []) === 0;
      const clean = (list) => (enabled ? apply(filterNative, list, [isShown]) : list);

      ObjectDefineProperty(PEP, 'name', {
        ...nameDesc,
        get: makeGetter(nameDesc.get, 'name', (self) => {
          const real = apply(nameDesc.get, self, []);
          return enabled && isVisibility(self) ? 'visible' : real;
        }),
      });
      ObjectDefineProperty(PEP, 'toJSON', {
        ...toJSONDesc,
        value: makeMethod(toJSONDesc.value, 'toJSON', 0, (self, args) => {
          const json = apply(toJSONDesc.value, self, args);
          if (enabled && isVisibility(self)) json.name = 'visible';
          return json;
        }),
      });
      const wrapList = (proto, name) => {
        const desc = ObjectGetOwnPropertyDescriptor(proto, name);
        ObjectDefineProperty(proto, name, {
          ...desc,
          value: makeMethod(desc.value, name, desc.value.length, (self, args) => {
            const list = apply(desc.value, self, args);
            // Asking by name must agree with the names that the page sees.
            if (enabled && name === 'getEntriesByName' && (args[0] === 'visible' || args[0] === 'hidden')) {
              const all = apply(getEntries[proto === LP ? 1 : 0], self, []);
              return apply(filterNative, all, [(e) => isShown(e)
                && (isVisibility(e) ? 'visible' : apply(nameDesc.get, e, [])) === args[0]
                && (args[1] === undefined || apply(entryTypeGet, e, []) === args[1])]);
            }
            return clean(list);
          }),
        });
      };
      const getEntries = [win.Performance.prototype.getEntries, LP.getEntries];
      each(['getEntries', 'getEntriesByType', 'getEntriesByName'], (name) => {
        wrapList(win.Performance.prototype, name);
        wrapList(LP, name);
      });

      // An observer for this type would still be called on each change. Give it
      // a helper observer that drops those calls. All others stay untouched.
      const callbacks = new WeakMapCtor(); // observer -> page callback
      const helpers = new WeakMapCtor(); // observer -> helper observer
      const construct = Reflect.construct;
      const method = (name) => ObjectGetOwnPropertyDescriptor(PO.prototype, name);
      const observeDesc = method('observe');
      const disconnectDesc = method('disconnect');
      const takeDesc = method('takeRecords');
      const listEntries = getEntries[1];
      const PatchedPO = new ProxyCtor(PO, {
        construct(target, args, newTarget) {
          try {
            const observer = construct(target, args, newTarget);
            apply(wmSet, callbacks, [observer, args[0]]);
            return observer;
          } catch (e) {
            throw scrub(e, ErrorCtor);
          }
        },
      });
      apply(wmSet, fakes, [PatchedPO, apply(nativeToString, PO, [])]);
      ObjectDefineProperty(PO.prototype, 'constructor', {
        ...ObjectGetOwnPropertyDescriptor(PO.prototype, 'constructor'), value: PatchedPO,
      });
      ObjectDefineProperty(win, 'PerformanceObserver', {
        ...ObjectGetOwnPropertyDescriptor(win, 'PerformanceObserver'), value: PatchedPO,
      });
      ObjectDefineProperty(PO.prototype, 'observe', {
        ...observeDesc,
        value: makeMethod(observeDesc.value, 'observe', observeDesc.value.length, (self, args) => {
          const cb = apply(wmGet, callbacks, [self]);
          const options = args[0];
          if (!cb || !options || options.type !== VISIBILITY) return apply(observeDesc.value, self, args);
          let helper = apply(wmGet, helpers, [self]);
          if (!helper) {
            helper = new PO((list, _, options) => {
              const shown = apply(filterNative, apply(listEntries, list, []), [isShown]);
              if (!enabled || shown.length > 0) apply(cb, self, [list, self, options]);
            });
            apply(wmSet, helpers, [self, helper]);
          }
          return apply(observeDesc.value, helper, args);
        }),
      });
      ObjectDefineProperty(PO.prototype, 'disconnect', {
        ...disconnectDesc,
        value: makeMethod(disconnectDesc.value, 'disconnect', 0, (self, args) => {
          const helper = apply(wmGet, helpers, [self]);
          if (helper) apply(disconnectDesc.value, helper, []);
          return apply(disconnectDesc.value, self, args);
        }),
      });
      ObjectDefineProperty(PO.prototype, 'takeRecords', {
        ...takeDesc,
        value: makeMethod(takeDesc.value, 'takeRecords', 0, (self, args) => {
          const helper = apply(wmGet, helpers, [self]);
          return clean(apply(takeDesc.value, helper || self, args));
        }),
      });
    }

    // -- Child realms (same-origin iframes) -----------------------------------
    // Pages can create an iframe and read its document synchronously, before
    // any content script runs in it. Patch child realms right after every DOM
    // insertion path.
    const lengthGet = ObjectGetOwnPropertyDescriptor(win, 'length')?.get;
    const patchChildren = () => {
      if (!isCurrent()) return;
      let n = 0;
      try {
        n = lengthGet ? apply(lengthGet, win, []) : 0;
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
        value: makeMethod(nativeFn, name, nativeFn.length, (self, args) => {
          const result = apply(nativeFn, self, args);
          patchChildren();
          return result;
        }),
      });
    };
    const readyStateGet = ObjectGetOwnPropertyDescriptor(DP, 'readyState').get;
    const { implementation } = currentDoc();
    const createHTMLDocument = win.DOMImplementation.prototype.createHTMLDocument;
    const { trustedTypes } = win;
    const isHTML = trustedTypes && trustedTypes.isHTML;
    const isTrustedHTML = (value) => !!trustedTypes && apply(isHTML, trustedTypes, [value]);
    // For `write`, `opens` is true: the document is opened first, as the browser
    // does itself, so our listeners are back before the new content runs.
    const wrapOpen = (name, opens) => {
      const desc = ObjectGetOwnPropertyDescriptor(DP, name);
      const nativeFn = desc.value;
      ObjectDefineProperty(DP, name, {
        ...desc,
        value: makeMethod(nativeFn, name, nativeFn.length, (self, args) => {
          if (opens && apply(readyStateGet, self, []) !== 'loading') {
            for (let i = 0; i < args.length; i++) {
              if (typeof args[i] !== 'string' && !isTrustedHTML(args[i])) args[i] = `${args[i]}`;
            }
            // Trusted Types can refuse the text, and then the page must stay as
            // it is. A document without a window checks it and writes nothing.
            // (Chrome then doesn't send the page its violation event.)
            if (trustedTypes) apply(nativeFn, apply(createHTMLDocument, implementation, ['']), args);
            apply(nativeFn, self, []); // opens the document and writes nothing
            listenAgain(self);
          }
          const result = apply(nativeFn, self, args);
          listenAgain(self);
          patchChildren();
          return result;
        }),
      });
    };
    // Catches what the insertion wrappers can't: shadow roots, custom element
    // callbacks, execCommand and so on.
    const wrapFrameGetter = (proto, prop) => {
      const desc = proto && ObjectGetOwnPropertyDescriptor(proto, prop);
      if (!desc || !desc.get) return;
      ObjectDefineProperty(proto, prop, {
        ...desc,
        get: makeGetter(desc.get, prop, (self) => {
          const result = apply(desc.get, self, []);
          if (result !== null) {
            try {
              patchFrame(prop === 'contentDocument' ? apply(defaultViewGet, result, []) : result);
            } catch (_) { /* cross-origin */ }
          }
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
        set: makeSetter(nativeSet, prop, (self, v) => {
          apply(nativeSet, self, [v]);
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
      'insertAdjacentElement', 'insertAdjacentHTML', 'setHTMLUnsafe', 'moveBefore']);
    wrapAll(DP, ['append', 'prepend', 'replaceChildren']);
    wrapOpen('open', false);
    wrapOpen('write', true);
    wrapOpen('writeln', true);
    wrapAll(DFP, ['append', 'prepend', 'replaceChildren']);
    wrapAll(CDP, ['before', 'after', 'replaceWith']);
    wrapSetter(ElP, 'innerHTML');
    wrapSetter(ElP, 'outerHTML');
    if (win.ShadowRoot) wrapSetter(win.ShadowRoot.prototype, 'innerHTML');
    each(['HTMLIFrameElement', 'HTMLFrameElement', 'HTMLObjectElement'], (name) => {
      const proto = win[name] && win[name].prototype;
      wrapFrameGetter(proto, 'contentWindow');
      wrapFrameGetter(proto, 'contentDocument');
    });
    if (win.Range) wrapInsertion(win.Range.prototype, 'insertNode');

    // Realms that already exist (e.g. frames created before us) also get patched.
    patchChildren();
  };

  // ---- Clock for the rAF shim ------------------------------------------------
  // The browser slows every timer in a hidden tab, workers included. It doesn't
  // slow the extension's background script, so each frame asks it for the next
  // tick. Asking one at a time keeps ticks from piling up on a busy page.
  let tickerRunning = false;
  let clockFailed = false; // no background, e.g. the extension was updated
  let tickTimer = 0;
  let waiting = false; // a tick was requested and hasn't come

  const anyRealmNeedsTicks = () => {
    if (!enabled || !isReallyHidden()) return false;
    for (let i = 0; i < realms.length; i++) {
      if (realms[i].hasPending() && realms[i].isAlive()) return true;
    }
    return false;
  };

  const requestTick = () => {
    waiting = true;
    // Also the safety net if the answer never comes.
    tickTimer = apply(topSetTimeout, top, [onTick, clockFailed ? 16 : 1000]);
    if (!clockFailed) send('tick');
  };

  const onTick = () => {
    waiting = false;
    apply(topClearTimeout, top, [tickTimer]);
    if (!anyRealmNeedsTicks()) {
      stopTicker();
      return;
    }
    const jobs = [];
    for (let i = 0; i < realms.length; i++) realms[i].collect(jobs);
    // The browser runs each callback as its own microtask, with none of our code
    // below it. So the page can't see our tick in `window.event` or our frames in
    // a stack trace, and the browser reports errors as usual. `settle` lets the
    // promises of one callback finish before the next callback.
    let next = 0;
    const queue = (fn) => apply(topQueueMicrotask, top, [fn]);
    const step = () => {
      while (next < jobs.length) {
        const cb = jobs[next++]();
        if (cb === null) continue;
        queue(cb);
        queue(settle);
        return;
      }
      if (tickerRunning) requestTick();
    };
    const settle = () => queue(step);
    step();
  };

  const stopTicker = () => {
    tickerRunning = false;
    waiting = false;
    apply(topClearTimeout, top, [tickTimer]);
  };

  // Called whenever something may need ticks (rAF while hidden, visibility
  // change). Checks lazily so it's cheap on visible pages.
  function kickTicker() {
    if (tickerRunning || !anyRealmNeedsTicks()) return;
    tickerRunning = true;
    requestTick();
  }

  // ---- Bridge handshake -----------------------------------------------------
  // Both content scripts run at document_start before page scripts, in either
  // order. Each announces itself; whoever runs second completes the handshake,
  // after which all messages use a random event name the page can't guess.
  const prefix = ownOrigin || 'focus-ext';
  const MAIN_READY = `${prefix}/main-ready`;
  const BRIDGE_READY = `${prefix}/bridge-ready`;
  // Event name between Focus scripts of different frames. Firefox learns it from
  // the bridge, which runs first there.
  let JOIN = ownOrigin && `${ownOrigin}/join`;
  let connected = false; // the bridge has answered

  let nonce = 'focus-';
  for (let i = 0; i < 4; i++) {
    nonce += apply(numToString, (mathRandom() * 2 ** 52) >>> 0, [36]);
  }

  const currentTopDoc = () => apply(topDocumentGet, top, []);
  const emit = (target, type, detail) => apply(dispatch, target, [new CustomEventCtor(type, { detail })]);
  function send(message) {
    emit(currentTopDoc(), nonce, message);
  }

  const onState = (e) => {
    const d = apply(detailGet, e, []);
    if (d === 'tick') return; // our own request
    if (d === 'tock') {
      // Ignore a late answer: its frame already ran.
      if (tickerRunning && waiting) onTick();
      return;
    }
    if (d === 'no-clock') {
      clockFailed = true;
      if (tickerRunning && waiting) {
        apply(topClearTimeout, top, [tickTimer]);
        requestTick();
      }
      return;
    }
    if (!connected) {
      // Handshake done: stop answering, so the page can't learn the channel.
      connected = true;
      apply(removeEL, currentTopDoc(), [BRIDGE_READY, onBridgeReady, true]);
      JOIN = `${apply(strSlice, d, [1])}/join`;
      listenToFocus();
      return;
    }
    if (d === 'on') enabled = true;
    else if (d === 'off') {
      enabled = false;
      stopTicker();
    }
    if (enabled) kickTicker();
  };

  const announce = () => emit(currentTopDoc(), MAIN_READY, nonce);
  const onBridgeReady = () => {
    apply(removeEL, currentTopDoc(), [BRIDGE_READY, onBridgeReady, true]);
    announce();
  };
  // ---- Other Focus scripts in the same page ----------------------------------
  // Each frame runs this script, and scripts of same-origin frames can reach
  // each other's functions. They share `fakes` and `patchedRealms`, so a function
  // from one frame looks native in all of them, and each realm is patched once.
  const onJoin = (e) => {
    const request = apply(detailGet, e, []);
    if (request.frame) {
      request.done = true;
      patchRealm(request.frame);
      return;
    }
    if (request.fakes) return; // answered
    request.fakes = fakes;
    request.patchedRealms = patchedRealms;
    request.enabled = enabled;
    if (request.win === top) {
      // This script again in the same window: Firefox runs it in open tabs when
      // the extension is updated. Our listeners come first, so this copy stays
      // and takes over the new copy's channel.
      request.same = true;
      apply(removeEL, currentTopDoc(), [nonce, onState, true]);
      ({ nonce, connected } = request);
      enabled = false; // the new bridge tells us
      clockFailed = false;
      stopTicker();
      listenToFocus();
      if (!connected) apply(addEL, currentTopDoc(), [BRIDGE_READY, onBridgeReady, true]);
      return;
    }
    request.covered = apply(wsHas, ownRealms, [request.Document]);
    if (request.covered) {
      const listen = apply(wmGet, listeners, [request.win]);
      if (listen) listen();
    }
  };
  // Patches die with the script that made them, so only a frame above `win` may
  // patch it. A page can reach other frames too, e.g. one that a widget's iframe
  // added to the main page. Then the nearest script above that frame does it.
  function patchFrame(win) {
    const request = { frame: win, done: false };
    for (let w = win; w !== w.parent && !request.done;) {
      w = w.parent;
      if (w === top && isCurrent()) {
        patchRealm(win);
        return;
      }
      if (JOIN) emit(w, JOIN, request);
    }
  }
  function listenToFocus() {
    apply(addEL, currentTopDoc(), [nonce, onState, true]);
    if (JOIN) apply(addEL, top, [JOIN, onJoin, true]);
  }

  const join = () => {
    const noAnswer = { fakes: null, enabled: false, covered: false, same: false };
    if (!JOIN) return noAnswer;
    const request = { win: top, Document, nonce, connected, fakes: null, enabled: false, covered: false, same: false };
    const ask = (win) => {
      try {
        emit(win, JOIN, request);
      } catch (_) { /* cross-origin */ }
      return request.fakes !== null;
    };
    if (ask(top)) return request;
    for (let w = top; w !== w.parent;) {
      w = w.parent;
      if (ask(w)) return request;
    }
    if (top.opener && ask(top.opener)) request.enabled = false; // another tab
    return request;
  };

  // Connect first: the answer brings the JOIN name in Firefox.
  apply(addEL, currentTopDoc(), [nonce, onState, true]);
  apply(addEL, currentTopDoc(), [BRIDGE_READY, onBridgeReady, true]);
  announce();
  if (JOIN) apply(removeEL, top, [JOIN, onJoin, true]); // don't answer ourselves
  const joined = join();
  if (joined.same) {
    apply(removeEL, currentTopDoc(), [nonce, onState, true]);
    apply(removeEL, currentTopDoc(), [BRIDGE_READY, onBridgeReady, true]);
    return;
  }
  listenToFocus();
  if (joined.fakes) ({ fakes, patchedRealms } = joined);
  // A new iframe has the tab's state at once, without waiting for the background.
  enabled = joined.enabled;
  if (!joined.covered) patchRealm(top);
})();
