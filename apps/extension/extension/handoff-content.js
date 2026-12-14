/**
 * Loopback-only handoff content script (`http://127.0.0.1/.../connect/browser-handoff/...`).
 *
 * Reads the single-use handoff bootstrap payload embedded by local Meld, pairs Meld Browser
 * Companion automatically (zero manual token copy-paste), and redirects this browser tab straight
 * to the selected financial institution so Bitwarden, RoboForm, 1Password, and Passkeys autofill natively.
 */
(function () {
  if (window.__meldHandoffContentLoaded) return;
  window.__meldHandoffContentLoaded = true;

  let claiming = false;

  async function tryClaimFromDom() {
    if (claiming) return;
    const el = document.getElementById('meld-handoff-bootstrap');
    if (!el || !el.textContent) return;

    let bootstrap;
    try {
      bootstrap = JSON.parse(el.textContent);
    } catch {
      return;
    }
    if (!bootstrap || !bootstrap.sessionId || !bootstrap.apiBaseUrl || !bootstrap.recipe?.loginUrl) {
      return;
    }

    claiming = true;
    window.postMessage(
      {
        source: 'meld-extension-claimed',
        sessionId: bootstrap.sessionId,
      },
      '*',
    );

    try {
      const res = await chrome.runtime.sendMessage({
        type: 'claim-handoff',
        bootstrap,
      });
      if (!res || !res.ok) {
        claiming = false;
      }
    } catch {
      claiming = false;
    }
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data || typeof event.data !== 'object') return;
    if (event.data.source === 'meld-handoff-page') {
      void tryClaimFromDom();
    }
  });

  void tryClaimFromDom();
})();
