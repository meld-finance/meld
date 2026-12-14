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
 * and JSON network streams across multiple navigated pages during a Browser Handoff session.
 */
export function mergeCaptureIntoBundle(existing, incoming) {
  const base = existing || {
    pageUrl: '',
    pageTitle: '',
    exports: [],
    network: [],
    tables: [],
    accountCards: [],
    liabilityCards: [],
  };
  if (!incoming || typeof incoming !== 'object') return base;

  if (incoming.pageUrl) base.pageUrl = incoming.pageUrl;
  if (incoming.pageTitle) base.pageTitle = incoming.pageTitle;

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
    if (net?.url && net?.json !== undefined && (netByUrl.has(net.url) || netByUrl.size < 220)) {
      netByUrl.set(net.url, { url: net.url, json: net.json });
    }
  }
  base.network = [...netByUrl.values()];

  const tableMap = new Map(
    base.tables.map((t) => [
      `${(t.headers || []).join('|')}|${(t.rows || []).length}|${((t.rows || [])[0] || []).slice(0, 3).join('|')}|${t.accountMaskHint || ''}`,
      t,
    ]),
  );
  for (const tbl of incoming.tables || []) {
    const key = `${(tbl.headers || []).join('|')}|${(tbl.rows || []).length}|${((tbl.rows || [])[0] || []).slice(0, 3).join('|')}|${tbl.accountMaskHint || ''}`;
    if (tableMap.size < 60) {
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

async function reportHandoffProgress(handoff, progressNote, state = 'syncing') {
  if (!handoff?.apiBaseUrl || !handoff?.sessionId) return;
  try {
    const base = assertLoopbackApiUrl(handoff.apiBaseUrl);
    await fetch(`${base}/connect/browser-handoff/${encodeURIComponent(handoff.sessionId)}/progress`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ state, progressNote }),
    });
  } catch {
    // Ignore transient loopback progress errors
  }
}

async function claimBrowserHandoff(bootstrap, senderTabId) {
  const apiBaseUrl = assertLoopbackApiUrl(bootstrap.apiBaseUrl);
  const recipe = bootstrap.recipe;
  if (!bootstrap.sessionId || !recipe?.loginUrl || !recipe.loginUrl.startsWith('https://')) {
    throw new Error('Invalid browser handoff payload.');
  }

  // Persist zero-token pairing + active handoff session in chrome.storage.local (survives SW idle)
  const handoff = {
    sessionId: bootstrap.sessionId,
    apiBaseUrl,
    recipe,
    primaryTabId: senderTabId ?? null,
    workerTabId: null,
    startedAt: Date.now(),
  };

  await chrome.storage.local.set({
    apiUrl: apiBaseUrl,
    ...(bootstrap.extensionToken ? { extensionToken: bootstrap.extensionToken } : {}),
    activeHandoff: handoff,
    handoffBundle: {
      pageUrl: recipe.loginUrl,
      pageTitle: recipe.name,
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

  // Save domain to Morning Sync list automatically for future 1-click refreshes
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

async function waitForTabLoad(tabId, timeoutMs = 8000) {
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
  const stored = await chrome.storage.local.get(['activeHandoff']);
  const handoff = stored.activeHandoff;
  if (!handoff || !Array.isArray(routes) || routes.length === 0) {
    return { ok: true, visited: 0 };
  }

  const cleanRoutes = routes
    .filter((r) => r && typeof r.url === 'string' && r.url.startsWith('https://'))
    .slice(0, 6);
  if (cleanRoutes.length === 0) return { ok: true, visited: 0 };

  let helperTabId = null;
  let visited = 0;
  try {
    const created = await chrome.tabs.create({ url: cleanRoutes[0].url, active: false });
    helperTabId = created.id ?? null;
    handoff.workerTabId = helperTabId;
    await chrome.storage.local.set({ activeHandoff: handoff });

    for (let i = 0; i < cleanRoutes.length; i++) {
      const route = cleanRoutes[i];
      await reportHandoffProgress(
        handoff,
        `Syncing ${route.label || 'account details'} (${i + 1} of ${cleanRoutes.length})…`,
      );
      if (i > 0 && helperTabId) {
        await chrome.tabs.update(helperTabId, { url: route.url });
      }
      if (helperTabId) {
        await waitForTabLoad(helperTabId, 7500);
        // Allow bank-autopilot worker mode in helperTabId to extract & merge
        await new Promise((r) => setTimeout(r, 2600));
      }
      visited++;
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
      await chrome.storage.local.set({ activeHandoff: latest.activeHandoff });
    }
  }
  return { ok: true, visited };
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
  // Immediately claim any already-open Meld handoff tab the instant the user installs/reloads the extension!
  chrome.runtime.onInstalled.addListener(() => {
    void attachToExistingHandoffTabs();
  });

  // Ensure cross-domain SSO redirects on the primary handoff tab still get the Autopilot pill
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
          }
          sendResponse({ ok: true });
          return;
        }
        if (message.type === 'handoff-report-progress') {
          const { activeHandoff } = await chrome.storage.local.get('activeHandoff');
          if (activeHandoff && message.progressNote) {
            await reportHandoffProgress(activeHandoff, message.progressNote);
          }
          sendResponse({ ok: true });
          return;
        }
        if (message.type === 'handoff-crawl-subroutes') {
          const res = await crawlHandoffSubroutes(message.routes);
          sendResponse(res);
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
