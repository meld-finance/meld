import { extractFinancialSnapshotFromPage } from './extractor.js';

const DEFAULT_CANDIDATE_URLS = [
  'http://127.0.0.1:47800/api',
  'http://127.0.0.1:4000',
];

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
        lastError = 'Paste your Browser Companion token from Meld (Connect → Browser Companion).';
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
    throw new Error('Paste your Browser Companion pairing token first.');
  }

  const injectionResults = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: extractFinancialSnapshotFromPage,
    args: [{ fetchExportLinks: settings.fetchExportLinks }],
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

  const payload = await res.json().catch(() => ({}));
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

if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    (async () => {
      try {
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
