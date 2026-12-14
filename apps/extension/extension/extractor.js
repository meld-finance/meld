/**
 * Self-contained read-only DOM/ARIA extractor injected on demand via `chrome.scripting.executeScript`
 * when the user clicks "Sync Current Tab" or "Sync All Open Bank Tabs".
 *
 * Includes Shadow DOM piercing, strict transaction-row / $0 debit-card rejection on account cards,
 * in-tab 2-year date-filter widening, multi-page pagination harvesting, liability APR/due-date
 * capture, and same-origin QFX/OFX/CSV direct export retrieval without blocking the main thread.
 */
export async function extractFinancialSnapshotFromPage(options = { fetchExportLinks: true, autoPaginate: true }) {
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

  const queryAllDeep = (root, selector, maxDepth = 6) => {
    const out = [];
    const seen = new Set();
    const visit = (node, depth) => {
      if (!node || depth > maxDepth || typeof node.querySelectorAll !== 'function') return;
      try {
        for (const el of node.querySelectorAll(selector)) {
          if (!seen.has(el)) {
            seen.add(el);
            out.push(el);
          }
        }
        for (const el of node.querySelectorAll('*')) {
          if (el.shadowRoot && el.id !== 'meld-companion-pill-host') {
            visit(el.shadowRoot, depth + 1);
          }
        }
      } catch {
        // Ignore
      }
    };
    visit(root, 0);
    return out;
  };

  const isInsideTableElement = (el) => {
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
  };

  const parseSimpleDollar = (str) => {
    const m = String(str || '').match(/([+-])?\s*\$\s*([0-9,]+\.\d{2})/);
    if (!m) return null;
    const n = Number(m[2].replace(/,/g, ''));
    return Number.isFinite(n) ? (m[1] === '-' ? -n : n) : null;
  };

  const maskRe = /(?:[*•.…]{2,}|\(\s*[.…*•-]{2,}|ending\s+in\s+|[A-Za-z)]\s+[-–—]\s*|(?<![A-Za-z0-9:#])[xX]{2,4})(\d{4})\b/i;
  const txnNoiseRe =
    /(?:^\s*\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?\b|\b\d{1,2}\/\d{1,2}\/\d{4}\b|\b(?:DES|INDN|CO\s+ID|PPD\s+ID|WEB\s+ID|ORIG\s+CO)\s*:|\bID:[xX*0-9]+|#\s*[xX*]{3,}\d{3,4}|\b(?:WITHDRWL|ATM\s+\d{1,2}\/\d{1,2}|POS\s+DEBIT|ACH\s+DEBIT|ACH\s+CREDIT|DIRECT\s+DEP|RECURRING\s+DEBIT|CHECK\s+#\d+)\b)/i;
  const debitCheckcardRe = /\b(check\s*card|debit\s*card|atm\s*card)\b/i;

  // Detect active account heading hint when viewing a single account's activity/positions page
  let accountMaskHint = null;
  let accountNameHint = null;
  const headingSources = [
    ...queryAllDeep(document, 'h1, h2, [aria-current="page"]').map((el) => clean(el.textContent)),
    clean(document.title),
  ];
  for (const h of headingSources) {
    if (txnNoiseRe.test(h)) continue;
    const m = h.match(maskRe);
    if (m) {
      accountMaskHint = m[1];
      accountNameHint = h.slice(0, 80);
      break;
    }
  }

  // Optional 0: Expand visible date-range <select> dropdowns to 24 months / 2 years / All available
  if (options?.autoPaginate && typeof Event === 'function') {
    const selects = queryAllDeep(document, 'select').filter(isVisible);
    for (const sel of selects) {
      const opts = Array.from(sel.options || []);
      const target =
        opts.find((o) => /\b(24\s*months?|2\s*years?|730\s*days?|all\s*transactions|all\s*available|all\s*activity)\b/i.test(o.text)) ||
        opts.find((o) => /\b(18\s*months?|12\s*months?|1\s*year|365\s*days?)\b/i.test(o.text));
      if (target && sel.value !== target.value) {
        sel.value = target.value;
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        await sleep(550);
        break;
      }
    }
  }

  // 1. Capture semantic tables & ARIA grids across paginated batches (up to 8 pages)
  const tablesByKey = new Map();
  const maxPages = options?.autoPaginate ? 8 : 1;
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
        const sig = `${headers.join('|')}|${rows.length}|${(rows[0] || []).slice(0, 3).join('|')}|${(rows[rows.length - 1] || []).slice(0, 3).join('|')}`;
        tablesByKey.set(sig, { headers, rows, accountMaskHint, accountNameHint });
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

  // 2. Capture account balance summary cards (strictly excluding transaction tables, ACH rows, and $0 debit cards)
  const accountCards = [];
  const seenMasks = new Set();
  const balGlobalRe = /[+-]?\$\s*[0-9,]+\.\d{2}/g;
  const rawNodes = queryAllDeep(document, 'li, article, section, [role="listitem"], [role="region"], div');
  const candidates = [];
  for (let i = 0; i < rawNodes.length; i++) {
    if (i > 0 && i % 250 === 0) await yieldFrame();
    const el = rawNodes[i];
    if (isInsideTableElement(el)) continue;
    const txt = clean(el.textContent);
    if (txt.length >= 8 && txt.length <= 180) candidates.push({ txt });
  }
  candidates.sort((a, b) => a.txt.length - b.txt.length);

  for (let i = 0; i < candidates.length && accountCards.length < 24; i++) {
    if (i > 0 && i % 100 === 0) await yieldFrame();
    const { txt } = candidates[i];
    if (txnNoiseRe.test(txt)) continue;
    const maskMatch = txt.match(maskRe);
    if (!maskMatch) continue;
    const balances = txt.match(balGlobalRe);
    if (!balances || balances.length === 0 || balances.length > 2) continue;
    const mask = maskMatch[1];
    if (seenMasks.has(mask)) continue;
    const firstBal = balances[0];
    const parsedBal = parseSimpleDollar(firstBal);
    const rawTitle = clean(txt.split(firstBal)[0]).replace(/[-–—,:]+$/, '').trim();
    if (!rawTitle || txnNoiseRe.test(rawTitle)) continue;
    if (debitCheckcardRe.test(rawTitle) && (parsedBal === null || Math.abs(parsedBal) < 0.01)) continue;
    seenMasks.add(mask);
    accountCards.push({ name: rawTitle.slice(0, 80) || `Account ••${mask}`, mask, balance: firstBal });
  }

  // 3. Liability APR / minimum payment / due date details
  const liabilityCards = [];
  if (accountMaskHint || accountNameHint) {
    const bodyText = clean(document.body ? document.body.innerText : '');
    const aprMatch = bodyText.match(/(?:Purchase\s+APR|Interest\s+Rate|Standard\s+APR|APR)[:\s]+(\d{1,2}\.\d{1,3})\s*%/i);
    const minPayMatch = bodyText.match(/(?:Minimum\s+Payment(?:\s+Due)?|Min\.?\s+Payment)[:\s]+(\$\s*[0-9,]+\.\d{2})/i);
    const dueMatch = bodyText.match(/(?:Payment\s+Due\s+Date|Next\s+Due\s+Date|Due\s+Date)[:\s]+([A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4}|\d{1,2}\/\d{1,2}\/\d{2,4})/i);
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

  // 4. Optionally fetch same-origin QFX / OFX / CSV direct export links
  const exports = [];
  if (options?.fetchExportLinks && typeof fetch === 'function') {
    const anchors = queryAllDeep(document, 'a[href]');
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
      const lowerPath = (resolved.pathname + resolved.search).toLowerCase();
      const format = /\.qfx($|\?|&)/.test(lowerPath)
        ? 'qfx'
        : /\.ofx($|\?|&)|format=ofx/.test(lowerPath)
          ? 'ofx'
          : /\.csv($|\?|&)|format=csv/.test(lowerPath)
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
        // Ignore unavailable download links and fall back to table/card capture
      }
    }
  }

  return {
    pageUrl: location.href,
    pageTitle: document.title,
    exports,
    network: [],
    tables: [...tablesByKey.values()],
    accountCards,
    liabilityCards,
  };
}
