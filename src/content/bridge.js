// Focus — ISOLATED-world bridge.
// Learns this tab's on/off state from the background and relays it to the
// MAIN-world patch module over a private, randomly named DOM event.
(() => {
  'use strict';
  const api = globalThis.browser ?? globalThis.chrome;
  // The same names as in main.js, which can't see the address in Firefox.
  const origin = api.runtime.getURL('').replace(/\/$/, '');
  const prefix = origin.startsWith('moz') ? 'focus-ext' : origin;
  const MAIN_READY = `${prefix}/main-ready`;
  const BRIDGE_READY = `${prefix}/bridge-ready`;
  let channel = null;
  let state = null;
  let pushed = false; // a live toggle beats a slower initial state reply

  const emit = (detail) => document.dispatchEvent(new CustomEvent(channel, { detail }));
  const send = () => {
    if (channel && state !== null) emit(state ? 'on' : 'off');
  };

  // MAIN asks for one animation tick at a time. The background keeps the time,
  // because the browser doesn't slow it down when this tab is hidden.
  let port = null;
  const requestTick = (retry) => {
    try {
      if (!port) {
        port = api.runtime.connect({ name: 'focus:clock' });
        port.onMessage.addListener(() => emit('tock'));
        // The background restarted. MAIN asks again by itself after a second.
        port.onDisconnect.addListener(() => { port = null; });
      }
      port.postMessage(0);
    } catch (_) {
      port = null;
      if (retry) requestTick(false);
      else emit('no-clock'); // the extension was updated or removed
    }
  };
  const onChannel = (e) => {
    if (e.detail === 'tick') requestTick(true);
  };

  const onMainReady = (e) => {
    if (channel || typeof e.detail !== 'string') return;
    channel = e.detail;
    document.removeEventListener(MAIN_READY, onMainReady, true);
    document.addEventListener(channel, onChannel, true);
    // Always answer, even before the state is known: the first message makes the
    // MAIN script stop listening for the handshake. It also carries our address.
    emit(`@${origin}`);
    send();
  };
  document.addEventListener(MAIN_READY, onMainReady, true);
  // If the MAIN script ran first, this asks it to announce again.
  document.dispatchEvent(new CustomEvent(BRIDGE_READY));

  api.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === 'focus:state') {
      pushed = true;
      state = !!msg.enabled;
      send();
    }
  });

  const requestState = () => {
    pushed = false;
    Promise.resolve(api.runtime.sendMessage({ type: 'focus:get-state' }))
      .then((res) => {
        if (!pushed && res && typeof res.enabled === 'boolean') {
          state = res.enabled;
          send();
        }
      })
      .catch(() => {});
  };
  requestState();

  const onPageShow = (e) => {
    if (!e.persisted) return;
    // Chrome closes the port of a page in the Back/Forward cache without telling
    // us, and messages on it are lost.
    if (port) port.disconnect();
    port = null;
    requestState();
  };
  const listen = () => {
    // A page restored by Back/Forward doesn't reload, and it missed any toggle.
    window.addEventListener('pageshow', onPageShow, true);
    // Showing a prerendered page clears the badge; asking again restores it.
    document.addEventListener('prerenderingchange', requestState, { once: true });
    if (channel) document.addEventListener(channel, onChannel, true);
  };
  listen();
  // document.open() removes these listeners but not this observer.
  new MutationObserver(listen).observe(document, { childList: true });
})();
