const pillEl = document.getElementById('connection-pill');
const activeTabLabel = document.getElementById('active-tab-label');
const syncTabBtn = document.getElementById('sync-tab-btn');
const pinBankBtn = document.getElementById('pin-bank-btn');
const fetchExportsToggle = document.getElementById('fetch-exports-toggle');
const savedCountEl = document.getElementById('saved-count');
const savedBanksList = document.getElementById('saved-banks-list');
const openAllBtn = document.getElementById('open-all-btn');
const syncAllBtn = document.getElementById('sync-all-btn');
const pairingDetails = document.getElementById('pairing-details');
const pairingForm = document.getElementById('pairing-form');
const apiUrlInput = document.getElementById('api-url');
const extTokenInput = document.getElementById('ext-token');
const toggleTokenBtn = document.getElementById('toggle-token-btn');
const savePairingBtn = document.getElementById('save-pairing-btn');
const statusBanner = document.getElementById('status-banner');

let activeTab = null;

function showStatus(text, kind = 'success') {
  statusBanner.hidden = false;
  statusBanner.textContent = text;
  statusBanner.className = `status-banner ${kind}`;
}

function setPill(text, ok) {
  pillEl.textContent = text;
  pillEl.className = `pill ${ok ? 'pill-ok' : 'pill-err'}`;
}

function sendSwMessage(msg) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(msg, (res) => {
      resolve(res || { ok: false, error: chrome.runtime.lastError?.message || 'No response' });
    });
  });
}

function renderSavedBanks(savedBanks) {
  savedCountEl.textContent = `${savedBanks.length} ${savedBanks.length === 1 ? 'bank' : 'banks'}`;
  savedBanksList.textContent = '';

  if (savedBanks.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'muted';
    empty.textContent = 'Save your regular bank tabs for 1-click Morning Sync.';
    savedBanksList.appendChild(empty);
    openAllBtn.disabled = true;
    syncAllBtn.disabled = true;
    return;
  }

  openAllBtn.disabled = false;
  syncAllBtn.disabled = false;

  for (const bank of savedBanks) {
    const li = document.createElement('li');
    li.className = 'bank-item';
    const label = document.createElement('span');
    label.textContent = bank.domain;
    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'link-btn';
    removeBtn.textContent = 'Remove';
    removeBtn.addEventListener('click', async () => {
      const data = await chrome.storage.local.get('savedBanks');
      const next = (data.savedBanks || []).filter((b) => b.domain !== bank.domain);
      await chrome.storage.local.set({ savedBanks: next });
      renderSavedBanks(next);
    });
    li.append(label, removeBtn);
    savedBanksList.appendChild(li);
  }
}

async function refreshStatus() {
  const res = await sendSwMessage({ type: 'ping' });
  if (res.ok) {
    setPill(res.demo ? 'Demo Mode' : 'Connected', !res.demo);
    if (res.apiUrl) apiUrlInput.value = res.apiUrl;
    if (res.demo) {
      showStatus('Meld is in Demo Mode. Switch to your own accounts in Meld before syncing.', 'error');
    }
  } else {
    setPill('Unpaired', false);
    pairingDetails.open = true;
  }
}

toggleTokenBtn.addEventListener('click', () => {
  const showing = extTokenInput.type === 'text';
  extTokenInput.type = showing ? 'password' : 'text';
  toggleTokenBtn.textContent = showing ? 'Show' : 'Hide';
  toggleTokenBtn.setAttribute('aria-pressed', String(!showing));
});

apiUrlInput.addEventListener('input', () => {
  apiUrlInput.setCustomValidity('');
  apiUrlInput.removeAttribute('aria-invalid');
});

fetchExportsToggle.addEventListener('change', async () => {
  await chrome.storage.local.set({ fetchExportLinks: fetchExportsToggle.checked });
});

pairingForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const urlVal = apiUrlInput.value.trim();
  const tokVal = extTokenInput.value.trim();

  try {
    const parsed = new URL(urlVal);
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
      apiUrlInput.setCustomValidity('Only 127.0.0.1 or localhost URLs are allowed.');
      apiUrlInput.setAttribute('aria-invalid', 'true');
      apiUrlInput.reportValidity();
      apiUrlInput.focus();
      return;
    }
  } catch {
    apiUrlInput.setCustomValidity('Enter a valid URL such as http://127.0.0.1:47800/api');
    apiUrlInput.setAttribute('aria-invalid', 'true');
    apiUrlInput.reportValidity();
    apiUrlInput.focus();
    return;
  }

  savePairingBtn.disabled = true;
  await chrome.storage.local.set({ apiUrl: urlVal, extensionToken: tokVal });
  const res = await sendSwMessage({ type: 'ping', apiUrl: urlVal, extensionToken: tokVal });
  savePairingBtn.disabled = false;

  if (res.ok) {
    setPill(res.demo ? 'Demo Mode' : 'Connected', !res.demo);
    pairingDetails.open = false;
    showStatus(`Paired with local Meld at ${res.apiUrl}`, 'success');
  } else {
    setPill('Unpaired', false);
    showStatus(res.error || 'Could not verify local Meld token.', 'error');
  }
});

syncTabBtn.addEventListener('click', async () => {
  syncTabBtn.disabled = true;
  showStatus('Extracting balances, tables, and exports from tab…', 'success');
  const res = await sendSwMessage({ type: 'sync-active-tab' });
  syncTabBtn.disabled = false;

  if (res.ok) {
    const s = res.summary;
    const parts = [`${s.accounts} account(s)`, `${s.added} transaction(s)`];
    if (s.holdings) parts.push(`${s.holdings} holding(s)`);
    if (s.promoted) parts.push(`${s.promoted} pending promoted`);
    showStatus(`Synced: ${parts.join(', ')}.`, 'success');
  } else {
    showStatus(res.error || 'Sync failed.', 'error');
  }
});

pinBankBtn.addEventListener('click', async () => {
  if (!activeTab?.url || !activeTab.url.startsWith('https://')) {
    showStatus('Open an HTTPS bank tab first to save it.', 'error');
    return;
  }
  const parsed = new URL(activeTab.url);
  const domain = parsed.hostname.replace(/^www\./, '');
  const data = await chrome.storage.local.get('savedBanks');
  const saved = Array.isArray(data.savedBanks) ? data.savedBanks : [];
  if (!saved.some((b) => b.domain === domain)) {
    saved.push({ domain, url: parsed.origin });
    await chrome.storage.local.set({ savedBanks: saved });
  }
  renderSavedBanks(saved);
  showStatus(`Saved ${domain} to Morning Sync.`, 'success');
});

openAllBtn.addEventListener('click', async () => {
  const res = await sendSwMessage({ type: 'open-saved-banks' });
  if (res.ok) {
    showStatus(`Opened ${res.opened} bank tab(s). Sign in, then click Sync Open Tabs.`, 'success');
  } else {
    showStatus(res.error || 'Could not open saved tabs.', 'error');
  }
});

syncAllBtn.addEventListener('click', async () => {
  syncAllBtn.disabled = true;
  showStatus('Syncing all open saved bank tabs…', 'success');
  const res = await sendSwMessage({ type: 'sync-all-saved' });
  syncAllBtn.disabled = false;

  if (res.ok) {
    const b = res.batch;
    const warn = b.errors?.length ? ` (${b.errors.length} skipped)` : '';
    showStatus(
      `Synced ${b.syncedTabs} tab(s): ${b.accounts} account(s), ${b.added} transaction(s), ${b.holdings} holding(s)${warn}.`,
      b.errors?.length && b.syncedTabs === 0 ? 'error' : 'success',
    );
  } else {
    showStatus(res.error || 'Batch sync failed.', 'error');
  }
});

(async () => {
  const stored = await chrome.storage.local.get([
    'apiUrl',
    'extensionToken',
    'savedBanks',
    'fetchExportLinks',
    'lastSyncSummary',
  ]);
  if (stored.apiUrl) apiUrlInput.value = stored.apiUrl;
  if (stored.extensionToken) extTokenInput.value = stored.extensionToken;
  fetchExportsToggle.checked = stored.fetchExportLinks !== false;
  renderSavedBanks(Array.isArray(stored.savedBanks) ? stored.savedBanks : []);

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTab = tab || null;
  if (activeTab?.url?.startsWith('https://')) {
    activeTabLabel.textContent = new URL(activeTab.url).hostname;
    syncTabBtn.disabled = false;
  } else {
    activeTabLabel.textContent = 'Switch to an HTTPS bank or brokerage tab to sync';
    syncTabBtn.disabled = true;
  }

  await refreshStatus();
})();
