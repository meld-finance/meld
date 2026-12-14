/**
 * Ephemeral MAIN-world passive JSON network tap registered ONLY on the target institution's
 * HTTPS domain while an active Meld Browser Handoff sync is in progress, and unregistered as soon
 * as the sync completes or is cancelled.
 *
 * Never mutates request payloads, credentials, headers, or responses, and never touches DOM inputs
 * or password-manager autofill overlays.
 */
(function () {
  if (window.__meldNetTapInstalled) return;
  window.__meldNetTapInstalled = true;

  const MAX_BUFFER = 100;
  const MAX_BODY_CHARS = 2_500_000;
  const SAFE_HEADER_RE =
    /^(accept|accept-language|x-csrf-token|x-xsrf-token|csrf-token|authorization|x-requested-with|x-app-.*|x-client-.*)$/i;

  const earlyBuffer = [];

  function emitCapture(entry) {
    if (earlyBuffer.length < MAX_BUFFER) {
      earlyBuffer.push(entry);
    }
    try {
      window.dispatchEvent(new CustomEvent('__meld_net_json__', { detail: entry }));
    } catch {
      // Ignore dispatch errors on torn-down documents
    }
  }

  window.addEventListener('__meld_request_net_flush__', () => {
    for (const item of earlyBuffer) {
      try {
        window.dispatchEvent(new CustomEvent('__meld_net_json__', { detail: item }));
      } catch {
        // Ignore
      }
    }
  });

  function extractSafeHeaders(rawHeaders) {
    const out = {};
    if (!rawHeaders) return out;
    try {
      if (typeof Headers !== 'undefined' && rawHeaders instanceof Headers) {
        rawHeaders.forEach((v, k) => {
          if (SAFE_HEADER_RE.test(k)) out[k] = v;
        });
      } else if (Array.isArray(rawHeaders)) {
        for (const pair of rawHeaders) {
          if (Array.isArray(pair) && pair.length >= 2 && SAFE_HEADER_RE.test(String(pair[0]))) {
            out[String(pair[0])] = String(pair[1]);
          }
        }
      } else if (typeof rawHeaders === 'object') {
        for (const [k, v] of Object.entries(rawHeaders)) {
          if (SAFE_HEADER_RE.test(k) && typeof v === 'string') out[k] = v;
        }
      }
    } catch {
      // Ignore header inspection errors
    }
    return out;
  }

  function tryEmitJsonText(rawUrl, text, reqHeaders) {
    if (!text || text.length < 16 || text.length > MAX_BODY_CHARS) return;
    const trimmed = text.trim();
    const cleaned = trimmed.replace(/^\)\]\}',?\s*/, '');
    if (!cleaned.startsWith('{') && !cleaned.startsWith('[')) return;
    try {
      const json = JSON.parse(cleaned);
      if (json && typeof json === 'object') {
        const absUrl = new URL(rawUrl || location.href, location.href).toString();
        emitCapture({ url: absUrl, json, reqHeaders: reqHeaders || {} });
      }
    } catch {
      // Ignore non-JSON bodies
    }
  }

  if (typeof window.fetch === 'function') {
    const origFetch = window.fetch;
    window.fetch = async function (...args) {
      const response = await origFetch.apply(this, args);
      try {
        const reqArg = args[0];
        const initArg = args[1];
        const method =
          (initArg && initArg.method) ||
          (typeof Request !== 'undefined' && reqArg instanceof Request ? reqArg.method : 'GET');
        const rawUrl =
          typeof reqArg === 'string'
            ? reqArg
            : reqArg && typeof reqArg.url === 'string'
              ? reqArg.url
              : response.url || location.href;
        const ct = (response.headers && response.headers.get('content-type')) || '';
        if (/json|javascript|text\/plain/i.test(ct)) {
          const reqHeaders =
            String(method || 'GET').toUpperCase() === 'GET'
              ? extractSafeHeaders(
                  (initArg && initArg.headers) ||
                    (typeof Request !== 'undefined' && reqArg instanceof Request ? reqArg.headers : null),
                )
              : {};
          const clone = response.clone();
          void (async () => {
            try {
              const text = await clone.text();
              tryEmitJsonText(rawUrl, text, reqHeaders);
            } catch {
              // Ignore body clone failures
            }
          })();
        }
      } catch {
        // Never interfere with page fetch
      }
      return response;
    };
  }

  if (typeof XMLHttpRequest !== 'undefined') {
    const origOpen = XMLHttpRequest.prototype.open;
    const origSetHeader = XMLHttpRequest.prototype.setRequestHeader;
    const origSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
      try {
        this.__meldMethod = String(method || 'GET').toUpperCase();
        this.__meldUrl = String(url || '');
        this.__meldHeaders = {};
      } catch {
        // Ignore
      }
      return origOpen.call(this, method, url, ...rest);
    };

    XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
      try {
        if (this.__meldHeaders && SAFE_HEADER_RE.test(String(name))) {
          this.__meldHeaders[String(name)] = String(value);
        }
      } catch {
        // Ignore
      }
      return origSetHeader.call(this, name, value);
    };

    XMLHttpRequest.prototype.send = function (...args) {
      try {
        this.addEventListener('load', () => {
          try {
            const respType = this.responseType;
            if (respType === '' || respType === 'text') {
              const text = this.responseText;
              const reqHeaders = this.__meldMethod === 'GET' ? this.__meldHeaders : {};
              tryEmitJsonText(this.responseURL || this.__meldUrl, text, reqHeaders);
            } else if (respType === 'json' && this.response && typeof this.response === 'object') {
              const absUrl = new URL(this.responseURL || this.__meldUrl || location.href, location.href).toString();
              const reqHeaders = this.__meldMethod === 'GET' ? this.__meldHeaders : {};
              emitCapture({ url: absUrl, json: this.response, reqHeaders });
            }
          } catch {
            // Ignore XHR inspect errors
          }
        });
      } catch {
        // Ignore
      }
      return origSend.apply(this, args);
    };
  }
})();
