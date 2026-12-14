/**
 * Ephemeral MAIN-world passive JSON network tap registered ONLY on the target institution's
 * HTTPS domains while an active Meld Browser Handoff sync is in progress, and unregistered as soon
 * as the sync completes or is cancelled.
 *
 * GraphQL-safe: captures `operationName` + lightweight payload signature so multiple `POST /graphql`
 * calls (e.g. `GetAccounts`, `GetHoldings`, `GetActivity`, `GetCostBasis`) never overwrite each other.
 * Never mutates request payloads, credentials, headers, or responses, and never touches DOM inputs.
 */
(function () {
  if (window.__meldNetTapInstalled) return;
  window.__meldNetTapInstalled = true;

  const MAX_BUFFER = 200;
  const MAX_BODY_CHARS = 3_500_000;
  const SAFE_HEADER_RE =
    /^(accept|accept-language|x-csrf-token|x-xsrf-token|csrf-token|authorization|x-requested-with|x-app-.*|x-client-.*)$/i;

  const earlyBuffer = [];

  function hashShort(str) {
    let h = 2166136261;
    const len = Math.min(str.length, 4000);
    for (let i = 0; i < len; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
  }

  function extractOperationTag(body) {
    if (!body || typeof body !== 'string' || body.length > 64_000) return '';
    try {
      const parsed = JSON.parse(body);
      if (parsed && typeof parsed === 'object') {
        if (typeof parsed.operationName === 'string' && parsed.operationName) {
          return parsed.operationName.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
        }
        if (Array.isArray(parsed) && parsed[0] && typeof parsed[0].operationName === 'string') {
          return parsed[0].operationName.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
        }
      }
    } catch {
      // Non-JSON body
    }
    return '';
  }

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

  function buildDistinctUrl(rawUrl, method, opTag, bodyText) {
    let absUrl;
    try {
      absUrl = new URL(rawUrl || location.href, location.href).toString();
    } catch {
      absUrl = location.href;
    }
    const isMutatingOrGraphql =
      String(method || 'GET').toUpperCase() === 'POST' || /graphql|gql|rpc|query/i.test(absUrl);
    if (!isMutatingOrGraphql) return absUrl;
    const baseNoHash = absUrl.split('#')[0];
    const sig = hashShort(`${opTag}:${bodyText.slice(0, 600)}:${bodyText.length}`);
    return `${baseNoHash}#${opTag || 'post'}_${sig}`;
  }

  function tryEmitJsonText(rawUrl, text, reqHeaders, method, opTag) {
    if (!text || text.length < 16 || text.length > MAX_BODY_CHARS) return;
    const trimmed = text.trim();
    const cleaned = trimmed.replace(/^\)\]\}',?\s*/, '');
    if (!cleaned.startsWith('{') && !cleaned.startsWith('[')) return;
    try {
      const json = JSON.parse(cleaned);
      if (json && typeof json === 'object') {
        const distinctUrl = buildDistinctUrl(rawUrl, method, opTag, cleaned);
        emitCapture({ url: distinctUrl, json, reqHeaders: reqHeaders || {} });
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
        const opTag = initArg && typeof initArg.body === 'string' ? extractOperationTag(initArg.body) : '';
        const rawUrl =
          typeof reqArg === 'string'
            ? reqArg
            : reqArg && typeof reqArg.url === 'string'
              ? reqArg.url
              : response.url || location.href;
        const ct = (response.headers && response.headers.get('content-type')) || '';
        if (/json|javascript|text\/plain/i.test(ct) || !ct) {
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
              tryEmitJsonText(rawUrl, text, reqHeaders, method, opTag);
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
        this.__meldOpTag = '';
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

    XMLHttpRequest.prototype.send = function (body, ...rest) {
      try {
        if (typeof body === 'string') {
          this.__meldOpTag = extractOperationTag(body);
        }
        this.addEventListener('load', () => {
          try {
            const respType = this.responseType;
            const reqHeaders = this.__meldMethod === 'GET' ? this.__meldHeaders : {};
            if (respType === '' || respType === 'text') {
              tryEmitJsonText(
                this.responseURL || this.__meldUrl,
                this.responseText,
                reqHeaders,
                this.__meldMethod,
                this.__meldOpTag,
              );
            } else if (respType === 'json' && this.response && typeof this.response === 'object') {
              const serialized = JSON.stringify(this.response);
              const distinctUrl = buildDistinctUrl(
                this.responseURL || this.__meldUrl || location.href,
                this.__meldMethod,
                this.__meldOpTag,
                serialized,
              );
              emitCapture({ url: distinctUrl, json: this.response, reqHeaders });
            }
          } catch {
            // Ignore XHR inspect errors
          }
        });
      } catch {
        // Ignore
      }
      return origSend.call(this, body, ...rest);
    };
  }
})();
