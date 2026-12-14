import { extractFinancialSnapshotFromPage } from './extractor.js';

const DEFAULT_CANDIDATE_URLS = [
  'http://127.0.0.1:47800/api',
  'http://127.0.0.1:4000',
];

const DYNAMIC_SCRIPT_IDS = ['meld-net-tap', 'meld-bank-autopilot'];

/**
 * Security boundary: the Meld Browser Companion refuses to transmit financial captures anywhere
 * except loopback (`127.0.0.1` or `localhost`).
 */
export function assertLoopbackApiUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Enter a valid local Meld URL (http://127.0.0.1:47800/api).');
  }
  if (parsed.protocol !== 'http:' || (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost')) {
    throw new Error('For your security, Meld Browser Companion only talks to 127.0.0.1 or localhost.');
  }
  return parsed.toString().replace(/\/$/, '');
}

/**
 * Builds HTTPS host match patterns strictly scoped to the target institution's domains.
 */
export function buildMatchPatternsForRecipe(recipe) {
  const hosts = new Set();
  if (Array.isArray(recipe?.domains)) {
    for (const d of recipe.domains) {
      const clean = String(d || '')
        .trim()
        .toLowerCase()
        .replace(/^https?:\/\//, '')
        .replace(/\/.*$/, '')
        .replace(/^www\./, '');
      if (clean && clean.includes('.')) hosts.add(clean);
    }
  }
  if (recipe?.loginUrl) {
    try {
      const u = new URL(recipe.loginUrl);
      if (u.protocol === 'https:') {
        const host = u.hostname.toLowerCase().replace(/^www\./, '');
        const parts = host.split('.');
        const apex = parts.length >= 2 ? parts.slice(-2).join('.') : host;
        if (apex.includes('.')) hosts.add(apex);
      }
    } catch {
      // Ignore malformed loginUrl
    }
  }

  const patterns = [];
  for (const h of hosts) {
    patterns.push(`https://${h}/*`, `https://*.${h}/*`);
  }
  return patterns;
}

/**
 * Pure bundle accumulator that deduplicates account cards, tables, exports, liability cards,
 * and GraphQL-safe JSON network streams across multiple navigated pages during a Browser Handoff.
 */
export function mergeCaptureIntoBundle(existing, incoming) {
  const base = existing || {
    pageUrl: '',
    pageTitle: '',
    hasHoldingsSignal: false,
    exports: [],
    network: [],
    tables: [],
    accountCards: [],
    liabilityCards: [],
  };
  if (!incoming || typeof incoming !== 'object') return base;

  if (incoming.pageUrl) base.pageUrl = incoming.pageUrl;
  if (incoming.pageTitle) base.pageTitle = incoming.pageTitle;
  if (incoming.hasHoldingsSignal) base.hasHoldingsSignal = true;

  const exportUrls = new Set(base.exports.map((e) => `${e.format}:${e.url || e.filename}`));
  for (const exp of incoming.exports || []) {
    const key = `${exp.format}:${exp.url || exp.filename}`;
    if (!exportUrls.has(key) && base.exports.length < 16) {
      exportUrls.add(key);
      base.exports.push(exp);
    }
  }

  const netByUrl = new Map(base.network.map((n) => [n.url, n]));
  for (const net of incoming.network || []) {
    if (net?.url && net?.json !== undefined && (netByUrl.has(net.url) || netByUrl.size < 260)) {
      netByUrl.set(net.url, { url: net.url, json: net.json });
    }
  }
  base.network = [...netByUrl.values()];

  const tableMap = new Map(
    base.tables.map((t) => [
      `${t.accountNameHint || ''}|${(t.headers || []).join('|')}|${(t.rows || []).length}|${((t.rows || [])[0] || []).slice(0, 3).join('|')}|${t.accountMaskHint || ''}`,
      t,
    ]),
  );
  for (const tbl of incoming.tables || []) {
    const key = `${tbl.accountNameHint || ''}|${(tbl.headers || []).join('|')}|${(tbl.rows || []).length}|${((tbl.rows || [])[0] || []).slice(0, 3).join('|')}|${tbl.accountMaskHint || ''}`;
    if (tableMap.size < 80) {
      tableMap.set(key, tbl);
    }
  }
  base.tables = [...tableMap.values()];

  const cardMap = new Map(base.accountCards.map((c) => [`${c.mask || ''}:${c.name}`, c]));
  for (const card of incoming.accountCards || []) {
    const key = `${card.mask || ''}:${card.name}`;
    cardMap.set(key, card);
  }
  base.accountCards = [...cardMap.values()];

  const liabMap = new Map(
    base.liabilityCards.map((l) => [`${l.accountMaskHint || ''}:${l.accountNameHint || ''}`, l]),
  );
  for (const liab of incoming.liabilityCards || []) {
    const key = `${liab.accountMaskHint || ''}:${liab.accountNameHint || ''}`;
    liabMap.set(key, liab);
  }
  base.liabilityCards = [...liabMap.values()];

  return base;
}

export function summarizeBundleStats(bundle) {
  if (!bundle || typeof bundle !== 'object') {
    return { accountCards: 0, tables: 0, network: 0, exports: 0, hasHoldingsSignal: false };
  }
  return {
    accountCards: Array.isArray(bundle.accountCards) ? bundle.accountCards.length : 0,
    tables: Array.isArray(bundle.tables) ? bundle.tables.length : 0,
    network: Array.isArray(bundle.network) ? bundle.network.length : 0,
    exports: Array.isArray(bundle.exports) ? bundle.exports.length : 0,
    hasHoldingsSignal: Boolean(bundle.hasHoldingsSignal),
  };
}

async function getStoredSettings() {
  const data = await chrome.storage.local.get([
    'apiUrl',
    'extensionToken',
    'savedBanks',
    'lastSyncSummary',
    'fetchExportLinks',
  ]);
  return {
    apiUrl: data.apiUrl || DEFAULT_CANDIDATE_URLS[0],
    extensionToken: data.extensionToken || '',
    savedBanks: Array.isArray(data.savedBanks) ? data.savedBanks : [],
    lastSyncSummary: data.lastSyncSummary || null,
    fetchExportLinks: data.fetchExportLinks !== false,
  };
}

async function unregisterActiveBankScripts() {
  try {
    await chrome.scripting.unregisterContentScripts({ ids: DYNAMIC_SCRIPT_IDS });
  } catch {
    // Ignore when scripts are not currently registered
  }
}

async function registerActiveBankScripts(recipe) {
  await unregisterActiveBankScripts();
  const matches = buildMatchPatternsForRecipe(recipe);
  if (matches.length === 0) return;

  await chrome.scripting.registerContentScripts([
    {
      id: 'meld-net-tap',
      matches,
      js: ['network-tap.js'],
      world: 'MAIN',
      runAt: 'document_start',
    },
    {
      id: 'meld-bank-autopilot',
      matches,
      js: ['bank-autopilot.js'],
      runAt: 'document_idle',
    },
  ]);
}

async function reportHandoffProgress(handoff, progressNote, progressPercent = null, state = 'syncing') {
  if (!handoff?.apiBaseUrl || !handoff?.sessionId) return;
  try {
    const base = assertLoopbackApiUrl(handoff.apiBaseUrl);
    await fetch(`${base}/connect/browser-handoff/${encodeURIComponent(handoff.sessionId)}/progress`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        state,
        progressNote,
        ...(typeof progressPercent === 'number' ? { progressPercent } : {}),
      }),
    });
  } catch {
    // Ignore transient loopback progress errors
  }
}

async function notifyPrimaryTabProgress(handoff, payload) {
  if (!handoff?.primaryTabId) return;
  try {
    await chrome.tabs.sendMessage(handoff.primaryTabId, {
      type: 'handoff-ui-progress',
      ...payload,
    });
  } catch {
    // Primary tab may be navigating
  }
}

async function claimBrowserHandoff(bootstrap, senderTabId) {
  const apiBaseUrl = assertLoopbackApiUrl(bootstrap.apiBaseUrl);
  const recipe = bootstrap.recipe;
  if (!bootstrap.sessionId || !recipe?.loginUrl || !recipe.loginUrl.startsWith('https://')) {
    throw new Error('Invalid browser handoff payload.');
  }

  const handoff = {
    sessionId: bootstrap.sessionId,
    apiBaseUrl,
    recipe,
    primaryTabId: senderTabId ?? null,
    workerTabId: null,
    crawledOnce: false,
    startedAt: Date.now(),
  };

  await chrome.storage.local.set({
    apiUrl: apiBaseUrl,
    ...(bootstrap.extensionToken ? { extensionToken: bootstrap.extensionToken } : {}),
    activeHandoff: handoff,
    handoffBundle: {
      pageUrl: recipe.loginUrl,
      pageTitle: recipe.name,
      hasHoldingsSignal: false,
      exports: [],
      network: [],
      tables: [],
      accountCards: [],
      liabilityCards: [],
    },
  });

  await registerActiveBankScripts(recipe);

  try {
    await fetch(`${apiBaseUrl}/connect/browser-handoff/${encodeURIComponent(bootstrap.sessionId)}/claim`, {
      method: 'POST',
    });
  } catch {
    // Proceed even if claim notification raced
  }

  try {
    const u = new URL(recipe.loginUrl);
    const domain = u.hostname.replace(/^www\./, '');
    const stored = await chrome.storage.local.get('savedBanks');
    const saved = Array.isArray(stored.savedBanks) ? stored.savedBanks : [];
    if (!saved.some((b) => b.domain === domain)) {
      saved.push({ domain, url: recipe.loginUrl });
      await chrome.storage.local.set({ savedBanks: saved });
    }
  } catch {
    // Ignore
  }

  if (senderTabId) {
    await chrome.tabs.update(senderTabId, { url: recipe.loginUrl });
  } else {
    const created = await chrome.tabs.create({ url: recipe.loginUrl, active: true });
    handoff.primaryTabId = created.id ?? null;
    await chrome.storage.local.set({ activeHandoff: handoff });
  }

  await chrome.action.setBadgeBackgroundColor({ color: '#0284c7' });
  await chrome.action.setBadgeText({ text: '•••' });
  return { ok: true };
}

async function waitForTabLoad(tabId, timeoutMs = 9500) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const t = await chrome.tabs.get(tabId);
      if (t.status === 'complete') return true;
    } catch {
      return false;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

async function crawlHandoffSubroutes(routes) {
  const stored = await chrome.storage.local.get(['activeHandoff', 'handoffBundle']);
  const handoff = stored.activeHandoff;
  if (!handoff || !Array.isArray(routes) || routes.length === 0) {
    return { ok: true, visited: 0, stats: summarizeBundleStats(stored.handoffBundle) };
  }

  const cleanRoutes = routes
    .filter((r) => r && typeof r.url === 'string' && r.url.startsWith('https://'))
    .slice(0, 8);
  if (cleanRoutes.length === 0) {
    return { ok: true, visited: 0, stats: summarizeBundleStats(stored.handoffBundle) };
  }

  let helperTabId = null;
  let visited = 0;
  try {
    const created = await chrome.tabs.create({ url: cleanRoutes[0].url, active: false });
    helperTabId = created.id ?? null;
    handoff.workerTabId = helperTabId;
    await chrome.storage.local.set({ activeHandoff: handoff });

    for (let i = 0; i < cleanRoutes.length; i++) {
      const route = cleanRoutes[i];
      const pct = Math.round(42 + ((i + 0.5) / cleanRoutes.length) * 42);
      const label = route.label || 'account details';
      const note = `Step 2 of 3 · Syncing ${label} (${i + 1} of ${cleanRoutes.length})…`;

      const beforeBundle = await chrome.storage.local.get('handoffBundle');
      const beforeStats = summarizeBundleStats(beforeBundle.handoffBundle);
      await reportHandoffProgress(handoff, note, pct);
      await notifyPrimaryTabProgress(handoff, {
        title: `Step 2 of 3 · ${label} (${i + 1}/${cleanRoutes.length})`,
        detail: 'Collecting balances, 24-month history, and investment positions…',
        percent: pct,
        stats: beforeStats,
      });

      if (i > 0 && helperTabId) {
        await chrome.tabs.update(helperTabId, { url: route.url });
      }
      if (helperTabId) {
        await waitForTabLoad(helperTabId, 10_000);
        // Allow SPA brokerage holdings/GraphQL requests and bank-autopilot worker extraction to finish
        await new Promise((r) => setTimeout(r, 5200));
      }
      visited++;

      const afterBundle = await chrome.storage.local.get('handoffBundle');
      const afterStats = summarizeBundleStats(afterBundle.handoffBundle);
      const donePct = Math.round(42 + ((i + 1) / cleanRoutes.length) * 42);
      await notifyPrimaryTabProgress(handoff, {
        title: `Step 2 of 3 · Finished ${label} (${i + 1}/${cleanRoutes.length})`,
        detail:
          i + 1 < cleanRoutes.length
            ? `Next: ${cleanRoutes[i + 1].label || 'next page'}…`
            : 'Preparing final import to Meld…',
        percent: donePct,
        stats: afterStats,
      });
    }
  } finally {
    if (helperTabId) {
      try {
        await chrome.tabs.remove(helperTabId);
      } catch {
        // Tab may have already been closed
      }
    }
    const latest = await chrome.storage.local.get('activeHandoff');
    if (latest.activeHandoff) {
      latest.activeHandoff.workerTabId = null;
      latest.activeHandoff.crawledOnce = true;
      await chrome.storage.local.set({ activeHandoff: latest.activeHandoff });
    }
  }

  const finalState = await chrome.storage.local.get('handoffBundle');
  return { ok: true, visited, stats: summarizeBundleStats(finalState.handoffBundle) };
}

async function previewBrowserHandoff() {
  const { activeHandoff, handoffBundle } = await chrome.storage.local.get([
    'activeHandoff',
    'handoffBundle',
  ]);
  if (!activeHandoff || !handoffBundle) {
    return { ok: false, accounts: 0, transactions: 0, holdings: 0, investmentTransactions: 0 };
  }
  const base = assertLoopbackApiUrl(activeHandoff.apiBaseUrl);
  const res = await fetch(
    `${base}/connect/browser-handoff/${encodeURIComponent(activeHandoff.sessionId)}/preview`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pageUrl: handoffBundle.pageUrl || activeHandoff.recipe.loginUrl,
        pageTitle: handoffBundle.pageTitle || activeHandoff.recipe.name,
        institutionName: activeHandoff.recipe.name,
        exports: handoffBundle.exports || [],
        network: handoffBundle.network || [],
        tables: handoffBundle.tables || [],
        accountCards: handoffBundle.accountCards || [],
        liabilityCards: handoffBundle.liabilityCards || [],
      }),
    },
  );
  let payload = {};
  try {
    payload = await res.json();
  } catch {
    // Ignore non-JSON body
  }
  if (!res.ok) {
    return { ok: false, accounts: 0, transactions: 0, holdings: 0, investmentTransactions: 0 };
  }
  return {
    ok: true,
    accounts: payload.accounts || 0,
    transactions: payload.transactions || 0,
    holdings: payload.holdings || 0,
    investmentTransactions: payload.investmentTransactions || 0,
  };
}

async function finalizeBrowserHandoff() {
  const { activeHandoff, handoffBundle } = await chrome.storage.local.get([
    'activeHandoff',
    'handoffBundle',
  ]);
  if (!activeHandoff || !handoffBundle) {
    throw new Error('No active Meld browser sync session.');
  }

  const base = assertLoopbackApiUrl(activeHandoff.apiBaseUrl);
  const res = await fetch(
    `${base}/connect/browser-handoff/${encodeURIComponent(activeHandoff.sessionId)}/complete`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pageUrl: handoffBundle.pageUrl || activeHandoff.recipe.loginUrl,
        pageTitle: handoffBundle.pageTitle || activeHandoff.recipe.name,
        institutionName: activeHandoff.recipe.name,
        exports: handoffBundle.exports || [],
        network: handoffBundle.network || [],
        tables: handoffBundle.tables || [],
        accountCards: handoffBundle.accountCards || [],
        liabilityCards: handoffBundle.liabilityCards || [],
      }),
    },
  );

  let payload = {};
  try {
    payload = await res.json();
  } catch {
    // Ignore non-JSON error body
  }
  if (!res.ok) {
    throw new Error(payload.error || `Sync failed (HTTP ${res.status})`);
  }

  await unregisterActiveBankScripts();
  await chrome.storage.local.remove(['activeHandoff', 'handoffBundle']);
  await chrome.storage.local.set({
    lastSyncSummary: {
      at: new Date().toISOString(),
      url: activeHandoff.recipe.loginUrl,
      title: activeHandoff.recipe.name,
      accounts: payload.accounts || 0,
      added: payload.added || 0,
      promoted: payload.promoted || 0,
      holdings: payload.holdings || 0,
    },
  });
  await chrome.action.setBadgeBackgroundColor({ color: '#059669' });
  await chrome.action.setBadgeText({ text: '✓' });
  return payload;
}

async function cancelBrowserHandoff() {
  const { activeHandoff } = await chrome.storage.local.get('activeHandoff');
  if (activeHandoff?.apiBaseUrl && activeHandoff?.sessionId) {
    try {
      const base = assertLoopbackApiUrl(activeHandoff.apiBaseUrl);
      await fetch(`${base}/connect/browser-handoff/${encodeURIComponent(activeHandoff.sessionId)}/cancel`, {
        method: 'POST',
      });
    } catch {
      // Ignore
    }
  }
  await unregisterActiveBankScripts();
  await chrome.storage.local.remove(['activeHandoff', 'handoffBundle']);
  await chrome.action.setBadgeText({ text: '' });
}

async function discoverAndPingMeld(preferredUrl, token) {
  const candidates = [preferredUrl, ...DEFAULT_CANDIDATE_URLS].filter(Boolean);
  const tried = new Set();
  let lastError = 'Could not reach Meld on 127.0.0.1. Make sure Meld is open.';

  for (const raw of candidates) {
    let base;
    try {
      base = assertLoopbackApiUrl(raw);
    } catch (err) {
      lastError = err.message;
      continue;
    }
    if (tried.has(base)) continue;
    tried.add(base);

    try {
      const res = await fetch(`${base}/connect/extension/ping`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (res.status === 401) {
        lastError = 'Click "Continue in your browser" inside Meld to pair automatically.';
        continue;
      }
      if (res.ok) {
        const info = await res.json();
        await chrome.storage.local.set({ apiUrl: base });
        return { ok: true, apiUrl: base, ...info };
      }
      lastError = `Meld returned HTTP ${res.status}`;
    } catch {
      // Try next loopback port candidate
    }
  }
  return { ok: false, error: lastError };
}

async function syncSingleTab(tab, settings) {
  if (!tab?.id || !tab.url || !tab.url.startsWith('https://')) {
    throw new Error('Open an HTTPS bank, card, or brokerage tab first.');
  }
  const base = assertLoopbackApiUrl(settings.apiUrl);
  if (!settings.extensionToken) {
    throw new Error('Click "Continue in your browser" inside Meld once to pair automatically.');
  }

  const injectionResults = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: extractFinancialSnapshotFromPage,
    args: [{ fetchExportLinks: settings.fetchExportLinks, autoPaginate: true }],
  });

  const capture = injectionResults?.[0]?.result;
  if (!capture) {
    throw new Error('Could not inspect the active tab.');
  }

  const res = await fetch(`${base}/connect/extension/sync`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${settings.extensionToken}`,
    },
    body: JSON.stringify(capture),
  });

  let payload = {};
  try {
    payload = await res.json();
  } catch {
    // Leave empty payload
  }
  if (!res.ok) {
    throw new Error(payload.error || `Sync failed (HTTP ${res.status})`);
  }

  const summary = {
    at: new Date().toISOString(),
    url: tab.url,
    title: tab.title || new URL(tab.url).hostname,
    accounts: payload.accounts || 0,
    added: payload.added || 0,
    promoted: payload.promoted || 0,
    holdings: payload.holdings || 0,
  };
  await chrome.storage.local.set({ lastSyncSummary: summary });
  await chrome.action.setBadgeBackgroundColor({ color: '#059669' });
  await chrome.action.setBadgeText({ text: '✓' });
  return summary;
}

async function syncAllMatchingTabs(settings) {
  const tabs = await chrome.tabs.query({ url: 'https://*/*' });
  const savedDomains = settings.savedBanks.map((b) => b.domain.toLowerCase());
  const targets = tabs.filter((t) => {
    if (!t.url) return false;
    const host = new URL(t.url).hostname.toLowerCase();
    return savedDomains.some((d) => host === d || host.endsWith(`.${d}`));
  });

  if (targets.length === 0) {
    throw new Error('No open tabs match your saved Morning Sync banks. Click "Open Saved Banks" first.');
  }

  let accounts = 0;
  let added = 0;
  let holdings = 0;
  let syncedTabs = 0;
  const errors = [];

  for (const tab of targets) {
    try {
      const res = await syncSingleTab(tab, settings);
      accounts += res.accounts;
      added += res.added;
      holdings += res.holdings;
      syncedTabs++;
    } catch (err) {
      errors.push(`${new URL(tab.url).hostname}: ${err.message}`);
    }
  }

  return { syncedTabs, accounts, added, holdings, errors };
}

async function attachToExistingHandoffTabs() {
  try {
    const tabs = await chrome.tabs.query({
      url: ['http://127.0.0.1/*', 'http://localhost/*'],
    });
    for (const tab of tabs) {
      if (tab.id && tab.url && tab.url.includes('/connect/browser-handoff/')) {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: ['handoff-content.js'],
        });
      }
    }
  } catch {
    // Ignore tabs without access
  }
}

if (typeof chrome !== 'undefined' && chrome.runtime) {
  chrome.runtime.onInstalled.addListener(() => {
    void attachToExistingHandoffTabs();
  });

  chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
    if (changeInfo.status !== 'complete' || !tab?.url?.startsWith('https://')) return;
    const { activeHandoff } = await chrome.storage.local.get('activeHandoff');
    if (!activeHandoff) return;
    if (Date.now() - (activeHandoff.startedAt || 0) > 20 * 60 * 1000) {
      await cancelBrowserHandoff();
      return;
    }
    if (tabId === activeHandoff.primaryTabId || tabId === activeHandoff.workerTabId) {
      try {
        await chrome.scripting.executeScript({
          target: { tabId },
          files: ['bank-autopilot.js'],
        });
      } catch {
        // Ignore restricted intermediary frames
      }
    }
  });

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    (async () => {
      try {
        if (message.type === 'claim-handoff') {
          const result = await claimBrowserHandoff(message.bootstrap, sender?.tab?.id);
          sendResponse(result);
          return;
        }
        if (message.type === 'get-active-handoff-for-tab') {
          const { activeHandoff } = await chrome.storage.local.get('activeHandoff');
          const tabId = sender?.tab?.id ?? null;
          if (!activeHandoff || !tabId) {
            sendResponse({ active: false });
            return;
          }
          if (tabId === activeHandoff.workerTabId) {
            sendResponse({ active: true, role: 'worker', handoff: activeHandoff });
            return;
          }
          if (tabId === activeHandoff.primaryTabId) {
            sendResponse({ active: true, role: 'primary', handoff: activeHandoff });
            return;
          }
          sendResponse({ active: false });
          return;
        }
        if (message.type === 'handoff-merge-capture') {
          const { activeHandoff, handoffBundle } = await chrome.storage.local.get([
            'activeHandoff',
            'handoffBundle',
          ]);
          if (activeHandoff) {
            const merged = mergeCaptureIntoBundle(handoffBundle, message.capture);
            await chrome.storage.local.set({ handoffBundle: merged });
            sendResponse({ ok: true, stats: summarizeBundleStats(merged) });
            return;
          }
          sendResponse({ ok: true, stats: null });
          return;
        }
        if (message.type === 'handoff-report-progress') {
          const { activeHandoff } = await chrome.storage.local.get('activeHandoff');
          if (activeHandoff && message.progressNote) {
            await reportHandoffProgress(activeHandoff, message.progressNote, message.progressPercent);
          }
          sendResponse({ ok: true });
          return;
        }
        if (message.type === 'handoff-crawl-subroutes') {
          const res = await crawlHandoffSubroutes(message.routes);
          sendResponse(res);
          return;
        }
        if (message.type === 'handoff-mark-crawled') {
          const { activeHandoff } = await chrome.storage.local.get('activeHandoff');
          if (activeHandoff) {
            activeHandoff.crawledOnce = true;
            await chrome.storage.local.set({ activeHandoff });
          }
          sendResponse({ ok: true });
          return;
        }
        if (message.type === 'handoff-preview') {
          const preview = await previewBrowserHandoff();
          sendResponse(preview);
          return;
        }
        if (message.type === 'handoff-finalize') {
          const result = await finalizeBrowserHandoff();
          sendResponse({ ok: true, result });
          return;
        }
        if (message.type === 'handoff-cancel') {
          await cancelBrowserHandoff();
          sendResponse({ ok: true });
          return;
        }

        const settings = await getStoredSettings();
        if (message.type === 'ping') {
          const status = await discoverAndPingMeld(
            message.apiUrl || settings.apiUrl,
            message.extensionToken ?? settings.extensionToken,
          );
          sendResponse(status);
          return;
        }
        if (message.type === 'sync-active-tab') {
          const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
          const summary = await syncSingleTab(tab, settings);
          sendResponse({ ok: true, summary });
          return;
        }
        if (message.type === 'sync-all-saved') {
          const batch = await syncAllMatchingTabs(settings);
          sendResponse({ ok: true, batch });
          return;
        }
        if (message.type === 'open-saved-banks') {
          for (const bank of settings.savedBanks) {
            await chrome.tabs.create({ url: bank.url, active: false });
          }
          sendResponse({ ok: true, opened: settings.savedBanks.length });
          return;
        }
        sendResponse({ ok: false, error: 'Unknown action' });
      } catch (err) {
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    })();
    return true;
  });
}
