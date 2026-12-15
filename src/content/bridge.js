// Focus — ISOLATED-world bridge.
// Learns this tab's on/off state from the background and relays it to the
// MAIN-world patch module over a private, randomly named DOM event.
(() => {
  'use strict';
  const api = globalThis.browser ?? globalThis.chrome;
  let channel = null;
  let state = null;
  let pushed = false; // a live toggle beats a slower initial state reply

  const send = () => {
    if (channel && state !== null) {
      document.dispatchEvent(new CustomEvent(channel, { detail: state ? 'on' : 'off' }));
    }
  };

  const onMainReady = (e) => {
    if (channel || typeof e.detail !== 'string') return;
    channel = e.detail;
    document.removeEventListener('focus-ext:main-ready', onMainReady, true);
    // Always answer, even before the state is known: the first message makes the
    // MAIN script stop listening for the handshake.
    document.dispatchEvent(new CustomEvent(channel, { detail: '' }));
    send();
  };
  document.addEventListener('focus-ext:main-ready', onMainReady, true);
  // If the MAIN script ran first, this asks it to announce again.
  document.dispatchEvent(new CustomEvent('focus-ext:bridge-ready'));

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
  // A page restored by Back/Forward doesn't reload, and it missed any toggle.
  window.addEventListener('pageshow', (e) => { if (e.persisted) requestState(); }, true);
  // Showing a prerendered page clears the badge; asking again restores it.
  document.addEventListener('prerenderingchange', requestState, { once: true });
})();
