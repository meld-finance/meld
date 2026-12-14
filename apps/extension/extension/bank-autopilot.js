/**
 * Isolated-world Autopilot content script injected ONLY on the target institution's HTTPS domains
 * during an active Meld Browser Handoff session.
 *
 * Key guarantees:
 *  - Leaves all `<input>` fields, focus, keyboard events, and extension popups 100% untouched so
 *    Bitwarden, RoboForm, 1Password, Chrome Passwords, and Passkeys autofill natively.
 *  - Pierces open Shadow DOM roots (`el.shadowRoot`) used by Vanguard (`tds-*`), Chase (`mds-*`),
 *    and Capital One Web Components so tables, links, and holdings are never missed.
 *  - Strict account-card hygiene: NEVER scrapes `<tr>` transaction table rows, ACH/ATM memos, or
 *    `$0.00` debit/checkcard tiles as bank accounts.
 *  - Supports multi-subdomain institution routing (e.g. `dashboard.web.vanguard.com` ->
 *    `holdings.web.vanguard.com` -> `activity.web.vanguard.com` -> `costbasis.web.vanguard.com`).
 *  - Displays a determinate progress bar with step-by-step status and live counters mirrored to Meld.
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

  /**
   * Pierces open Shadow DOM trees (Vanguard `tds-*`, Chase `mds-*`, etc.) up to depth 6.
   */
  function queryAllDeep(root, selector, maxDepth = 6) {
    const results = [];
    const seen = new Set();
    const visit = (node, depth) => {
      if (!node || depth > maxDepth) return;
      if (typeof node.querySelectorAll === 'function') {
        try {
          const matched = node.querySelectorAll(selector);
          for (const el of matched) {
            if (!seen.has(el)) {
              seen.add(el);
              results.push(el);
            }
          }
          const all = node.querySelectorAll('*');
          for (const el of all) {
            if (el.shadowRoot && el.id !== 'meld-companion-pill-host') {
              visit(el.shadowRoot, depth + 1);
            }
          }
        } catch {
          // Ignore invalid selector or detached root
        }
      }
    };
    visit(root, 0);
    return results;
  }

  function isInsideTableElement(el) {
    let cur = el;
    for (let depth = 0; cur && depth < 12; depth++) {
      const tag = cur.tagName ? cur.tagName.toUpperCase() : '';
      const role = typeof cur.getAttribute === 'function' ? cur.getAttribute('role') : null;
      if (tag === 'TABLE' || tag === 'TBODY' || tag === 'TR' || tag === 'TD' || role === 'table' || role === 'grid' || role === 'row') {
        return true;
      }
      cur = cur.parentElement || (cur.getRootNode && cur.getRootNode().host) || null;
    }
    return false;
  }

  const MASK_RE = /(?:[*•.…]{2,}|\(\s*[.…*•-]{2,}|ending\s+in\s+|[A-Za-z)]\s+[-–—]\s*|(?<![A-Za-z0-9:#])[xX]{2,4})(\d{4})\b/i;
  const TXN_NOISE_RE =
    /(?:^\s*\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?\b|\b\d{1,2}\/\d{1,2}\/\d{4}\b|\b(?:DES|INDN|CO\s+ID|PPD\s+ID|WEB\s+ID|ORIG\s+CO)\s*:|\bID:[xX*0-9]+|#\s*[xX*]{3,}\d{3,4}|\b(?:WITHDRWL|ATM\s+\d{1,2}\/\d{1,2}|POS\s+DEBIT|ACH\s+DEBIT|ACH\s+CREDIT|DIRECT\s+DEP|RECURRING\s+DEBIT|CHECK\s+#\d+)\b)/i;
  const DEBIT_CHECKCARD_RE = /\b(check\s*card|debit\s*card|atm\s*card)\b/i;
  const AUTH_PATH_RE = /\/(login|signin|sign-in|logon|authenticate|mfa|otp|two-factor|2fa|challenge|verify)(\/|$|\?)/i;
  const FORBIDDEN_ROUTE_RE =
    /\b(logout|log-out|signout|sign-out|transfer|zelle|wire|billpay|bill-pay|pay-bill|send-money|trade|buy|sell|apply|open-account|close-account|delete|cancel|profile|settings|security|password|alerts|messages|enroll|help|support|contact|privacy|legal|terms|disclosures|careers)\b/i;
  const ACCOUNT_ROUTE_RE =
    /\b(account|checking|savings|credit|card|mortgage|loan|portfolio|positions?|holdings?|investments?|brokerage|retirement|401k|ira|activity|transactions?|history|cost-?basis|balances?|statements?)\b/i;
  const FINANCIAL_JSON_HINT_RE =
    /"(accounts?|transactions?|balances?|currentBalance|availableBalance|ledgerBalance|positions?|holdings?|holdingList|positionList|investmentHoldings|portfolios?|marketValue|totalMarketValue|currentMarketValue|totalValue|currentValue|shares|shareQuantity|sharePrice|nav|fundName|shortName|longName|costBasis|unrealizedGain|postedDate|transactionDate|accountNumber|acctId|securityId|fundId|cusip|ticker|symbol)"/i;
  const HOLDINGS_JSON_HINT_RE =
    /"(ticker|tickerSymbol|cusip|shareQuantity|sharePrice|fundName|fundShortName|holdingList|positionList|investmentHoldings|costBasis)"/i;
  const KNOWN_FUND_TICKER_RE =
    /\b(VTI|VOO|VTSAX|VFIAX|VXUS|VTIAX|BND|VBTLX|VMFXX|VMMXX|VUG|VTV|VIG|VXF|VT|VBR|VB|VO|VNQ|VYM|VWO|VEA|VTIP|VSMAX|VGSLX|VWELX|VWINX|VFIFX|VFFVX|VTTSX|VTHRX|VFORX|VTWNX|VTXVX|VLXVX|VSVNX|VMSXX|VUSXX|VTEB|VWENX|VGHCX|VPMAX|SPY|IVV|QQQ|SCHD|SCHB|SCHX|FXAIX|FSKAX|FTIHX|SPAXX|FZROX|SWTSX|SWPPX)\b/;

  const localNetworkMap = new Map();
  const observedGetRequests = new Map();

  function looksFinancialJson(json) {
    try {
      const sample = JSON.stringify(json).slice(0, 12000);
      return FINANCIAL_JSON_HINT_RE.test(sample);
    } catch {
      return false;
    }
  }

  function looksHoldingsJson(json) {
    try {
      const sample = JSON.stringify(json).slice(0, 12000);
      return HOLDINGS_JSON_HINT_RE.test(sample);
    } catch {
      return false;
    }
  }

  function isAllowedInstitutionHost(hostname, recipeDomains) {
    const h = String(hostname || '').toLowerCase();
    if (!h) return false;
    const curHost = location.hostname.toLowerCase();
    if (h === curHost) return true;
    const curParts = curHost.split('.');
    const curApex = curParts.length >= 2 ? curParts.slice(-2).join('.') : curHost;
    if (h === curApex || h.endsWith(`.${curApex}`)) return true;
    if (Array.isArray(recipeDomains)) {
      for (const raw of recipeDomains) {
        const d = String(raw || '').toLowerCase().replace(/^www\./, '');
        if (d && (h === d || h.endsWith(`.${d}`))) return true;
      }
    }
    return false;
  }

  window.addEventListener('__meld_net_json__', (ev) => {
    const detail = ev && ev.detail;
    if (!detail || !detail.url || !detail.json) return;
    if (detail.reqHeaders && typeof detail.reqHeaders === 'object' && Object.keys(detail.reqHeaders).length > 0) {
      observedGetRequests.set(detail.url.split('#')[0], detail.reqHeaders);
    }
    if (localNetworkMap.size < 220 && looksFinancialJson(detail.json)) {
      localNetworkMap.set(detail.url, { url: detail.url, json: detail.json });
    }
  });

  // Request any early JSON responses captured between document_start and document_idle
  window.dispatchEvent(new CustomEvent('__meld_request_net_flush__'));

  function buildTwoYearUrlsFromObserved(rawUrl, recipeDomains) {
    const urls = [];
    try {
      const u = new URL(rawUrl);
      if (!isAllowedInstitutionHost(u.hostname, recipeDomains)) return urls;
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

  function extractNextCursorUrl(baseUrl, json, recipeDomains) {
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
          if (isAllowedInstitutionHost(resolved.hostname, recipeDomains)) return resolved.toString();
        } catch {
          // Ignore invalid cursor URL
        }
      }
    }
    return null;
  }

  async function replayTwoYearApiRequests(recipeDomains) {
    const visited = new Set(localNetworkMap.keys());
    const entries = [...observedGetRequests.entries()].slice(0, 12);
    let fetched = 0;

    for (const [obsUrl, headers] of entries) {
      const queue = [...buildTwoYearUrlsFromObserved(obsUrl, recipeDomains)];
      const existing = localNetworkMap.get(obsUrl);
      if (existing) {
        const next = extractNextCursorUrl(obsUrl, existing.json, recipeDomains);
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
            const nextCursor = extractNextCursorUrl(targetUrl, json, recipeDomains);
            if (nextCursor && !visited.has(nextCursor)) queue.push(nextCursor);
          }
        } catch {
          // Ignore replay errors
        }
      }
    }
  }

  function parseSimpleDollar(str) {
    const m = String(str || '').match(/([+-])?\s*\$\s*([0-9,]+\.\d{2})/);
    if (!m) return null;
    const n = Number(m[2].replace(/,/g, ''));
    if (!Number.isFinite(n)) return null;
    return m[1] === '-' ? -n : n;
  }

  async function inspectDomSnapshot(options = { autoPaginate: false, fetchExportLinks: false, recipeDomains: [] }) {
    const recipeDomains = options.recipeDomains || [];
    const pwInputs = queryAllDeep(document, 'input[type="password"]').filter(isVisible);

    let accountMaskHint = null;
    let accountNameHint = null;
    const headings = [
      ...queryAllDeep(document, 'h1, h2, [aria-current="page"]').map((el) => clean(el.textContent)),
      clean(document.title),
    ];
    for (const h of headings) {
      if (TXN_NOISE_RE.test(h)) continue;
      const m = h.match(MASK_RE);
      if (m) {
        accountMaskHint = m[1];
        accountNameHint = h.slice(0, 80);
        break;
      }
    }

    if (options.autoPaginate && typeof Event === 'function') {
      const selects = queryAllDeep(document, 'select').filter(isVisible);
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
      const tableNodes = queryAllDeep(document, 'table, [role="table"], [role="grid"]').slice(0, 18);
      for (const tbl of tableNodes) {
        const headerCells = queryAllDeep(tbl, 'thead th, thead td, [role="columnheader"]', 3);
        let headers = headerCells.map((c) => clean(c.textContent)).filter(Boolean);
        const rowNodes = queryAllDeep(tbl, 'tbody tr, tr, [role="row"]', 3);
        const rows = [];

        for (let i = 0; i < rowNodes.length && rows.length < 1500; i++) {
          if (i > 0 && i % 75 === 0) await yieldFrame();
          const r = rowNodes[i];
          if (r.querySelector('th, [role="columnheader"]') && headers.length > 0) continue;
          const cells = queryAllDeep(r, 'td, [role="cell"], [role="gridcell"]', 2).map((c) => clean(c.textContent));
          if (cells.length >= 2 && cells.some(Boolean)) {
            if (headers.length === 0) headers = cells;
            else rows.push(cells);
          }
        }
        if (headers.length >= 2 && rows.length >= 1) {
          // Check closest heading right above this table for multi-account holdings pages (e.g. Vanguard Brokerage vs Roth IRA)
          let localMask = accountMaskHint;
          let localName = accountNameHint;
          let prev = tbl.previousElementSibling;
          for (let step = 0; prev && step < 4; step++) {
            const txt = clean(prev.textContent);
            if (txt.length >= 4 && txt.length <= 120 && !TXN_NOISE_RE.test(txt)) {
              const m = txt.match(MASK_RE);
              if (m) {
                localMask = m[1];
                localName = txt.slice(0, 80);
                break;
              }
              if (/(brokerage|ira|401\s*\(?k\)?|roth|checking|savings|trust|529|hsa)/i.test(txt)) {
                localName = txt.slice(0, 80);
                break;
              }
            }
            prev = prev.previousElementSibling;
          }
          const sig = `${localName || ''}|${headers.join('|')}|${rows.length}|${(rows[0] || []).slice(0, 3).join('|')}|${(rows[rows.length - 1] || []).slice(0, 3).join('|')}`;
          tablesByKey.set(sig, { headers, rows, accountMaskHint: localMask, accountNameHint: localName });
        }
      }

      if (page + 1 >= maxPages) break;
      const controls = queryAllDeep(document, 'button, a[role="button"], [aria-label*="Next" i], a[rel="next"]').filter(isVisible);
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

    // Account balance summary cards — NEVER scrape inside `table`/`tr`/`[role="row"]` and NEVER scrape transaction rows or $0 checkcards!
    const accountCards = [];
    const seenMasks = new Set();
    const balGlobalRe = /[+-]?\$\s*[0-9,]+\.\d{2}/g;
    const rawCardNodes = queryAllDeep(document, 'li, article, section, [role="listitem"], [role="region"], div');
    const candidates = [];
    for (let i = 0; i < rawCardNodes.length; i++) {
      if (i > 0 && i % 250 === 0) await yieldFrame();
      const el = rawCardNodes[i];
      if (el.id === 'meld-companion-pill-host') continue;
      if (isInsideTableElement(el)) continue;
      const txt = clean(el.textContent);
      if (txt.length >= 8 && txt.length <= 180) {
        candidates.push({ txt });
      }
    }
    candidates.sort((a, b) => a.txt.length - b.txt.length);

    for (let i = 0; i < candidates.length && accountCards.length < 24; i++) {
      if (i > 0 && i % 100 === 0) await yieldFrame();
      const { txt } = candidates[i];
      if (TXN_NOISE_RE.test(txt)) continue;
      const maskMatch = txt.match(MASK_RE);
      if (!maskMatch) continue;
      const balances = txt.match(balGlobalRe);
      if (!balances || balances.length === 0 || balances.length > 2) continue;
      const mask = maskMatch[1];
      if (seenMasks.has(mask)) continue;
      const firstBal = balances[0];
      const parsedBal = parseSimpleDollar(firstBal);
      const rawTitle = clean(txt.split(firstBal)[0]).replace(/[-–—,:]+$/, '').trim();
      if (!rawTitle || TXN_NOISE_RE.test(rawTitle)) continue;
      if (DEBIT_CHECKCARD_RE.test(rawTitle) && (parsedBal === null || Math.abs(parsedBal) < 0.01)) continue;
      seenMasks.add(mask);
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

    // Discover same-institution links ACROSS SUBDOMAINS & SHADOW DOM (e.g. dashboard.web.vanguard.com -> holdings.web.vanguard.com)
    const candidateLinks = [];
    const seenUrls = new Set();
    const anchors = queryAllDeep(document, 'a[href]');
    for (const a of anchors) {
      if (candidateLinks.length >= 16) break;
      const rawHref = a.getAttribute('href') || '';
      if (!rawHref || rawHref.startsWith('#') || rawHref.startsWith('javascript:')) continue;
      let resolved;
      try {
        resolved = new URL(rawHref, location.href);
      } catch {
        continue;
      }
      if (resolved.protocol !== 'https:') continue;
      if (!isAllowedInstitutionHost(resolved.hostname, recipeDomains)) continue;
      if (resolved.toString() === location.href) continue;
      const label = clean(`${a.textContent || ''} ${a.getAttribute('aria-label') || ''}`);
      const combined = `${resolved.hostname} ${resolved.pathname} ${resolved.search} ${label}`;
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
        if (!isAllowedInstitutionHost(resolved.hostname, recipeDomains)) continue;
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

    // Visual Flex / Web-Component Holdings Row fallback (for brokerages like Vanguard that render
    // holdings as CSS Grid / Flex cards instead of semantic <table> elements)
    const alreadyHasHoldingsTable = tables.some((t) =>
      t.headers.some((h) => /(?:symbol|ticker|shares|quantity|cost\s*basis)/i.test(h)),
    );
    if (!alreadyHasHoldingsTable) {
      const flexHoldingRows = [];
      const seenFlexKeys = new Set();
      const flexNodes = queryAllDeep(document, 'li, [role="listitem"], [role="row"], article, div');
      for (let i = 0; i < flexNodes.length && flexHoldingRows.length < 120; i++) {
        if (i > 0 && i % 250 === 0) await yieldFrame();
        const el = flexNodes[i];
        if (el.id === 'meld-companion-pill-host') continue;
        const txt = clean(el.textContent);
        if (txt.length < 14 || txt.length > 260) continue;
        if (TXN_NOISE_RE.test(txt)) continue;
        const tickerMatch =
          txt.match(KNOWN_FUND_TICKER_RE) ||
          txt.match(/^([A-Z]{2,5})\s+[A-Z][a-z]+.*\b(Fund|ETF|Index|Admiral|Trust|Stock|Bond|Market|Target|Treasury|Money)\b/);
        if (!tickerMatch) continue;
        const symbol = tickerMatch[1];
        const dollarMatches = txt.match(/\$\s*[0-9,]+\.\d{2}/g);
        if (!dollarMatches || dollarMatches.length === 0 || dollarMatches.length > 5) continue;
        // Extract share count (decimal or plain number not preceded by $ and not followed by %)
        const withoutDollars = txt.replace(/\$\s*[0-9,]+\.\d{2}/g, ' ').replace(/[+-]?\d+(?:\.\d+)?%/g, ' ');
        const shareMatch = withoutDollars.match(/\b(\d{1,3}(?:,\d{3})*\.\d{2,6}|\d+\.\d{2,6})\b/);
        if (!shareMatch) continue;
        const shares = shareMatch[1];
        // Pick largest dollar amount as market value and smaller (if 2+) as share price
        const parsedDollars = dollarMatches
          .map((d) => ({ raw: d, num: parseSimpleDollar(d) || 0 }))
          .filter((d) => d.num > 0)
          .sort((a, b) => b.num - a.num);
        if (parsedDollars.length === 0) continue;
        const marketVal = parsedDollars[0].raw;
        const price = parsedDollars.length >= 2 ? parsedDollars[parsedDollars.length - 1].raw : '';
        const dedupeKey = `${symbol}|${shares}|${marketVal}`;
        if (seenFlexKeys.has(dedupeKey)) continue;
        seenFlexKeys.add(dedupeKey);
        const descClean = clean(txt.replace(dollarMatches.join('|'), '')).slice(0, 72);
        flexHoldingRows.push([symbol, descClean, shares, price, marketVal]);
      }
      if (flexHoldingRows.length > 0) {
        tables.push({
          headers: ['Symbol', 'Description', 'Shares', 'Share price', 'Market value'],
          rows: flexHoldingRows,
          accountMaskHint,
          accountNameHint,
        });
      }
    }

    const network = [...localNetworkMap.values()];
    const hasHoldingsTable = tables.some((t) =>
      t.headers.some((h) => /(?:symbol|ticker|shares|quantity|cost\s*basis)/i.test(h)),
    );
    const hasHoldingsJson = network.some((n) => looksHoldingsJson(n.json));
    const hasFinancialDom = accountCards.length > 0 || tables.length > 0;
    const isAuthScreen = pwInputs.length > 0 || (AUTH_PATH_RE.test(location.pathname) && !hasFinancialDom);

    return {
      pageUrl: location.href,
      pageTitle: document.title,
      isAuthScreen,
      hasHoldingsSignal: hasHoldingsTable || hasHoldingsJson,
      exports,
      network,
      tables,
      accountCards,
      liabilityCards,
      candidateLinks,
    };
  }

  function createShadowPill(institutionName, handlers) {
    const host = document.createElement('div');
    host.id = 'meld-companion-pill-host';
    host.style.cssText =
      'all: initial; position: fixed; right: 18px; bottom: 18px; z-index: 2147483646; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;';
    const shadow = host.attachShadow({ mode: 'closed' });

    const style = document.createElement('style');
    style.textContent = `
      * { box-sizing: border-box; }
      .pill {
        width: 372px;
        max-width: calc(100vw - 36px);
        background: #0f172a;
        color: #f8fafc;
        border: 1px solid #334155;
        border-radius: 14px;
        padding: 14px 16px;
        box-shadow: 0 18px 40px -8px rgba(2, 6, 23, 0.58), 0 4px 12px rgba(2, 6, 23, 0.35);
        font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
        font-variant-numeric: tabular-nums;
      }
      .pill[data-phase="syncing"] {
        background: #0c1e3a;
        border-color: #2563eb;
      }
      .pill[data-phase="prompt"] {
        background: #172554;
        border-color: #3b82f6;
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
      .head-row {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 8px;
      }
      .headline {
        font-weight: 600;
        font-size: 13.5px;
        color: #f8fafc;
      }
      .pct {
        font-size: 12px;
        font-weight: 600;
        color: #7dd3fc;
        flex-shrink: 0;
      }
      .pill[data-phase="done"] .pct {
        color: #34d399;
      }
      .subline {
        margin-top: 3px;
        font-size: 12px;
        color: #cbd5e1;
      }
      .progress-wrap {
        margin-top: 10px;
      }
      .progress-track {
        height: 6px;
        width: 100%;
        border-radius: 999px;
        background: rgba(148, 163, 184, 0.22);
        overflow: hidden;
      }
      .progress-fill {
        height: 100%;
        width: 0%;
        border-radius: 999px;
        background: #38bdf8;
        transition: width 320ms cubic-bezier(0.22, 1, 0.36, 1), background-color 200ms ease;
      }
      .pill[data-phase="done"] .progress-fill {
        background: #10b981;
      }
      .counts {
        margin-top: 7px;
        font-size: 11.5px;
        color: #94a3b8;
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
      [hidden] {
        display: none !important;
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

    const headRow = document.createElement('div');
    headRow.className = 'head-row';

    const headline = document.createElement('div');
    headline.className = 'headline';
    headline.textContent = `Meld · Sign in to ${institutionName}`;

    const pctEl = document.createElement('div');
    pctEl.className = 'pct';
    pctEl.hidden = true;

    headRow.append(headline, pctEl);

    const subline = document.createElement('div');
    subline.className = 'subline';
    subline.textContent = 'Autofill with Bitwarden, RoboForm, 1Password, or Passkeys — sync starts automatically.';

    copy.append(headRow, subline);
    top.append(badge, copy);

    const progressWrap = document.createElement('div');
    progressWrap.className = 'progress-wrap';
    progressWrap.hidden = true;
    const progressTrack = document.createElement('div');
    progressTrack.className = 'progress-track';
    const progressFill = document.createElement('div');
    progressFill.className = 'progress-fill';
    progressTrack.append(progressFill);
    const countsEl = document.createElement('div');
    countsEl.className = 'counts';
    progressWrap.append(progressTrack, countsEl);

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
    wrap.append(top, progressWrap, actions);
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
      update({ phase, title, detail, percent, countsText, showImport, hideActions }) {
        mount();
        wrap.setAttribute('data-phase', phase);
        headline.textContent = title;
        subline.textContent = detail;
        if (typeof percent === 'number' && Number.isFinite(percent)) {
          const clamped = Math.max(0, Math.min(100, Math.round(percent)));
          progressWrap.hidden = false;
          pctEl.hidden = false;
          pctEl.textContent = `${clamped}%`;
          progressFill.style.width = `${clamped}%`;
        } else {
          progressWrap.hidden = true;
          pctEl.hidden = true;
        }
        countsEl.textContent = countsText || '';
        countsEl.hidden = !countsText;
        importBtn.hidden = !showImport;
        actions.style.display = hideActions ? 'none' : 'flex';
        badge.innerHTML =
          phase === 'syncing'
            ? ICONS.spin
            : phase === 'done'
              ? ICONS.check
              : phase === 'error'
                ? ICONS.alert
                : ICONS.lock;
      },
      destroy() {
        host.remove();
      },
    };
  }

  async function runWorkerCapture(recipeDomains) {
    // Poll up to ~6.5s so Vanguard/Fidelity/Schwab Angular/GraphQL SPAs finish hydrating
    for (let step = 0; step < 5; step++) {
      await sleep(step === 0 ? 1800 : 1100);
      const snap = await inspectDomSnapshot({
        autoPaginate: step >= 1,
        fetchExportLinks: step === 1,
        recipeDomains,
      });
      if (step === 1) {
        await replayTwoYearApiRequests(recipeDomains);
      }
      snap.network = [...localNetworkMap.values()];
      try {
        await chrome.runtime.sendMessage({
          type: 'handoff-merge-capture',
          capture: snap,
        });
      } catch {
        return;
      }
      if (snap.hasHoldingsSignal || snap.tables.length > 0) {
        break;
      }
    }
  }

  function prioritizeRoutes(seedRoutes, discoveredLinks, isInvestment) {
    const out = [];
    const seen = new Set();
    const pushIfNew = (url, label) => {
      if (!url || !url.startsWith('https://')) return;
      const key = url.split('#')[0];
      if (seen.has(key) || key === location.href.split('#')[0]) return;
      seen.add(key);
      out.push({ url, label });
    };

    for (const s of seedRoutes || []) {
      pushIfNew(s.url, s.label);
    }

    const sortedLinks = [...(discoveredLinks || [])].sort((a, b) => {
      const score = (item) => {
        const txt = `${item.url} ${item.label}`.toLowerCase();
        if (isInvestment) {
          if (/(holding|position|balances.*holding)/.test(txt)) return 0;
          if (/(activity|transaction|history|dividend)/.test(txt)) return 1;
          if (/(cost-?basis|gain|performance)/.test(txt)) return 2;
        } else {
          if (/(activity|transaction|checking|savings|credit|card)/.test(txt)) return 0;
        }
        return 3;
      };
      return score(a) - score(b);
    });

    for (const link of sortedLinks) {
      pushIfNew(link.url, link.label);
    }
    return out.slice(0, 8);
  }

  function formatBundleCounts(stats) {
    if (!stats) return '';
    const parts = [];
    if (stats.accountCards > 0) parts.push(`${stats.accountCards} account${stats.accountCards === 1 ? '' : 's'}`);
    if (stats.tables > 0) parts.push(`${stats.tables} table${stats.tables === 1 ? '' : 's'}`);
    if (stats.network > 0) parts.push(`${stats.network} data stream${stats.network === 1 ? '' : 's'}`);
    if (stats.exports > 0) parts.push(`${stats.exports} export${stats.exports === 1 ? '' : 's'}`);
    return parts.join(' · ');
  }

  function formatPreviewCounts(preview, stats) {
    if (preview && preview.ok) {
      const parts = [];
      if (preview.accounts > 0) parts.push(`${preview.accounts} account${preview.accounts === 1 ? '' : 's'}`);
      if (preview.holdings > 0) parts.push(`${preview.holdings} holding${preview.holdings === 1 ? '' : 's'}`);
      const txTotal = (preview.transactions || 0) + (preview.investmentTransactions || 0);
      if (txTotal > 0) parts.push(`${txTotal} transaction${txTotal === 1 ? '' : 's'}`);
      if (parts.length > 0) return parts.join(' · ');
    }
    return formatBundleCounts(stats);
  }

  async function start() {
    let ctx;
    try {
      ctx = await chrome.runtime.sendMessage({ type: 'get-active-handoff-for-tab' });
    } catch {
      return;
    }
    if (!ctx || !ctx.active || !ctx.handoff) return;

    const recipe = ctx.handoff.recipe || {};
    const recipeDomains = Array.isArray(recipe.domains) ? recipe.domains : [];
    const isInvestmentInst = recipe.defaultAccountType === 'investment';
    const alreadyCrawled = Boolean(ctx.handoff.crawledOnce);

    if (ctx.role === 'worker') {
      await runWorkerCapture(recipeDomains);
      return;
    }

    const institutionName = recipe.name || 'your bank';
    let cancelled = false;
    let finishing = false;
    let autopilotStarted = alreadyCrawled;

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

    // Listen to live subroute progress messages pushed from service-worker during background crawl
    chrome.runtime.onMessage.addListener((msg) => {
      if (!msg || msg.type !== 'handoff-ui-progress' || cancelled || finishing) return;
      pill.update({
        phase: 'syncing',
        title: msg.title || `Syncing ${institutionName}…`,
        detail: msg.detail || 'Gathering accounts, history, and positions…',
        percent: msg.percent,
        countsText: formatBundleCounts(msg.stats),
        showImport: true,
      });
    });

    async function reportProgress(percent, note) {
      try {
        await chrome.runtime.sendMessage({
          type: 'handoff-report-progress',
          progressPercent: percent,
          progressNote: note,
        });
      } catch {
        // Ignore
      }
    }

    async function mergeSnap(snap) {
      try {
        const res = await chrome.runtime.sendMessage({
          type: 'handoff-merge-capture',
          capture: snap,
        });
        return res && res.stats ? res.stats : null;
      } catch {
        return null;
      }
    }

    async function fetchServerPreview() {
      try {
        return await chrome.runtime.sendMessage({ type: 'handoff-preview' });
      } catch {
        return { ok: false, accounts: 0, transactions: 0, holdings: 0, investmentTransactions: 0 };
      }
    }

    async function finalizeNow() {
      if (finishing || cancelled) return;
      finishing = true;
      pill.update({
        phase: 'syncing',
        title: `Saving ${institutionName} to Meld…`,
        detail: 'Validating accounts, holdings, and transactions on your computer…',
        percent: 94,
        showImport: false,
      });
      await reportProgress(94, `Saving ${institutionName} to Meld…`);

      const latest = await inspectDomSnapshot({ autoPaginate: false, fetchExportLinks: true, recipeDomains });
      await mergeSnap(latest);

      const res = await chrome.runtime.sendMessage({ type: 'handoff-finalize' });
      if (res && res.ok && res.result) {
        const r = res.result;
        const parts = [`${r.accounts || 0} account${r.accounts === 1 ? '' : 's'}`];
        if (r.added > 0) parts.push(`${r.added} transaction${r.added === 1 ? '' : 's'}`);
        if (r.holdings > 0) parts.push(`${r.holdings} holding${r.holdings === 1 ? '' : 's'}`);
        if (r.investmentTransactions > 0) {
          parts.push(`${r.investmentTransactions} trade${r.investmentTransactions === 1 ? '' : 's'}`);
        }
        pill.update({
          phase: 'done',
          title: `Saved to Meld: ${parts.join(', ')}`,
          detail: 'All done — return to Meld to see your updated balances and portfolio.',
          percent: 100,
          showImport: false,
          hideActions: true,
        });
        setTimeout(() => pill.destroy(), 7000);
      } else {
        finishing = false;
        pill.update({
          phase: 'error',
          title: 'Not quite ready to import yet',
          detail: (res && res.error) || 'Navigate to your accounts or holdings page, then click Import Now.',
          percent: 80,
          showImport: true,
        });
      }
    }

    async function waitForInvestmentHoldingsIfMissing(stats) {
      const preview = await fetchServerPreview();
      if (!isInvestmentInst || (preview && preview.holdings > 0)) {
        return true;
      }

      pill.update({
        phase: 'prompt',
        title: `Open ${institutionName} Balances & Holdings`,
        detail:
          'Click "Balances & Holdings" (or Positions) in this tab so Meld captures your individual funds & shares — sync finishes automatically once loaded, or click Import Now.',
        percent: 82,
        countsText: formatPreviewCounts(preview, stats),
        showImport: true,
      });
      await reportProgress(
        82,
        `Found ${preview?.accounts || 0} ${institutionName} account(s) — open "Balances & Holdings" in your browser tab to capture individual funds & shares…`,
      );

      for (let waitStep = 0; waitStep < 120 && !cancelled && !finishing; waitStep++) {
        await sleep(1800);
        if (cancelled || finishing) return false;
        const watchSnap = await inspectDomSnapshot({ autoPaginate: true, fetchExportLinks: true, recipeDomains });
        await replayTwoYearApiRequests(recipeDomains);
        watchSnap.network = [...localNetworkMap.values()];
        const watchStats = await mergeSnap(watchSnap);
        const livePreview = await fetchServerPreview();
        pill.update({
          phase: 'prompt',
          title: `Open ${institutionName} Balances & Holdings`,
          detail:
            livePreview && livePreview.holdings > 0
              ? `Captured ${livePreview.holdings} holdings — finishing import…`
              : 'Click "Balances & Holdings" (or Positions) in this tab so Meld captures your individual funds & shares — or click Import Now.',
          percent: livePreview && livePreview.holdings > 0 ? 90 : 82,
          countsText: formatPreviewCounts(livePreview, watchStats),
          showImport: true,
        });
        if (livePreview && livePreview.holdings > 0) {
          return true;
        }
      }
      return false;
    }

    // If user navigated to Balances & Holdings after the initial crawl, immediately inspect & auto-finish once holdings arrive!
    if (alreadyCrawled) {
      await sleep(1600);
      const snap = await inspectDomSnapshot({ autoPaginate: true, fetchExportLinks: true, recipeDomains });
      await replayTwoYearApiRequests(recipeDomains);
      snap.network = [...localNetworkMap.values()];
      const stats = await mergeSnap(snap);
      const ready = await waitForInvestmentHoldingsIfMissing(stats);
      if (ready && !cancelled && !finishing) {
        await finalizeNow();
      }
      return;
    }

    // Periodic watcher that detects when login finishes and runs hands-free 2-year & brokerage Autopilot
    while (!cancelled && !finishing) {
      await sleep(1600);
      if (cancelled || finishing) break;

      const snap = await inspectDomSnapshot({ autoPaginate: false, fetchExportLinks: false, recipeDomains });
      const hasData = snap.accountCards.length > 0 || snap.tables.length > 0 || snap.network.length > 0;
      let stats = null;
      if (hasData) {
        stats = await mergeSnap(snap);
      }

      if (snap.isAuthScreen) {
        continue;
      }

      if (!hasData && !autopilotStarted) {
        pill.update({
          phase: 'syncing',
          title: `Loading ${institutionName} dashboard…`,
          detail: 'Waiting for your account summary to finish loading…',
          percent: 15,
          showImport: true,
        });
        await reportProgress(15, `Signed in — waiting for ${institutionName} account summary…`);
        continue;
      }

      if (!autopilotStarted) {
        autopilotStarted = true;
        pill.update({
          phase: 'syncing',
          title: `Step 1 of 3 · Scanning ${institutionName} overview`,
          detail: 'Expanding 24-month activity filters and reading account data…',
          percent: 28,
          countsText: formatBundleCounts(stats),
          showImport: true,
        });
        await reportProgress(28, `Step 1 of 3: Scanning ${institutionName} overview & 24-month activity…`);

        // 1. Expand 24-month date filters, paginate tables, fetch exports, and replay 2-year JSON cursors
        const deepSnap = await inspectDomSnapshot({ autoPaginate: true, fetchExportLinks: true, recipeDomains });
        await replayTwoYearApiRequests(recipeDomains);
        deepSnap.network = [...localNetworkMap.values()];
        stats = await mergeSnap(deepSnap);

        // 2. Crawl curated brokerage routes (Holdings, Activity, Cost Basis) + discovered sub-account pages
        const routes = prioritizeRoutes(recipe.autopilotRoutes, deepSnap.candidateLinks, isInvestmentInst);
        if (!cancelled && !finishing && routes.length > 0) {
          pill.update({
            phase: 'syncing',
            title: `Step 2 of 3 · Gathering ${routes.length} detail page${routes.length === 1 ? '' : 's'}`,
            detail: `Opening ${routes[0].label} in the background…`,
            percent: 42,
            countsText: formatBundleCounts(stats),
            showImport: true,
          });
          await reportProgress(42, `Step 2 of 3: Gathering ${routes.length} ${institutionName} pages (${routes[0].label})…`);

          const crawlRes = await chrome.runtime.sendMessage({
            type: 'handoff-crawl-subroutes',
            routes,
          });
          if (crawlRes && crawlRes.stats) stats = crawlRes.stats;
        } else {
          await chrome.runtime.sendMessage({ type: 'handoff-mark-crawled' });
        }

        // 3. Server-verified holdings check: NEVER declare success on Vanguard/Fidelity/Schwab with 0 holdings!
        const ready = await waitForInvestmentHoldingsIfMissing(stats);
        if (ready && !cancelled && !finishing) {
          await finalizeNow();
        }
        break;
      }
    }
  }

  void start();
})();
