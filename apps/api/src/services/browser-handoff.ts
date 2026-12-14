import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { InstitutionRecipe } from '@meld/connect';
import type { BrowserHandoffState, BrowserHandoffStatus, DirectSyncResult } from '@meld/shared';
import { HttpError } from '../lib/http';

const HANDOFF_TTL_MS = 15 * 60 * 1000;

export type BrowserHandoffSession = {
  sessionId: string;
  createdAt: number;
  expiresAt: number;
  connectionId?: string;
  recipe: InstitutionRecipe;
  handoffUrl: string;
  apiBaseUrl: string;
  extensionDir: string;
  state: BrowserHandoffState;
  progressNote: string | null;
  progressPercent: number | null;
  result: DirectSyncResult | null;
  error: string | null;
};

const sessions = new Map<string, BrowserHandoffSession>();

function pruneExpiredSessions(now = Date.now()) {
  for (const [id, session] of sessions) {
    if (session.expiresAt <= now) {
      sessions.delete(id);
    }
  }
}

export function isLoopbackAddress(ip: string | undefined): boolean {
  if (!ip) return false;
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

export function assertLoopbackRequest(ip: string | undefined) {
  if (!isLoopbackAddress(ip)) {
    throw new HttpError(403, 'Browser handoff is restricted to local 127.0.0.1 requests on this computer.');
  }
}

export function resolveBrowserExtensionDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, '../../../../apps/extension/extension'),
    path.resolve(here, '../../../extension/extension'),
    path.resolve(process.cwd(), 'apps/extension/extension'),
    path.resolve(process.cwd(), '../extension/extension'),
  ];
  for (const candidate of candidates) {
    if (existsSync(path.join(candidate, 'manifest.json'))) {
      return candidate;
    }
  }
  return candidates[0]!;
}

export function createBrowserHandoffSession(params: {
  recipe: InstitutionRecipe;
  apiBaseUrl: string;
  connectionId?: string;
}): BrowserHandoffSession {
  const now = Date.now();
  pruneExpiredSessions(now);

  const sessionId = randomBytes(24).toString('base64url');
  const cleanApiBase = params.apiBaseUrl.replace(/\/$/, '');
  const handoffUrl = `${cleanApiBase}/connect/browser-handoff/${encodeURIComponent(sessionId)}`;
  const extensionDir = resolveBrowserExtensionDir();

  const session: BrowserHandoffSession = {
    sessionId,
    createdAt: now,
    expiresAt: now + HANDOFF_TTL_MS,
    connectionId: params.connectionId,
    recipe: params.recipe,
    handoffUrl,
    apiBaseUrl: cleanApiBase,
    extensionDir,
    state: 'awaiting_browser',
    progressNote: `Opened ${params.recipe.name} handoff in your default browser…`,
    progressPercent: 5,
    result: null,
    error: null,
  };
  sessions.set(sessionId, session);
  return session;
}

export function getBrowserHandoffSession(sessionId: string): BrowserHandoffSession {
  pruneExpiredSessions();
  const session = sessions.get(sessionId);
  if (!session) {
    throw new HttpError(404, 'This browser sign-in session expired. Start a new connection from Meld.');
  }
  return session;
}

export function toBrowserHandoffStatus(session: BrowserHandoffSession): BrowserHandoffStatus {
  return {
    sessionId: session.sessionId,
    state: session.state,
    institutionName: session.recipe.name,
    loginUrl: session.recipe.loginUrl,
    handoffUrl: session.handoffUrl,
    progressNote: session.progressNote,
    progressPercent: session.progressPercent,
    result: session.result,
    error: session.error,
  };
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Renders the loopback-only HTML5 handoff page opened in the user's real browser so their
 * installed password manager (Bitwarden, RoboForm, 1Password, Chrome/Safari Passwords, Passkeys)
 * works natively.
 *
 * - If Meld Browser Companion is installed, `handoff-content.js` reads `#meld-handoff-bootstrap`,
 *   auto-pairs with zero manual tokens, and redirects straight to the institution's sign-in page.
 * - If Meld Browser Companion is not installed yet, reveals a 15-second drag-and-drop setup for
 *   Chrome/Brave/Edge/Arc (auto-launching the instant the folder is dropped, with no refresh) plus
 *   an instant statement file dropzone that works in Safari, Firefox, or any browser.
 */
export function renderBrowserHandoffHtml(params: {
  session: BrowserHandoffSession;
  extensionToken: string;
  canRevealInFinder: boolean;
}): string {
  const { session, extensionToken, canRevealInFinder } = params;
  const bootstrapJson = JSON.stringify({
    sessionId: session.sessionId,
    apiBaseUrl: session.apiBaseUrl,
    extensionToken,
    extensionDir: session.extensionDir,
    canRevealInFinder,
    recipe: {
      id: session.recipe.id,
      name: session.recipe.name,
      loginUrl: session.recipe.loginUrl,
      domains: session.recipe.domains,
      defaultAccountType: session.recipe.defaultAccountType,
      autopilotRoutes: session.recipe.autopilotRoutes ?? [],
    },
  }).replace(/</g, '\\u003c');

  const safeName = escapeHtml(session.recipe.name);
  const safeLoginUrl = escapeHtml(session.recipe.loginUrl);
  const safeExtDir = escapeHtml(session.extensionDir);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Connect ${safeName} — Meld</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg: #f6f8fa;
      --surface: #ffffff;
      --surface-subtle: #f1f5f9;
      --border: #dbe2ea;
      --text: #0f172a;
      --text-muted: #475569;
      --accent: #0f766e;
      --accent-hover: #115e59;
      --accent-fg: #ffffff;
      --accent-tint: #ecfdf5;
      --accent-tint-border: #a7f3d0;
      --accent-tint-text: #065f46;
      --focus-ring: #0d9488;
      --danger-bg: #fef2f2;
      --danger-border: #fecaca;
      --danger-text: #991b1b;
      --shadow: 0 12px 32px -8px rgba(15, 23, 42, 0.08), 0 2px 6px rgba(15, 23, 42, 0.04);
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #0b0f17;
        --surface: #131a26;
        --surface-subtle: #1a2333;
        --border: #273449;
        --text: #f1f5f9;
        --text-muted: #94a3b8;
        --accent: #14b8a6;
        --accent-hover: #2dd4bf;
        --accent-fg: #042f2e;
        --accent-tint: rgba(20, 184, 166, 0.12);
        --accent-tint-border: rgba(45, 212, 191, 0.32);
        --accent-tint-text: #5eead4;
        --focus-ring: #2dd4bf;
        --danger-bg: rgba(239, 68, 68, 0.12);
        --danger-border: rgba(248, 113, 113, 0.35);
        --danger-text: #fca5a5;
        --shadow: 0 18px 40px -10px rgba(0, 0, 0, 0.55), 0 2px 8px rgba(0, 0, 0, 0.35);
      }
    }
    * { box-sizing: border-box; }
    ::selection {
      background: var(--accent-tint-border);
      color: var(--text);
    }
    body {
      margin: 0;
      min-height: 100vh;
      padding: 36px 20px 56px;
      display: flex;
      justify-content: center;
      align-items: flex-start;
      background: var(--bg);
      color: var(--text);
      font: 15px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
      font-variant-numeric: tabular-nums;
      -webkit-font-smoothing: antialiased;
    }
    main {
      width: 100%;
      max-width: 620px;
    }
    .panel {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 16px;
      padding: 28px;
      box-shadow: var(--shadow);
    }
    .header-row {
      display: flex;
      align-items: center;
      gap: 14px;
      margin-bottom: 18px;
    }
    .mark {
      width: 42px;
      height: 42px;
      border-radius: 11px;
      background: var(--accent-tint);
      border: 1px solid var(--accent-tint-border);
      color: var(--accent-tint-text);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }
    h1 {
      margin: 0;
      font-size: 21px;
      line-height: 1.25;
      letter-spacing: -0.02em;
    }
    .lead {
      margin: 4px 0 0;
      color: var(--text-muted);
      font-size: 14px;
    }
    .connecting-box {
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 16px;
      border-radius: 12px;
      background: var(--surface-subtle);
      border: 1px solid var(--border);
      color: var(--text);
      font-weight: 500;
    }
    @keyframes spin {
      to { transform: rotate(360deg); }
    }
    .spinner {
      width: 18px;
      height: 18px;
      border-radius: 999px;
      border: 2.2px solid var(--border);
      border-top-color: var(--accent);
      animation: spin 0.75s linear infinite;
      flex-shrink: 0;
    }
    [hidden] { display: none !important; }
    h2 {
      margin: 22px 0 8px;
      font-size: 16px;
      line-height: 1.35;
      letter-spacing: -0.01em;
    }
    h2:first-child {
      margin-top: 0;
    }
    p {
      margin: 0 0 14px;
      color: var(--text-muted);
      max-width: 66ch;
    }
    ol.steps {
      margin: 14px 0 18px;
      padding-left: 22px;
      display: grid;
      gap: 12px;
    }
    ol.steps li {
      color: var(--text);
      padding-left: 4px;
    }
    ol.steps li span.note {
      display: block;
      margin-top: 3px;
      font-size: 13.5px;
      color: var(--text-muted);
    }
    code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 12.5px;
      padding: 2px 6px;
      border-radius: 6px;
      background: var(--surface-subtle);
      border: 1px solid var(--border);
    }
    code.path-block {
      display: block;
      margin-top: 5px;
      padding: 6px 10px;
      overflow-wrap: anywhere;
    }
    .btn-row {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      margin-top: 10px;
    }
    button, a.button-link {
      appearance: none;
      border: 1px solid var(--border);
      background: var(--surface-subtle);
      color: var(--text);
      font: inherit;
      font-size: 13.5px;
      font-weight: 600;
      padding: 9px 15px;
      border-radius: 10px;
      cursor: pointer;
      text-decoration: none;
      display: inline-flex;
      align-items: center;
      gap: 8px;
      transition: background-color 140ms ease, border-color 140ms ease;
    }
    button:hover, a.button-link:hover {
      border-color: var(--text-muted);
    }
    button.primary, a.button-link.primary {
      background: var(--accent);
      border-color: var(--accent);
      color: var(--accent-fg);
    }
    button.primary:hover, a.button-link.primary:hover {
      background: var(--accent-hover);
      border-color: var(--accent-hover);
    }
    button:focus-visible, a.button-link:focus-visible, summary:focus-visible, .dropzone:focus-visible {
      outline: 2px solid var(--focus-ring);
      outline-offset: 2px;
    }
    button:disabled {
      opacity: 0.55;
      cursor: not-allowed;
    }
    .live-pill {
      margin-top: 16px;
      padding: 12px 14px;
      border-radius: 11px;
      background: var(--accent-tint);
      border: 1px solid var(--accent-tint-border);
      color: var(--accent-tint-text);
      font-size: 13.5px;
      font-weight: 500;
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .divider {
      height: 1px;
      background: var(--border);
      margin: 22px 0;
    }
    details {
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 14px 16px;
      background: var(--surface-subtle);
    }
    summary {
      cursor: pointer;
      font-weight: 600;
      font-size: 14px;
      color: var(--text);
    }
    details[open] summary {
      margin-bottom: 12px;
    }
    .dropzone {
      margin-top: 12px;
      border: 1.5px dashed var(--border);
      border-radius: 12px;
      padding: 22px 18px;
      text-align: center;
      background: var(--surface);
      cursor: pointer;
      transition: border-color 140ms ease, background-color 140ms ease;
    }
    .dropzone:hover, .dropzone.dragover {
      border-color: var(--accent);
      background: var(--accent-tint);
    }
    .dropzone strong {
      display: block;
      font-size: 14px;
      margin-bottom: 4px;
    }
    .dropzone span {
      font-size: 13px;
      color: var(--text-muted);
    }
    .alert {
      margin-top: 14px;
      padding: 12px 14px;
      border-radius: 10px;
      font-size: 13.5px;
      font-weight: 500;
    }
    .alert.error {
      background: var(--danger-bg);
      border: 1px solid var(--danger-border);
      color: var(--danger-text);
    }
    .alert.ok {
      background: var(--accent-tint);
      border: 1px solid var(--accent-tint-border);
      color: var(--accent-tint-text);
    }
  </style>
</head>
<body>
  <main>
    <section class="panel" aria-labelledby="page-title">
      <div class="header-row">
        <div class="mark" aria-hidden="true">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <rect x="3" y="11" width="18" height="11" rx="2"></rect>
            <path d="M7 11V7a5 5 0 0 1 10 0v4"></path>
          </svg>
        </div>
        <div>
          <h1 id="page-title">Connect ${safeName}</h1>
          <p class="lead">Sign in inside your own browser so Bitwarden, RoboForm, 1Password, and Passkeys autofill normally.</p>
        </div>
      </div>

      <div id="connecting-state" class="connecting-box" role="status" aria-live="polite">
        <span class="spinner" aria-hidden="true"></span>
        <span>Connecting to Meld Browser Companion and opening ${safeName}…</span>
      </div>

      <div id="chromium-setup" hidden>
        <h2>Enable automatic sync in this browser (one-time, 15 seconds)</h2>
        <p>Add the local Meld Browser Companion extension once so Meld can automatically gather all accounts, 24 months of history, and investments right after your password manager signs you in.</p>

        <ol class="steps">
          <li>
            <strong>Reveal the Meld extension folder</strong>
            <span class="note">Folder location:<code class="path-block" id="ext-path-code">${safeExtDir}</code></span>
            <div class="btn-row">
              <button type="button" class="primary" id="reveal-btn">${canRevealInFinder ? '1. Reveal Folder in Finder' : '1. Copy Folder Path'}</button>
            </div>
          </li>
          <li>
            <strong>Open your browser’s Extensions tab and turn on Developer mode</strong>
            <span class="note">Paste <code id="ext-url-code">chrome://extensions</code> into a new tab and switch on <strong>Developer mode</strong> in the top-right corner.</span>
            <div class="btn-row">
              <button type="button" id="copy-ext-url-btn">2. Copy chrome://extensions</button>
            </div>
          </li>
          <li>
            <strong>Drag the highlighted <code>extension</code> folder onto the Extensions tab</strong>
            <span class="note">Or click <strong>Load unpacked</strong> and choose that folder. No pairing token is needed.</span>
          </li>
        </ol>

        <div class="live-pill" role="status" aria-live="polite">
          <span class="spinner" aria-hidden="true"></span>
          <span>Waiting for Meld Companion — this tab jumps straight to ${safeName} the moment you drop the folder.</span>
        </div>

        <div class="divider"></div>

        <details id="fallback-disclosure">
          <summary>Prefer not to install the extension? Sign in &amp; drop an activity file instead</summary>
          <div id="fallback-mount-chromium"></div>
        </details>
      </div>

      <div id="direct-drop-flow" hidden>
        <h2>Sign in to ${safeName} and drop your activity export</h2>
        <p>Open ${safeName} in a new tab, sign in with your password manager, export a QFX, OFX, CSV, or PDF file, and drop it below.</p>
        <div id="fallback-mount-nonchromium"></div>
      </div>

      <div id="shared-fallback-template" hidden>
        <div class="btn-row">
          <a class="button-link primary" href="${safeLoginUrl}" target="_blank" rel="noopener noreferrer">
            Open ${safeName} in New Tab
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M7 17L17 7"></path>
              <path d="M7 7h10v10"></path>
            </svg>
          </a>
        </div>
        <div class="dropzone" id="file-dropzone" role="button" tabindex="0" aria-label="Upload statement file (.qfx, .ofx, .csv, or .pdf)">
          <strong>Drop your .qfx, .ofx, .csv, or .pdf file here</strong>
          <span>or click to choose a file downloaded from ${safeName}</span>
        </div>
        <input type="file" id="file-input" accept=".qfx,.ofx,.csv,.fdx,.json,.pdf" hidden>
      </div>

      <div id="feedback-box" class="alert" role="status" aria-live="polite" hidden></div>
    </section>
  </main>

  <script type="application/json" id="meld-handoff-bootstrap">${bootstrapJson}</script>
  <script>
    (function () {
      var bootEl = document.getElementById('meld-handoff-bootstrap');
      if (!bootEl) return;
      var boot = JSON.parse(bootEl.textContent || '{}');
      var claimed = false;

      var connectingEl = document.getElementById('connecting-state');
      var chromiumSetupEl = document.getElementById('chromium-setup');
      var directDropEl = document.getElementById('direct-drop-flow');
      var templateWrap = document.getElementById('shared-fallback-template');
      var feedbackBox = document.getElementById('feedback-box');

      function setFeedback(text, kind) {
        feedbackBox.hidden = false;
        feedbackBox.className = 'alert ' + (kind || 'ok');
        feedbackBox.textContent = text;
      }

      window.addEventListener('message', function (ev) {
        if (ev.source !== window || !ev.data || typeof ev.data !== 'object') return;
        if (ev.data.source === 'meld-extension-claimed' && ev.data.sessionId === boot.sessionId) {
          claimed = true;
          connectingEl.hidden = false;
          chromiumSetupEl.hidden = true;
          directDropEl.hidden = true;
        }
      });

      // Broadcast bootstrap request so an already-loaded or newly-installed content script claims immediately
      function announceHandoff() {
        if (claimed) return;
        window.postMessage({ source: 'meld-handoff-page', sessionId: boot.sessionId }, '*');
      }
      announceHandoff();
      var announceTimer = setInterval(announceHandoff, 600);

      var ua = navigator.userAgent || '';
      var isFirefox = /Firefox\\//i.test(ua);
      var isSafariOnly = /Safari\\//i.test(ua) && !/Chrome\\/|Chromium\\/|CriOS\\/|Edg\\//i.test(ua);
      var isChromium = !isFirefox && !isSafariOnly;

      var extSchemeUrl = 'chrome://extensions';
      if (/Edg\\//i.test(ua)) extSchemeUrl = 'edge://extensions';
      else if (navigator.brave) extSchemeUrl = 'brave://extensions';

      var extUrlCode = document.getElementById('ext-url-code');
      var copyExtUrlBtn = document.getElementById('copy-ext-url-btn');
      if (extUrlCode) extUrlCode.textContent = extSchemeUrl;
      if (copyExtUrlBtn) copyExtUrlBtn.textContent = '2. Copy ' + extSchemeUrl;

      setTimeout(function () {
        if (claimed) return;
        connectingEl.hidden = true;
        var targetMount = isChromium
          ? document.getElementById('fallback-mount-chromium')
          : document.getElementById('fallback-mount-nonchromium');
        if (targetMount && templateWrap) {
          while (templateWrap.firstChild) {
            targetMount.appendChild(templateWrap.firstChild);
          }
        }
        if (isChromium) {
          chromiumSetupEl.hidden = false;
        } else {
          directDropEl.hidden = false;
        }
      }, 450);

      var revealBtn = document.getElementById('reveal-btn');
      if (revealBtn) {
        revealBtn.addEventListener('click', async function () {
          revealBtn.disabled = true;
          try {
            if (navigator.clipboard && boot.extensionDir) {
              await navigator.clipboard.writeText(boot.extensionDir).catch(function () {});
            }
            var res = await fetch(boot.apiBaseUrl + '/connect/browser-handoff/' + encodeURIComponent(boot.sessionId) + '/reveal-extension', {
              method: 'POST'
            });
            var data = await res.json().catch(function () { return {}; });
            if (data && data.revealed) {
              setFeedback('Opened Finder with the Meld extension folder highlighted (and copied the path to your clipboard).', 'ok');
            } else {
              setFeedback('Copied extension path to clipboard: ' + boot.extensionDir, 'ok');
            }
          } catch (err) {
            setFeedback('Extension folder path: ' + boot.extensionDir, 'ok');
          } finally {
            revealBtn.disabled = false;
          }
        });
      }

      if (copyExtUrlBtn) {
        copyExtUrlBtn.addEventListener('click', async function () {
          try {
            await navigator.clipboard.writeText(extSchemeUrl);
            copyExtUrlBtn.textContent = 'Copied ' + extSchemeUrl + ' — paste in a new tab';
          } catch {
            setFeedback('Open a new tab and go to ' + extSchemeUrl, 'ok');
          }
        });
      }

      var dropzone = document.getElementById('file-dropzone');
      var fileInput = document.getElementById('file-input');

      async function uploadSelectedFile(file) {
        if (!file) return;
        setFeedback('Importing ' + file.name + ' into Meld…', 'ok');
        try {
          var isPdf = file.name.toLowerCase().endsWith('.pdf') || file.type === 'application/pdf';
          var res;
          if (isPdf) {
            var fd = new FormData();
            fd.append('file', file, file.name);
            res = await fetch(boot.apiBaseUrl + '/connect/browser-handoff/' + encodeURIComponent(boot.sessionId) + '/upload-pdf', {
              method: 'POST',
              body: fd
            });
          } else {
            var text = await file.text();
            res = await fetch(boot.apiBaseUrl + '/connect/browser-handoff/' + encodeURIComponent(boot.sessionId) + '/upload-text', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                filename: file.name,
                content: text
              })
            });
          }
          var payload = await res.json().catch(function () { return {}; });
          if (!res.ok) {
            throw new Error(payload.error || ('Import failed (HTTP ' + res.status + ')'));
          }
          clearInterval(announceTimer);
          setFeedback('Imported into Meld: ' + (payload.accounts || 0) + ' account(s), ' + (payload.added || 0) + ' transaction(s), ' + (payload.holdings || 0) + ' holding(s). You can return to Meld.', 'ok');
        } catch (err) {
          setFeedback(err && err.message ? err.message : 'Could not import file.', 'error');
        }
      }

      if (dropzone && fileInput) {
        dropzone.addEventListener('click', function () { fileInput.click(); });
        dropzone.addEventListener('keydown', function (e) {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            fileInput.click();
          }
        });
        dropzone.addEventListener('dragover', function (e) {
          e.preventDefault();
          dropzone.classList.add('dragover');
        });
        dropzone.addEventListener('dragleave', function () {
          dropzone.classList.remove('dragover');
        });
        dropzone.addEventListener('drop', function (e) {
          e.preventDefault();
          dropzone.classList.remove('dragover');
          var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
          if (f) void uploadSelectedFile(f);
        });
        fileInput.addEventListener('change', function () {
          var f = fileInput.files && fileInput.files[0];
          if (f) void uploadSelectedFile(f);
          fileInput.value = '';
        });
      }
    })();
  </script>
</body>
</html>`;
}
