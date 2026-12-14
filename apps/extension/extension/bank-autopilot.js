/**
 * Isolated-world Autopilot content script injected ONLY on the target institution's HTTPS domain
 * during an active Meld Browser Handoff session.
 *
 * - Leaves all `<input>` fields, focus, keyboard events, and extension popups 100% untouched so
 *   Bitwarden, RoboForm, 1Password, Chrome Passwords, and Passkeys autofill natively.
 * - Renders a compact Shadow-DOM progress pill in the bottom-right corner on the primary tab.
 * - Automatically gathers accounts, 24-month transaction history, multi-account sub-routes, and
 *   investment holdings/trades once sign-in finishes, then saves straight to local Meld.
 */
(function () {
  if (window.__meldBankAutopilotLoaded) return;
  window.__meldBankAutopilotLoaded = true;

  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const yieldFrame = () =>
    new Promise((resolve) => {
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve());
      else setTimeout(resolve, 0);
    });

  const isVisible = (el) => {
    if (!el || typeof el.getBoundingClientRect !== 'function') return false;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    const st = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null;
    return !st || (st.visibility !== 'hidden' && st.display !== 'none');
  };

  const MASK_RE = /(?:[*•xX.…]{2,}|\(\s*[.…*•xX-]{2,}|ending\s+in\s+|[A-Za-z)]\s+[-–—]\s*)(\d{4})\b/i;
  const AUTH_PATH_RE = /\/(login|signin|sign-in|logon|authenticate|mfa|otp|two-factor|2fa|challenge|verify)(\/|$|\?)/i;
  const FORBIDDEN_ROUTE_RE =
    /\b(logout|log-out|signout|sign-out|transfer|zelle|wire|billpay|bill-pay|pay-bill|send-money|trade|buy|sell|apply|open-account|close-account|delete|cancel|profile|settings|security|password|alerts|messages|enroll)\b/i;
  const ACCOUNT_ROUTE_RE =
    /\b(account|checking|savings|credit|card|mortgage|loan|portfolio|positions?|holdings?|investments?|brokerage|retirement|401k|ira|activity|transactions?|history|statements?)\b/i;
  const FINANCIAL_JSON_HINT_RE =
    /"(accounts?|transactions?|balances?|currentBalance|availableBalance|ledgerBalance|positions?|holdings?|postedDate|transactionDate|cusip|ticker|symbol)"/i;

  const localNetworkMap = new Map();
  const observedGetRequests = new Map();

  function looksFinancialJson(json) {
    try {
      const sample = JSON.stringify(json).slice(0, 6000);
      return FINANCIAL_JSON_HINT_RE.test(sample);
    } catch {
      return false;
    }
  }

  window.addEventListener('__meld_net_json__', (ev) => {
    const detail = ev && ev.detail;
    if (!detail || !detail.url || !detail.json) return;
    if (detail.reqHeaders && typeof detail.reqHeaders === 'object') {
      observedGetRequests.set(detail.url, detail.reqHeaders);
    }
    if (localNetworkMap.size < 180 && looksFinancialJson(detail.json)) {
      localNetworkMap.set(detail.url, { url: detail.url, json: detail.json });
    }
  });

  // Request any early JSON responses captured between document_start and document_idle
  window.dispatchEvent(new CustomEvent('__meld_request_net_flush__'));

  function buildTwoYearUrlsFromObserved(rawUrl) {
    const urls = [];
    try {
      const u = new URL(rawUrl);
      if (u.origin !== location.origin) return urls;
      const now = new Date();
      const twoYearsAgo = new Date(now.getTime() - 730 * 24 * 60 * 60 * 1000);
      const isoEnd = now.toISOString().slice(0, 10);
      const isoStart = twoYearsAgo.toISOString().slice(0, 10);

      const startKeys = ['startDate', 'fromDate', 'beginDate', 'start_date', 'from', 'dateFrom'];
      const endKeys = ['endDate', 'toDate', 'end_date', 'to', 'dateTo'];
      let touchedDate = false;
      const clone = new URL(u.toString());
      for (const k of startKeys) {
        if (clone.searchParams.has(k)) {
          clone.searchParams.set(k, isoStart);
          touchedDate = true;
        }
      }
      for (const k of endKeys) {
        if (clone.searchParams.has(k)) {
          clone.searchParams.set(k, isoEnd);
          touchedDate = true;
        }
      }
      for (const limitKey of ['limit', 'pageSize', 'page_size', 'count']) {
        if (clone.searchParams.has(limitKey)) {
          const cur = Number(clone.searchParams.get(limitKey));
          if (Number.isFinite(cur) && cur > 0 && cur < 250) {
            clone.searchParams.set(limitKey, '250');
            touchedDate = true;
          }
        }
      }
      if (touchedDate && clone.toString() !== rawUrl) {
        urls.push(clone.toString());
      }
    } catch {
      // Ignore malformed URLs
    }
    return urls;
  }

  function extractNextCursorUrl(baseUrl, json) {
    if (!json || typeof json !== 'object') return null;
    const candidates = [
      json.nextPageUrl,
      json.nextUrl,
      json.next_page_url,
      json.next,
      json.links && json.links.next && (typeof json.links.next === 'string' ? json.links.next : json.links.next.href),
      json._links && json._links.next && json._links.next.href,
      json.pagination && (json.pagination.nextUrl || json.pagination.nextPageUrl),
    ];
    for (const c of candidates) {
      if (typeof c === 'string' && c.length > 1) {
        try {
          const resolved = new URL(c, baseUrl);
          if (resolved.origin === location.origin) return resolved.toString();
        } catch {
          // Ignore invalid cursor URL
        }
      }
    }
    return null;
  }

  async function replayTwoYearApiRequests() {
    const visited = new Set(localNetworkMap.keys());
    const entries = [...observedGetRequests.entries()].slice(0, 12);
    let fetched = 0;

    for (const [obsUrl, headers] of entries) {
      const queue = [...buildTwoYearUrlsFromObserved(obsUrl)];
      const existing = localNetworkMap.get(obsUrl);
      if (existing) {
        const next = extractNextCursorUrl(obsUrl, existing.json);
        if (next) queue.push(next);
      }

      while (queue.length > 0 && fetched < 14) {
        const targetUrl = queue.shift();
        if (!targetUrl || visited.has(targetUrl)) continue;
        visited.add(targetUrl);
        try {
          const res = await fetch(targetUrl, {
            method: 'GET',
            credentials: 'include',
            headers: headers || {},
          });
          if (!res.ok) continue;
          const text = await res.text();
          const cleaned = text.trim().replace(/^\)\]\}',?\s*/, '');
          if (!cleaned.startsWith('{') && !cleaned.startsWith('[')) continue;
          const json = JSON.parse(cleaned);
          if (looksFinancialJson(json)) {
            localNetworkMap.set(targetUrl, { url: targetUrl, json });
            fetched++;
            const nextCursor = extractNextCursorUrl(targetUrl, json);
            if (nextCursor && !visited.has(nextCursor)) queue.push(nextCursor);
          }
        } catch {
          // Ignore replay errors
        }
      }
    }
  }

  async function inspectDomSnapshot(options = { autoPaginate: false, fetchExportLinks: false }) {
    const pwInputs = Array.from(document.querySelectorAll('input[type="password"]')).filter(isVisible);
    let accountMaskHint = null;
    let accountNameHint = null;
    const headings = [
      ...Array.from(document.querySelectorAll('h1, h2, [aria-current="page"]')).map((el) => clean(el.textContent)),
      clean(document.title),
    ];
    for (const h of headings) {
      const m = h.match(MASK_RE);
      if (m) {
        accountMaskHint = m[1];
        accountNameHint = h.slice(0, 80);
        break;
      }
    }

    if (options.autoPaginate && typeof Event === 'function') {
      const selects = Array.from(document.querySelectorAll('select')).filter(isVisible);
      for (const sel of selects) {
        const opts = Array.from(sel.options || []);
        const target =
          opts.find((o) =>
            /\b(24\s*months?|2\s*years?|730\s*days?|all\s*transactions|all\s*available|all\s*activity)\b/i.test(o.text),
          ) || opts.find((o) => /\b(18\s*months?|12\s*months?|1\s*year|365\s*days?)\b/i.test(o.text));
        if (target && sel.value !== target.value) {
          sel.value = target.value;
          sel.dispatchEvent(new Event('change', { bubbles: true }));
          await sleep(550);
          break;
        }
      }
    }

    const tablesByKey = new Map();
    const maxPages = options.autoPaginate ? 7 : 1;
    const forbiddenBtn = /\b(logout|sign\s*out|transfer|pay|zelle|wire|trade|buy|sell|submit|apply|open|close|delete|cancel)\b/i;

    for (let page = 0; page < maxPages; page++) {
      const tableNodes = Array.from(document.querySelectorAll('table, [role="table"], [role="grid"]')).slice(0, 14);
      for (const tbl of tableNodes) {
        const headerCells = Array.from(tbl.querySelectorAll('thead th, thead td, [role="columnheader"]'));
        let headers = headerCells.map((c) => clean(c.textContent)).filter(Boolean);
        const rowNodes = Array.from(tbl.querySelectorAll('tbody tr, tr, [role="row"]'));
        const rows = [];

        for (let i = 0; i < rowNodes.length && rows.length < 1500; i++) {
          if (i > 0 && i % 75 === 0) await yieldFrame();
          const r = rowNodes[i];
          if (r.querySelector('th, [role="columnheader"]') && headers.length > 0) continue;
          const cells = Array.from(r.querySelectorAll('td, [role="cell"], [role="gridcell"]')).map((c) =>
            clean(c.textContent),
          );
          if (cells.length >= 2 && cells.some(Boolean)) {
            if (headers.length === 0) headers = cells;
            else rows.push(cells);
          }
        }
        if (headers.length >= 2 && rows.length >= 1) {
          const sig = `${headers.join('|')}|${rows.length}|${(rows[0] || []).slice(0, 3).join('|')}|${(rows[rows.length - 1] || []).slice(0, 3).join('|')}`;
          tablesByKey.set(sig, { headers, rows, accountMaskHint, accountNameHint });
        }
      }

      if (page + 1 >= maxPages) break;
      const controls = Array.from(
        document.querySelectorAll('button, a[role="button"], [aria-label*="Next" i], a[rel="next"]'),
      ).filter(isVisible);
      const nextBtn = controls.find((btn) => {
        if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') return false;
        const label = clean(`${btn.textContent || ''} ${btn.getAttribute('aria-label') || ''}`);
        if (forbiddenBtn.test(label)) return false;
        return /^(show\s+more|load\s+more|view\s+more|more\s+transactions|next(\s+page)?|›|»)$/i.test(label);
      });
      if (!nextBtn) break;
      nextBtn.click();
      await sleep(500);
    }

    const accountCards = [];
    const seenMasks = new Set();
    const balGlobalRe = /[+-]?\$\s*[0-9,]+\.\d{2}/g;
    const candidates = Array.from(
      document.querySelectorAll('li, tr, article, section, [role="listitem"], [role="row"], [role="region"], div'),
    )
      .map((el) => ({ txt: clean(el.textContent) }))
      .filter(({ txt }) => txt.length >= 8 && txt.length <= 260)
      .sort((a, b) => a.txt.length - b.txt.length);

    for (let i = 0; i < candidates.length && accountCards.length < 24; i++) {
      if (i > 0 && i % 100 === 0) await yieldFrame();
      const { txt } = candidates[i];
      const maskMatch = txt.match(MASK_RE);
      if (!maskMatch) continue;
      const balances = txt.match(balGlobalRe);
      if (!balances || balances.length === 0 || balances.length > 2) continue;
      const mask = maskMatch[1];
      if (seenMasks.has(mask)) continue;
      seenMasks.add(mask);
      const firstBal = balances[0];
      const rawTitle = clean(txt.split(firstBal)[0]).replace(/[-–—,:]+$/, '').trim();
      accountCards.push({
        name: rawTitle.slice(0, 80) || `Account ••${mask}`,
        mask,
        balance: firstBal,
      });
    }

    const liabilityCards = [];
    if (accountMaskHint || accountNameHint) {
      const bodyText = clean(document.body ? document.body.innerText : '');
      const aprMatch = bodyText.match(/(?:Purchase\s+APR|Interest\s+Rate|Standard\s+APR|APR)[:\s]+(\d{1,2}\.\d{1,3})\s*%/i);
      const minPayMatch = bodyText.match(/(?:Minimum\s+Payment(?:\s+Due)?|Min\.?\s+Payment)[:\s]+(\$\s*[0-9,]+\.\d{2})/i);
      const dueMatch = bodyText.match(
        /(?:Payment\s+Due\s+Date|Next\s+Due\s+Date|Due\s+Date)[:\s]+([A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4}|\d{1,2}\/\d{1,2}\/\d{2,4})/i,
      );
      const limitMatch = bodyText.match(/(?:Credit\s+Limit|Credit\s+Line)[:\s]+(\$\s*[0-9,]+(?:\.\d{2})?)/i);
      if (aprMatch || minPayMatch || dueMatch || limitMatch) {
        liabilityCards.push({
          accountMaskHint,
          accountNameHint,
          interestRatePct: aprMatch ? aprMatch[1] : null,
          minimumPayment: minPayMatch ? minPayMatch[1] : null,
          nextPaymentDueDate: dueMatch ? dueMatch[1] : null,
          creditLimit: limitMatch ? limitMatch[1] : null,
        });
      }
    }

    const candidateLinks = [];
    const seenUrls = new Set();
    const anchors = Array.from(document.querySelectorAll('a[href]'));
    for (const a of anchors) {
      if (candidateLinks.length >= 12) break;
      const rawHref = a.getAttribute('href') || '';
      if (!rawHref || rawHref.startsWith('#') || rawHref.startsWith('javascript:')) continue;
      let resolved;
      try {
        resolved = new URL(rawHref, location.href);
      } catch {
        continue;
      }
      if (resolved.protocol !== 'https:' || resolved.origin !== location.origin) continue;
      if (resolved.toString() === location.href) continue;
      const label = clean(`${a.textContent || ''} ${a.getAttribute('aria-label') || ''}`);
      const combined = `${resolved.pathname} ${resolved.search} ${label}`;
      if (FORBIDDEN_ROUTE_RE.test(combined)) continue;
      if (MASK_RE.test(label) || ACCOUNT_ROUTE_RE.test(combined)) {
        const urlStr = resolved.toString();
        if (!seenUrls.has(urlStr)) {
          seenUrls.add(urlStr);
          candidateLinks.push({
            url: urlStr,
            label: (label || resolved.pathname.split('/').filter(Boolean).pop() || 'Account').slice(0, 48),
          });
        }
      }
    }

    const exports = [];
    if (options.fetchExportLinks && typeof fetch === 'function') {
      for (const a of anchors) {
        const href = a.getAttribute('href') || '';
        if (!href) continue;
        let resolved;
        try {
          resolved = new URL(href, location.href);
        } catch {
          continue;
        }
        if (resolved.origin !== location.origin) continue;
        const lower = (resolved.pathname + resolved.search).toLowerCase();
        const format = /\.qfx($|\?|&)/.test(lower)
          ? 'qfx'
          : /\.ofx($|\?|&)|format=ofx/.test(lower)
            ? 'ofx'
            : /\.csv($|\?|&)|format=csv/.test(lower)
              ? 'csv'
              : null;
        if (!format) continue;
        try {
          const res = await fetch(resolved.toString(), { credentials: 'include' });
          if (res.ok) {
            const content = await res.text();
            if (content && content.length > 20 && content.length < 10_000_000) {
              exports.push({
                format,
                url: resolved.toString(),
                filename: resolved.pathname.split('/').pop() || `export.${format}`,
                content,
              });
              if (exports.length >= 4) break;
            }
          }
        } catch {
          // Ignore export fetch errors
        }
      }
    }

    const tables = [...tablesByKey.values()];
    const hasFinancialDom = accountCards.length > 0 || tables.length > 0;
    const isAuthScreen = pwInputs.length > 0 || (AUTH_PATH_RE.test(location.pathname) && !hasFinancialDom);

    return {
      pageUrl: location.href,
      pageTitle: document.title,
      isAuthScreen,
      exports,
      network: [...localNetworkMap.values()],
      tables,
      accountCards,
      liabilityCards,
      candidateLinks,
    };
  }

  function createShadowPill(institutionName, handlers) {
    const host = document.createElement('div');
    host.id = 'meld-companion-pill-host';
    host.style.cssText = 'all: initial; position: fixed; right: 18px; bottom: 18px; z-index: 2147483646; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;';
    const shadow = host.attachShadow({ mode: 'closed' });

    const style = document.createElement('style');
    style.textContent = `
      * { box-sizing: border-box; }
      .pill {
        width: 348px;
        max-width: calc(100vw - 36px);
        background: #0f172a;
        color: #f8fafc;
        border: 1px solid #334155;
        border-radius: 14px;
        padding: 13px 15px;
        box-shadow: 0 16px 36px -8px rgba(2, 6, 23, 0.55), 0 4px 10px rgba(2, 6, 23, 0.35);
        font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
        font-variant-numeric: tabular-nums;
      }
      .pill[data-phase="syncing"] {
        background: #0c1e3a;
        border-color: #2563eb;
      }
      .pill[data-phase="done"] {
        background: #06281e;
        border-color: #10b981;
      }
      .pill[data-phase="error"] {
        background: #2b1115;
        border-color: #ef4444;
      }
      .top {
        display: flex;
        align-items: flex-start;
        gap: 11px;
      }
      .badge {
        width: 28px;
        height: 28px;
        border-radius: 8px;
        background: rgba(56, 189, 248, 0.15);
        color: #38bdf8;
        display: flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        margin-top: 1px;
      }
      .pill[data-phase="done"] .badge {
        background: rgba(16, 185, 129, 0.2);
        color: #34d399;
      }
      .pill[data-phase="error"] .badge {
        background: rgba(239, 68, 68, 0.2);
        color: #f87171;
      }
      @keyframes spin {
        to { transform: rotate(360deg); }
      }
      .spinner {
        width: 14px;
        height: 14px;
        border-radius: 999px;
        border: 2px solid rgba(56, 189, 248, 0.28);
        border-top-color: #38bdf8;
        animation: spin 0.75s linear infinite;
      }
      .copy {
        flex: 1;
        min-width: 0;
      }
      .headline {
        font-weight: 600;
        font-size: 13.5px;
        color: #f8fafc;
      }
      .subline {
        margin-top: 3px;
        font-size: 12px;
        color: #cbd5e1;
      }
      .actions {
        display: flex;
        justify-content: flex-end;
        gap: 8px;
        margin-top: 10px;
      }
      button {
        appearance: none;
        border: 1px solid rgba(255, 255, 255, 0.16);
        background: rgba(255, 255, 255, 0.08);
        color: #e2e8f0;
        font: inherit;
        font-size: 12px;
        font-weight: 600;
        padding: 5px 11px;
        border-radius: 8px;
        cursor: pointer;
      }
      button:hover {
        background: rgba(255, 255, 255, 0.15);
      }
      button:focus-visible {
        outline: 2px solid #38bdf8;
        outline-offset: 2px;
      }
      button.primary {
        background: #10b981;
        border-color: #10b981;
        color: #022c22;
      }
      button.primary:hover {
        background: #34d399;
        border-color: #34d399;
      }
      button[hidden] {
        display: none;
      }
    `;

    const wrap = document.createElement('div');
    wrap.className = 'pill';
    wrap.setAttribute('data-phase', 'signin');
    wrap.setAttribute('role', 'status');
    wrap.setAttribute('aria-live', 'polite');

    const top = document.createElement('div');
    top.className = 'top';

    const badge = document.createElement('div');
    badge.className = 'badge';
    badge.setAttribute('aria-hidden', 'true');

    const copy = document.createElement('div');
    copy.className = 'copy';

    const headline = document.createElement('div');
    headline.className = 'headline';
    headline.textContent = `Meld · Sign in to ${institutionName}`;

    const subline = document.createElement('div');
    subline.className = 'subline';
    subline.textContent = 'Autofill with Bitwarden, RoboForm, 1Password, or Passkeys — sync starts automatically.';

    copy.append(headline, subline);
    top.append(badge, copy);

    const actions = document.createElement('div');
    actions.className = 'actions';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', () => handlers.onCancel());

    const importBtn = document.createElement('button');
    importBtn.type = 'button';
    importBtn.className = 'primary';
    importBtn.textContent = 'Import Now';
    importBtn.hidden = true;
    importBtn.addEventListener('click', () => handlers.onImportNow());

    actions.append(cancelBtn, importBtn);
    wrap.append(top, actions);
    shadow.append(style, wrap);

    const ICONS = {
      lock: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>',
      spin: '<span class="spinner"></span>',
      check: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>',
      alert: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>',
    };
    badge.innerHTML = ICONS.lock;

    const mount = () => {
      if (!document.documentElement.contains(host)) {
        (document.body || document.documentElement).appendChild(host);
      }
    };
    mount();

    return {
      update({ phase, title, detail, showImport, hideActions }) {
        mount();
        wrap.setAttribute('data-phase', phase);
        headline.textContent = title;
        subline.textContent = detail;
        importBtn.hidden = !showImport;
        actions.style.display = hideActions ? 'none' : 'flex';
        badge.innerHTML =
          phase === 'syncing' ? ICONS.spin : phase === 'done' ? ICONS.check : phase === 'error' ? ICONS.alert : ICONS.lock;
      },
      destroy() {
        host.remove();
      },
    };
  }

  async function runWorkerCapture() {
    // Allow SPA sub-route API requests to settle
    await sleep(1700);
    const snap = await inspectDomSnapshot({ autoPaginate: true, fetchExportLinks: true });
    await replayTwoYearApiRequests();
    snap.network = [...localNetworkMap.values()];
    try {
      await chrome.runtime.sendMessage({
        type: 'handoff-merge-capture',
        capture: snap,
      });
    } catch {
      // Ignore SW disconnect
    }
  }

  async function start() {
    let ctx;
    try {
      ctx = await chrome.runtime.sendMessage({ type: 'get-active-handoff-for-tab' });
    } catch {
      return;
    }
    if (!ctx || !ctx.active || !ctx.handoff) return;

    if (ctx.role === 'worker') {
      await runWorkerCapture();
      return;
    }

    const { handoff } = ctx;
    const institutionName = handoff.recipe?.name || 'your bank';
    let cancelled = false;
    let finishing = false;
    let autopilotStarted = false;

    const pill = createShadowPill(institutionName, {
      async onCancel() {
        cancelled = true;
        pill.destroy();
        try {
          await chrome.runtime.sendMessage({ type: 'handoff-cancel' });
        } catch {
          // Ignore
        }
      },
      async onImportNow() {
        if (finishing) return;
        await finalizeNow();
      },
    });

    async function finalizeNow() {
      if (finishing || cancelled) return;
      finishing = true;
      pill.update({
        phase: 'syncing',
        title: `Saving ${institutionName} to Meld…`,
        detail: 'Encrypting and storing directly on your computer…',
        showImport: false,
      });

      const latest = await inspectDomSnapshot({ autoPaginate: false, fetchExportLinks: true });
      await chrome.runtime.sendMessage({ type: 'handoff-merge-capture', capture: latest });

      const res = await chrome.runtime.sendMessage({ type: 'handoff-finalize' });
      if (res && res.ok && res.result) {
        const r = res.result;
        const parts = [`${r.accounts || 0} account${r.accounts === 1 ? '' : 's'}`];
        if (r.added > 0) parts.push(`${r.added} transaction${r.added === 1 ? '' : 's'}`);
        if (r.holdings > 0) parts.push(`${r.holdings} holding${r.holdings === 1 ? '' : 's'}`);
        pill.update({
          phase: 'done',
          title: `Saved to Meld: ${parts.join(', ')}`,
          detail: 'All done — Meld has updated automatically.',
          showImport: false,
          hideActions: true,
        });
        setTimeout(() => pill.destroy(), 6500);
      } else {
        finishing = false;
        pill.update({
          phase: 'error',
          title: 'Not quite ready to import yet',
          detail: (res && res.error) || 'Navigate to your account overview, then click Import Now.',
          showImport: true,
        });
      }
    }

    // Periodic watcher that detects when login finishes and triggers hands-free 2-year Autopilot
    while (!cancelled && !finishing) {
      await sleep(1600);
      if (cancelled || finishing) break;

      const snap = await inspectDomSnapshot({ autoPaginate: false, fetchExportLinks: false });
      const hasData = snap.accountCards.length > 0 || snap.tables.length > 0 || snap.network.length > 0;

      if (hasData) {
        await chrome.runtime.sendMessage({ type: 'handoff-merge-capture', capture: snap });
      }

      if (snap.isAuthScreen) {
        continue;
      }

      if (!hasData) {
        pill.update({
          phase: 'syncing',
          title: `Waiting for ${institutionName} accounts…`,
          detail: 'Once your account summary finishes loading, Meld will gather 2-year history automatically.',
          showImport: true,
        });
        continue;
      }

      if (!autopilotStarted) {
        autopilotStarted = true;
        pill.update({
          phase: 'syncing',
          title: `Syncing ${institutionName} 2-year history & investments…`,
          detail: 'Expanding date ranges, activity pages, and sub-accounts automatically…',
          showImport: true,
        });

        await chrome.runtime.sendMessage({
          type: 'handoff-report-progress',
          progressNote: `Signed in to ${institutionName} — gathering 24-month history & sub-accounts…`,
        });

        // 1. Expand 24-month date filters, paginate tables, fetch exports, and replay 2-year JSON cursors on current page
        const deepSnap = await inspectDomSnapshot({ autoPaginate: true, fetchExportLinks: true });
        await replayTwoYearApiRequests();
        deepSnap.network = [...localNetworkMap.values()];
        await chrome.runtime.sendMessage({ type: 'handoff-merge-capture', capture: deepSnap });

        // 2. Crawl discovered checking/card/brokerage sub-account pages in a quiet background tab
        if (!cancelled && !finishing && deepSnap.candidateLinks.length > 0) {
          const routes = deepSnap.candidateLinks.slice(0, 6);
          pill.update({
            phase: 'syncing',
            title: `Gathering ${routes.length} account detail page${routes.length === 1 ? '' : 's'}…`,
            detail: 'Collecting transactions, holdings, and cost basis in the background…',
            showImport: true,
          });
          await chrome.runtime.sendMessage({
            type: 'handoff-crawl-subroutes',
            routes,
          });
        }

        if (!cancelled && !finishing) {
          await finalizeNow();
        }
        break;
      }
    }
  }

  void start();
})();
