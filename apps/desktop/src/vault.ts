import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  buildTwoYearReplayUrls,
  executeSessionCapture,
  extractNextPaginationUrl,
  isSafeReadOnlyAccountUrl,
  type CapturedExportFile,
  type CapturedNetworkResponse,
  type CapturedTableSnapshot,
  type InstitutionRecipe,
  type SessionCaptureBundle,
} from '@meld/connect';
import type { DesktopVaultIpcReply, DesktopVaultIpcRequest } from '@meld/shared';
import {
  BrowserWindow,
  Menu,
   WebContentsView,
  app,
  clipboard,
  session,
  shell,
  type DownloadItem,
  type MenuItemConstructorOptions,
  type WebContents,
} from 'electron';
import { log } from './log';

const TOOLBAR_HEIGHT = 62;
const MAX_JSON_BYTES = 4 * 1024 * 1024;
const MAX_FINANCIAL_RESPONSES = 240;
const MAX_AUTOPILOT_ROUTES = 14;
const MAX_API_CURSOR_PAGES = 20;

type ToolbarUiState = {
  phase: 'signin' | 'scanning' | 'autopilot' | 'ready';
  headline: string;
  subline: string;
  ctaLabel: string | null;
  autoImport: boolean;
  passwordAppLabel: string | null;
};

type CandidateLink = {
  url: string;
  label: string;
};

type DomInspectionSnapshot = {
  pageUrl: string;
  pageTitle: string;
  isAuthScreen: boolean;
  tables: CapturedTableSnapshot[];
  accountCards: NonNullable<SessionCaptureBundle['accountCards']>;
  liabilityCards: NonNullable<SessionCaptureBundle['liabilityCards']>;
  candidateLinks: CandidateLink[];
  exportLinks: { url: string; format: 'qfx' | 'ofx' | 'csv' }[];
};

type ObservedApiRequest = {
  url: string;
  headers: Record<string, string>;
};

const SAFE_REPLAY_HEADER_RE =
  /^(accept|accept-language|x-csrf-token|x-xsrf-token|csrf-token|authorization|x-requested-with|x-app-.*|x-client-.*)$/i;

type DetectedPasswordApp = {
  label: string;
  appPath: string;
};

/**
 * Detects an explicitly installed third-party desktop password manager app in `/Applications`.
 * Never falls back to macOS's preinstalled `/System/Applications/Passwords.app` so users of
 * browser-based password managers (Bitwarden, RoboForm, etc.) aren't shown "Open Apple Passwords".
 */
function detectInstalledPasswordManager(): DetectedPasswordApp | null {
  if (process.platform === 'darwin') {
    const candidates: DetectedPasswordApp[] = [
      { label: '1Password', appPath: '/Applications/1Password.app' },
      { label: 'Bitwarden', appPath: '/Applications/Bitwarden.app' },
      { label: 'RoboForm', appPath: '/Applications/RoboForm.app' },
      { label: 'Proton Pass', appPath: '/Applications/Proton Pass.app' },
      { label: 'Dashlane', appPath: '/Applications/Dashlane.app' },
      { label: 'NordPass', appPath: '/Applications/NordPass.app' },
      { label: 'KeePassXC', appPath: '/Applications/KeePassXC.app' },
      { label: 'Keeper', appPath: '/Applications/Keeper Password Manager.app' },
    ];
    for (const c of candidates) {
      if (existsSync(c.appPath)) return c;
    }
  }
  return null;
}

/**
 * Strips `Electron/...` and `Meld/...` tokens from the session User-Agent so banks render standard
 * HTML `autocomplete="username"` / `autocomplete="current-password"` fields and WebAuthn Passkeys.
 */
function cleanBrowserUserAgent(rawUa: string): string {
  return rawUa
    .replace(/\s*\b(?:Electron|Meld)\/[^\s]+/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Isolated Electron Vault session manager with native Password Manager compatibility and hands-free
 * Post-Login 2-Year & Investment Autopilot.
 *
 * Key Password-Manager & Autofill Invariants:
 *  1. The bank's `https://` page runs directly in the `BrowserWindow`'s PRIMARY `win.webContents`
 *     (offset below the 62px `toolbarView`)—so macOS `Edit` shortcuts (`⌘V` Paste, `⌘C`, `⌘X`, `⌘A`),
 *     1Password Universal Autofill (`⌘\`), Apple Passwords / macOS Accessibility AutoFill, Bitwarden
 *     Desktop, and WebAuthn Passkeys inspect the root window and immediately see the real bank URL
 *     and `<input type="password">` fields.
 *  2. `app.setAccessibilitySupportEnabled(true)` is enabled so Chromium exposes the full `AXWebArea`,
 *     `AXURL`, and `AXSecureTextField` tree to desktop password managers.
 *  3. Includes a full native right-click context menu (`Paste`, `Type from Clipboard` to bypass bank
 *     `onpaste` blocks, and 1-click `Open 1Password / Apple Passwords`) plus sign-in toolbar helpers.
 *  4. Off-screen Autopilot crawling uses a separate hidden `BrowserWindow` created ONLY after login
 *     completes, keeping the sign-in window's focus and accessibility tree 100% clean.
 */
export class VaultManager {
  handleApiMessage(msg: unknown, reply: (msg: DesktopVaultIpcReply) => void) {
    if (!msg || typeof msg !== 'object' || !('type' in msg)) return;
    const req = msg as DesktopVaultIpcRequest;

    if (req.type === 'vault-open-external') {
      try {
        const parsed = new URL(req.url);
        const isSafeLocal =
          parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
        const isHttps = parsed.protocol === 'https:';
        if (!isSafeLocal && !isHttps) {
          reply({ type: 'vault-reply', id: req.id, ok: false, error: 'Blocked unsafe external URL scheme.' });
          return;
        }
        void shell
          .openExternal(req.url)
          .then(() => reply({ type: 'vault-reply', id: req.id, ok: true }))
          .catch((err) =>
            reply({
              type: 'vault-reply',
              id: req.id,
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            }),
          );
      } catch (err) {
        reply({
          type: 'vault-reply',
          id: req.id,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    if (req.type === 'vault-reveal-path') {
      try {
        clipboard.writeText(req.targetPath);
        if (existsSync(req.targetPath)) {
          shell.showItemInFolder(req.targetPath);
        }
        reply({ type: 'vault-reply', id: req.id, ok: true });
      } catch (err) {
        reply({
          type: 'vault-reply',
          id: req.id,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    if (req.type !== 'vault-open') return;

    void this.openVaultWindow(req.partitionId, req.recipe)
      .then((capture) => reply({ type: 'vault-reply', id: req.id, ok: true, capture }))
      .catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        const switchToBrowser = message === 'SWITCH_TO_BROWSER';
        const cancelled = switchToBrowser || /closed before syncing|cancelled/i.test(message);
        reply({ type: 'vault-reply', id: req.id, ok: false, cancelled, switchToBrowser, error: message });
      });
  }

  private openVaultWindow(partitionId: string, recipe: InstitutionRecipe): Promise<SessionCaptureBundle> {
    return new Promise<SessionCaptureBundle>((resolve, reject) => {
      // Enable Chromium's native Accessibility tree (`AXWebArea`, `AXURL`, `AXSecureTextField`) so
      // 1Password Universal Autofill (⌘\), macOS Passwords, and Bitwarden Desktop detect login inputs.
      try {
        app.setAccessibilitySupportEnabled(true);
      } catch {
        // Ignore on platforms where accessibility toggle is managed by OS
      }

      const safePartition = `persist:meld-vault-${partitionId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
      const bankSession = session.fromPartition(safePartition);
      bankSession.setUserAgent(cleanBrowserUserAgent(bankSession.getUserAgent()));

      const passwordApp = detectInstalledPasswordManager();

      const exportsCaptured: CapturedExportFile[] = [];
      const fetchedExportUrls = new Set<string>();
      const networkCaptured: CapturedNetworkResponse[] = [];
      const seenNetworkUrls = new Set<string>();
      const observedGetApis = new Map<string, ObservedApiRequest>();
      const replayedApiUrls = new Set<string>();
      const discoveredRawAccountIds = new Set<string>();

      const accumulatedCards = new Map<string, NonNullable<SessionCaptureBundle['accountCards']>[number]>();
      const accumulatedTables = new Map<string, CapturedTableSnapshot>();
      const accumulatedLiabilities = new Map<string, NonNullable<SessionCaptureBundle['liabilityCards']>[number]>();
      const queuedRoutes = new Map<string, string>();
      const visitedRoutes = new Set<string>();

      let latestPageUrl = recipe.loginUrl;
      let latestPageTitle = recipe.name;
      let isAuthScreen = true;
      let inspectingDom = false;
      let autopilotRunning = false;
      let autopilotCompleted = false;
      let autopilotProgressNote = '';
      let autoImportEnabled = true;
      let settled = false;
      let workerWin: BrowserWindow | null = null;

      const primaryDomain = recipe.domains[0] ?? new URL(recipe.loginUrl).hostname;

      // IMPORTANT: `win.webContents` IS the bank page itself so OS password managers, Edit -> Paste (⌘V),
      // and WebAuthn Passkeys target the primary webContents of the window directly.
      const win = new BrowserWindow({
        width: 1180,
        height: 840,
        minWidth: 720,
        minHeight: 560,
        title: `${recipe.name} — ${primaryDomain}`,
        autoHideMenuBar: true,
        webPreferences: {
          session: bankSession,
          sandbox: true,
          contextIsolation: true,
          spellcheck: false,
        },
      });

      const bankContents = win.webContents;
      const primaryBankView = win.contentView.children[0];

      // Top 62px Meld status & action bar runs in its own isolated child WebContentsView
      const toolbarView = new WebContentsView({
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
        },
      });
      win.contentView.addChildView(toolbarView);

      let layingOut = false;
      const layoutViews = () => {
        if (layingOut || win.isDestroyed()) return;
        layingOut = true;
        try {
          const [width = 1180, height = 840] = win.getContentSize();
          const w = Math.max(100, width);
          const bankHeight = Math.max(100, height - TOOLBAR_HEIGHT);
          toolbarView.setBounds({ x: 0, y: 0, width: w, height: TOOLBAR_HEIGHT });
          if (primaryBankView) {
            const cur = primaryBankView.getBounds();
            if (cur.x !== 0 || cur.y !== TOOLBAR_HEIGHT || cur.width !== w || cur.height !== bankHeight) {
              primaryBankView.setBounds({ x: 0, y: TOOLBAR_HEIGHT, width: w, height: bankHeight });
            }
          }
        } finally {
          layingOut = false;
        }
      };
      layoutViews();
      win.on('resize', layoutViews);
      primaryBankView?.on('bounds-changed', layoutViews);

      // Keep the window title aligned with the active bank hostname so 1Password / Bitwarden / KeePassXC
      // domain matchers always recognize the institution domain.
      const syncWindowTitleToDomain = (urlStr?: string) => {
        if (win.isDestroyed()) return;
        try {
          const host = new URL(urlStr || bankContents.getURL() || recipe.loginUrl).hostname.replace(/^www\./, '');
          const pageTitle = bankContents.getTitle()?.trim();
          win.setTitle(pageTitle ? `${pageTitle} — ${host}` : `${recipe.name} — ${host}`);
        } catch {
          win.setTitle(`${recipe.name} — ${primaryDomain}`);
        }
      };
      bankContents.on('page-title-updated', (event) => {
        event.preventDefault();
        syncWindowTitleToDomain();
      });
      bankContents.on('did-navigate', (_e, url) => {
        layoutViews();
        syncWindowTitleToDomain(url);
      });

      // Helper that types or pastes clipboard text directly into the focused input in `bankContents`
      // (using `insertText` fallback so even bank forms that block `onpaste` in JS accept passwords!).
      const pasteOrTypeClipboardIntoBank = async (forceType = false) => {
        if (win.isDestroyed() || bankContents.isDestroyed()) return;
        const text = await clipboard.readText();
        if (!text || win.isDestroyed() || bankContents.isDestroyed()) return;
        bankContents.focus();
        try {
          await bankContents.executeJavaScript(
            `(() => {
              const active = document.activeElement;
              if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)) return;
              const isVis = (el) => {
                const r = el.getBoundingClientRect();
                return r.width > 4 && r.height > 4 && getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none';
              };
              const inputs = Array.from(document.querySelectorAll('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="submit"]):not([type="button"])')).filter(isVis);
              const emptyTarget = inputs.find((i) => !i.value) || inputs[0];
              if (emptyTarget) emptyTarget.focus();
            })()`,
            true,
          );
        } catch {
          // Proceed with focus as-is if frame is cross-origin
        }
        if (forceType) {
          await bankContents.insertText(text);
        } else {
          bankContents.paste();
        }
      };

      const openPasswordManagerApp = () => {
        if (!passwordApp) return;
        void shell.openPath(passwordApp.appPath).catch(() => {});
      };

      // Native right-click context menu on the bank page (Cut, Copy, Paste, Type Clipboard, Open Password Manager)
      bankContents.on('context-menu', async (_event, params) => {
        if (win.isDestroyed() || bankContents.isDestroyed()) return;
        const clipText = await clipboard.readText();
        if (win.isDestroyed() || bankContents.isDestroyed()) return;
        const items: MenuItemConstructorOptions[] = [];

        if (params.isEditable) {
          items.push(
            {
              label: 'Paste',
              accelerator: 'CmdOrCtrl+V',
              enabled: clipText.length > 0,
              click: () => void pasteOrTypeClipboardIntoBank(false),
            },
            {
              label: 'Type from Clipboard (Bypass Paste Block)',
              enabled: clipText.length > 0,
              click: () => void pasteOrTypeClipboardIntoBank(true),
            },
            { type: 'separator' },
            { label: 'Cut', accelerator: 'CmdOrCtrl+X', enabled: params.editFlags.canCut, click: () => bankContents.cut() },
            { label: 'Copy', accelerator: 'CmdOrCtrl+C', enabled: params.editFlags.canCopy, click: () => bankContents.copy() },
            { label: 'Select All', accelerator: 'CmdOrCtrl+A', click: () => bankContents.selectAll() },
          );
          if (passwordApp) {
            items.push(
              { type: 'separator' },
              {
                label: `Open ${passwordApp.label}…`,
                click: () => openPasswordManagerApp(),
              },
            );
          }
          items.push(
            { type: 'separator' },
            {
              label: 'Sign in with Default Browser (Bitwarden / RoboForm)…',
              click: () => cancelSync('SWITCH_TO_BROWSER'),
            },
          );
        } else if (params.selectionText) {
          items.push({
            label: 'Copy',
            accelerator: 'CmdOrCtrl+C',
            click: () => bankContents.copy(),
          });
        }

        if (items.length > 0) {
          Menu.buildFromTemplate(items).popup({ window: win });
        }
      });

      const buildCurrentBundle = (): SessionCaptureBundle => ({
        provider: 'vault',
        pageUrl: latestPageUrl || recipe.loginUrl,
        pageTitle: latestPageTitle,
        exports: exportsCaptured,
        network: networkCaptured,
        tables: [...accumulatedTables.values()],
        accountCards: [...accumulatedCards.values()],
        liabilityCards: [...accumulatedLiabilities.values()],
      });

      const computeLiveCounts = () => {
        try {
          const preview = executeSessionCapture(buildCurrentBundle(), recipe);
          for (const a of preview.accounts) {
            if (a.externalId.startsWith(`tap_acct:${recipe.id}:`)) {
              discoveredRawAccountIds.add(a.externalId.slice(`tap_acct:${recipe.id}:`.length));
            }
          }
          return {
            accountCount: preview.accounts.length,
            transactionCount: preview.transactions.length,
            holdingCount: preview.holdings.length,
            invTxnCount: preview.investmentTransactions.length,
          };
        } catch {
          return { accountCount: 0, transactionCount: 0, holdingCount: 0, invTxnCount: 0 };
        }
      };

      const formatCountParts = (counts: ReturnType<typeof computeLiveCounts>): string => {
        const parts: string[] = [];
        if (counts.accountCount > 0) parts.push(`${counts.accountCount} account${counts.accountCount === 1 ? '' : 's'}`);
        const totalActivity = counts.transactionCount + counts.invTxnCount;
        if (totalActivity > 0) parts.push(`${totalActivity} transaction${totalActivity === 1 ? '' : 's'}`);
        if (counts.holdingCount > 0) parts.push(`${counts.holdingCount} holding${counts.holdingCount === 1 ? '' : 's'}`);
        return parts.join(' · ');
      };

      const pushToolbarState = () => {
        if (win.isDestroyed() || toolbarView.webContents.isDestroyed() || settled) return;
        const counts = computeLiveCounts();
        const totalFound = counts.accountCount + counts.transactionCount + counts.holdingCount + counts.invTxnCount;
        const summary = formatCountParts(counts);
        let ui: ToolbarUiState;

        if (autopilotRunning) {
          ui = {
            phase: 'autopilot',
            headline: autopilotProgressNote || 'Syncing 2-year history & investments…',
            subline: summary
              ? `${summary} collected so far — Meld is gathering all accounts automatically.`
              : 'Gathering your accounts, 24-month history, and investment positions…',
            ctaLabel: 'Import Now',
            autoImport: autoImportEnabled,
            passwordAppLabel: null,
          };
        } else if (totalFound > 0) {
          ui = {
            phase: 'ready',
            headline: `Ready: ${summary}`,
            subline: autopilotCompleted
              ? 'Full multi-account history & investment details are ready to save.'
              : 'Click Import to Meld to save directly to your computer.',
            ctaLabel: 'Import to Meld',
            autoImport: autoImportEnabled,
            passwordAppLabel: null,
          };
        } else if (isAuthScreen) {
          const autofillHint =
            passwordApp?.label === '1Password'
              ? 'Press ⌘\\ for 1Password, click Use My Browser for Bitwarden/RoboForm extensions, or paste with ⌘V.'
              : 'Using Bitwarden, RoboForm, or a browser extension? Click Use My Browser — or paste with ⌘V.';
          ui = {
            phase: 'signin',
            headline: `Sign in to ${recipe.name}`,
            subline: autofillHint,
            ctaLabel: null,
            autoImport: autoImportEnabled,
            passwordAppLabel: passwordApp?.label ?? null,
          };
        } else {
          ui = {
            phase: 'scanning',
            headline: `Connecting your ${recipe.name} accounts…`,
            subline: 'Waiting for your Accounts Overview page to finish loading…',
            ctaLabel: 'Try Import',
            autoImport: autoImportEnabled,
            passwordAppLabel: null,
          };
        }

        void toolbarView.webContents
          .executeJavaScript(`window.__setToolbarState && window.__setToolbarState(${JSON.stringify(ui)});`)
          .catch(() => {});
      };

      const ingestNetworkJson = (url: string, parsed: unknown): boolean => {
        if (!parsed || typeof parsed !== 'object') return false;
        try {
          const probe = executeSessionCapture(
            {
              provider: 'vault',
              pageUrl: url,
              network: [{ url, json: parsed }],
            },
            recipe,
          );
          for (const a of probe.accounts) {
            if (a.externalId.startsWith(`tap_acct:${recipe.id}:`)) {
              discoveredRawAccountIds.add(a.externalId.slice(`tap_acct:${recipe.id}:`.length));
            }
          }
          const yieldsFinancialData =
            probe.accounts.length > 0 ||
            probe.transactions.length > 0 ||
            probe.holdings.length > 0 ||
            probe.investmentTransactions.length > 0;

          if (yieldsFinancialData) {
            const dedupeKey = `${url}|${JSON.stringify(parsed).length}`;
            if (!seenNetworkUrls.has(dedupeKey)) {
              seenNetworkUrls.add(dedupeKey);
              if (networkCaptured.length >= MAX_FINANCIAL_RESPONSES) networkCaptured.shift();
              networkCaptured.push({ url, json: parsed });
              pushToolbarState();
            }
            return true;
          }
        } catch {
          // Ignore malformed payloads
        }
        return false;
      };

      const mergeDomSnapshot = (snap: DomInspectionSnapshot, isMainView: boolean) => {
        if (isMainView) {
          if (snap.pageUrl) latestPageUrl = snap.pageUrl;
          if (snap.pageTitle) latestPageTitle = snap.pageTitle;
          isAuthScreen = snap.isAuthScreen;
        }

        for (const card of snap.accountCards ?? []) {
          const key = (card.mask ?? card.name).toLowerCase();
          accumulatedCards.set(key, card);
        }
        for (const tbl of snap.tables ?? []) {
          if (tbl.headers.length < 2 || tbl.rows.length === 0) continue;
          const firstRow = (tbl.rows[0] ?? []).slice(0, 3).join('|');
          const lastRow = (tbl.rows[tbl.rows.length - 1] ?? []).slice(0, 3).join('|');
          const key = `${tbl.accountMaskHint ?? ''}|${tbl.headers.join('|')}|${tbl.rows.length}|${firstRow}|${lastRow}`;
          accumulatedTables.set(key, tbl);
        }
        for (const liab of snap.liabilityCards ?? []) {
          const key = (liab.accountMaskHint ?? liab.accountNameHint ?? 'primary').toLowerCase();
          accumulatedLiabilities.set(key, liab);
        }
        if (snap.pageUrl && snap.pageUrl.startsWith('https://')) {
          // Seed curated brokerage deep links (Holdings, Activity, Cost Basis) once signed in
          if (!snap.isAuthScreen && Array.isArray(recipe.autopilotRoutes)) {
            for (const seed of recipe.autopilotRoutes) {
              if (!visitedRoutes.has(seed.url) && !queuedRoutes.has(seed.url)) {
                queuedRoutes.set(seed.url, seed.label);
              }
            }
          }
          for (const cand of snap.candidateLinks ?? []) {
            const safeUrl = isSafeReadOnlyAccountUrl(cand.url, snap.pageUrl, cand.label, recipe.domains);
            if (safeUrl && !visitedRoutes.has(safeUrl) && queuedRoutes.size < MAX_AUTOPILOT_ROUTES * 2) {
              queuedRoutes.set(safeUrl, cand.label || 'Account');
            }
          }
          for (const exp of snap.exportLinks ?? []) {
            try {
              const resolved = new URL(exp.url, snap.pageUrl);
              if (resolved.origin === new URL(snap.pageUrl).origin) {
                void fetchExportInSession(bankContents, resolved.toString(), exp.format);
              }
            } catch {
              // Ignore invalid export hrefs
            }
          }
        }
      };

      const fetchExportInSession = async (
        contents: WebContents,
        exportUrl: string,
        format: 'qfx' | 'ofx' | 'csv',
      ) => {
        if (settled || fetchedExportUrls.has(exportUrl) || contents.isDestroyed()) return;
        fetchedExportUrls.add(exportUrl);
        try {
          const content = (await contents.executeJavaScript(
            `fetch(${JSON.stringify(exportUrl)}, { credentials: 'include' }).then(r => r.ok ? r.text() : null).catch(() => null)`,
            true,
          )) as string | null;
          if (content && content.length > 24 && content.length < 10_000_000) {
            exportsCaptured.push({
              format,
              url: exportUrl,
              filename: new URL(exportUrl).pathname.split('/').pop() || `autopilot.${format}`,
              content,
            });
            pushToolbarState();
          }
        } catch {
          // Ignore failed direct export probes
        }
      };

      const fetchJsonInSession = async (
        contents: WebContents,
        targetUrl: string,
        headers: Record<string, string>,
      ): Promise<unknown | null> => {
        if (settled || contents.isDestroyed()) return null;
        try {
          const currentOrigin = new URL(contents.getURL()).origin;
          if (new URL(targetUrl).origin !== currentOrigin) return null;
        } catch {
          return null;
        }
        try {
          return (await contents.executeJavaScript(
            `fetch(${JSON.stringify(targetUrl)}, { method: 'GET', credentials: 'include', headers: ${JSON.stringify(headers)} }).then(r => r.ok ? r.json() : null).catch(() => null)`,
            true,
          )) as unknown | null;
        } catch {
          return null;
        }
      };

      const runApiTwoYearBackfill = async (contents: WebContents) => {
        const rawAcctIds = [...discoveredRawAccountIds];
        const twoYearsAgoIso = new Date(Date.now() - 730 * 86_400_000).toISOString().slice(0, 10);

        for (const [obsUrl, obsReq] of [...observedGetApis.entries()]) {
          if (settled) return;
          const replayTargets = buildTwoYearReplayUrls(obsUrl, rawAcctIds);
          for (const targetUrl of replayTargets) {
            if (settled || replayedApiUrls.has(targetUrl)) continue;
            replayedApiUrls.add(targetUrl);

            let curUrl: string | null = targetUrl;
            let pageDepth = 0;
            while (curUrl && pageDepth < MAX_API_CURSOR_PAGES && !settled) {
              pageDepth++;
              const json = await fetchJsonInSession(contents, curUrl, obsReq.headers);
              if (!json) break;
              const yielded = ingestNetworkJson(curUrl, json);
              if (!yielded) break;

              try {
                const probe = executeSessionCapture(
                  { provider: 'vault', pageUrl: curUrl, network: [{ url: curUrl, json }] },
                  recipe,
                );
                const allDates = [
                  ...probe.transactions.map((t) => t.date),
                  ...probe.investmentTransactions.map((t) => t.date),
                ].sort();
                if (allDates.length > 0 && allDates[0]! <= twoYearsAgoIso) break;
              } catch {}

              const nextPage = extractNextPaginationUrl(curUrl, json);
              if (!nextPage || replayedApiUrls.has(nextPage)) break;
              replayedApiUrls.add(nextPage);
              curUrl = nextPage;
            }
          }
        }
      };

      // Tier 2: Out-of-band CDP Network tap helper
      const attachCdpNetworkTap = (contents: WebContents) => {
        const reqMeta = new Map<string, { url: string; method: string; headers: Record<string, string> }>();
        const jsonReqIds = new Map<string, { url: string; method: string; headers: Record<string, string> }>();
        try {
          contents.debugger.attach('1.3');
          void contents.debugger.sendCommand('Network.enable', {
            maxPostDataSize: 0,
            maxResourceBufferSize: MAX_JSON_BYTES,
          });
          contents.debugger.on('message', (_event, method, params: Record<string, unknown>) => {
            if (method === 'Network.requestWillBeSent') {
              const req = (params.request ?? {}) as Record<string, unknown>;
              const reqMethod = String(req.method ?? 'GET').toUpperCase();
              const url = String(req.url ?? '');
              const rawHeaders = (req.headers ?? {}) as Record<string, unknown>;
              const safeHeaders: Record<string, string> = {};
              for (const [hk, hv] of Object.entries(rawHeaders)) {
                if (SAFE_REPLAY_HEADER_RE.test(hk) && typeof hv === 'string') {
                  safeHeaders[hk] = hv;
                }
              }
              reqMeta.set(String(params.requestId ?? ''), { url, method: reqMethod, headers: safeHeaders });
            } else if (method === 'Network.responseReceived') {
              const reqId = String(params.requestId ?? '');
              const meta = reqMeta.get(reqId);
              reqMeta.delete(reqId);
              const response = (params.response ?? {}) as Record<string, unknown>;
              const mime = String(response.mimeType ?? '').toLowerCase();
              const url = String(response.url ?? meta?.url ?? '');
              const type = String(params.type ?? '');
              if (
                (type === 'XHR' || type === 'Fetch') &&
                (mime.includes('json') ||
                  /\b(graphql|api|accounts|transactions|positions|holdings|activity|summary|history|portfolio|trades)\b/i.test(url))
              ) {
                jsonReqIds.set(reqId, meta ?? { url, method: 'GET', headers: {} });
              }
            } else if (method === 'Network.loadingFinished') {
              const reqId = String(params.requestId ?? '');
              const meta = jsonReqIds.get(reqId);
              if (!meta) return;
              jsonReqIds.delete(reqId);
              const encodedLen = Number(params.encodedDataLength ?? 0);
              if (encodedLen > MAX_JSON_BYTES) return;

              void contents.debugger
                .sendCommand('Network.getResponseBody', { requestId: reqId })
                .then((res: { body?: string; base64Encoded?: boolean }) => {
                  if (!res?.body) return;
                  const raw = res.base64Encoded ? Buffer.from(res.body, 'base64').toString('utf8') : res.body;
                  const parsed = JSON.parse(raw) as unknown;
                  const yielded = ingestNetworkJson(meta.url, parsed);
                  if (yielded && meta.method === 'GET') {
                    observedGetApis.set(meta.url, { url: meta.url, headers: meta.headers });
                  }
                })
                .catch(() => {});
            }
          });
        } catch (err) {
          log('vault', `CDP network tap unavailable: ${(err as Error).message}`);
        }
      };
      attachCdpNetworkTap(bankContents);

      const ensureHiddenWorkerWindow = (): BrowserWindow => {
        if (workerWin && !workerWin.isDestroyed()) return workerWin;
        workerWin = new BrowserWindow({
          show: false,
          width: 1180,
          height: 780,
          webPreferences: {
            session: bankSession,
            sandbox: true,
            contextIsolation: true,
          },
        });
        workerWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        workerWin.webContents.on('will-navigate', (event, url) => {
          if (!url.startsWith('https://')) event.preventDefault();
        });
        attachCdpNetworkTap(workerWin.webContents);
        return workerWin;
      };

      const loadWorkerUrlWithTimeout = (worker: BrowserWindow, url: string, timeoutMs = 5500): Promise<void> =>
        new Promise((done) => {
          if (settled || worker.isDestroyed() || worker.webContents.isDestroyed()) {
            done();
            return;
          }
          let finished = false;
          const finish = () => {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            if (!worker.isDestroyed() && !worker.webContents.isDestroyed()) {
              worker.webContents.off('did-finish-load', onLoad);
              worker.webContents.off('did-fail-load', onLoad);
            }
            done();
          };
          const onLoad = () => setTimeout(finish, 850);
          const timer = setTimeout(finish, timeoutMs);
          worker.webContents.once('did-finish-load', onLoad);
          worker.webContents.once('did-fail-load', onLoad);
          void worker.webContents.loadURL(url).catch(() => finish());
        });

      const prioritizeQueuedRoute = (): [string, string] | null => {
        const entries = [...queuedRoutes.entries()].filter(([u]) => !visitedRoutes.has(u));
        if (entries.length === 0) return null;
        entries.sort((a, b) => {
          const score = ([u, lbl]: [string, string]) => {
            const s = `${u} ${lbl}`;
            let pts = 0;
            if (/\d{4}\b/.test(lbl)) pts += 6;
            if (/\b(position|holding|portfolio|investment)\b/i.test(s)) pts += 5;
            if (/\b(activity|transaction|history)\b/i.test(s)) pts += 4;
            if (/\b(detail|account)\b/i.test(s)) pts += 2;
            return pts;
          };
          return score(b) - score(a);
        });
        return entries[0] ?? null;
      };

      const runPostLoginAutopilot = async () => {
        if (settled || autopilotRunning || autopilotCompleted) return;
        autopilotRunning = true;
        autopilotProgressNote = 'Syncing 2-year history & investments…';
        pushToolbarState();

        try {
          await new Promise((r) => setTimeout(r, 900));
          if (settled) return;

          try {
            const mainSnap = (await bankContents.executeJavaScript(
              DOM_EXTRACTION_SCRIPT,
              true,
            )) as DomInspectionSnapshot;
            if (mainSnap && typeof mainSnap === 'object') mergeDomSnapshot(mainSnap, true);
          } catch {}

          await runApiTwoYearBackfill(bankContents);

          const mainUrl = bankContents.getURL();
          if (mainUrl) visitedRoutes.add(mainUrl);

          let visitedCount = 0;
          if (queuedRoutes.size > 0 && !settled) {
            const worker = ensureHiddenWorkerWindow();
            while (!settled && visitedCount < MAX_AUTOPILOT_ROUTES && !worker.isDestroyed()) {
              const next = prioritizeQueuedRoute();
              if (!next) break;
              const [routeUrl, routeLabel] = next;
              queuedRoutes.delete(routeUrl);
              visitedRoutes.add(routeUrl);
              visitedCount++;

              const totalPlanned = Math.min(MAX_AUTOPILOT_ROUTES, visitedCount + queuedRoutes.size);
              const cleanLabel = routeLabel.slice(0, 36);
              autopilotProgressNote = `Syncing ${cleanLabel} (${visitedCount} of ${totalPlanned})…`;
              pushToolbarState();

              await loadWorkerUrlWithTimeout(worker, routeUrl);
              if (settled || worker.isDestroyed() || worker.webContents.isDestroyed()) break;

              for (let pageStep = 0; pageStep < 10 && !settled; pageStep++) {
                try {
                  const snap = (await worker.webContents.executeJavaScript(
                    DOM_EXTRACTION_SCRIPT,
                    true,
                  )) as DomInspectionSnapshot;
                  if (snap && typeof snap === 'object') {
                    mergeDomSnapshot(snap, false);
                    pushToolbarState();
                  }

                  const advanced = (await worker.webContents.executeJavaScript(
                    buildExpandAndPaginateScript(pageStep === 0),
                    true,
                  )) as boolean;
                  if (!advanced) break;
                  await new Promise((r) => setTimeout(r, 550));
                } catch {
                  break;
                }
              }

              await runApiTwoYearBackfill(worker.webContents);
            }
          }

          autopilotCompleted = true;
        } finally {
          autopilotRunning = false;
          pushToolbarState();
        }

        if (!settled && autoImportEnabled) {
          const finalCounts = computeLiveCounts();
          if (finalCounts.accountCount > 0 || finalCounts.holdingCount > 0 || finalCounts.transactionCount > 0) {
            const summary = formatCountParts(finalCounts);
            if (!toolbarView.webContents.isDestroyed()) {
              void toolbarView.webContents
                .executeJavaScript(
                  `window.__setToolbarState && window.__setToolbarState(${JSON.stringify({
                    phase: 'ready',
                    headline: `Complete! Importing ${summary}…`,
                    subline: 'Saving directly to your computer and closing window…',
                    ctaLabel: 'Importing…',
                    autoImport: true,
                    passwordAppLabel: null,
                  } satisfies ToolbarUiState)});`,
                )
                .catch(() => {});
            }
            await new Promise((r) => setTimeout(r, 750));
            if (!settled) void finishSync();
          }
        }
      };

      const inspectMainDomQuietly = async () => {
        if (settled || inspectingDom || win.isDestroyed() || bankContents.isDestroyed()) return;
        if (bankContents.isLoadingMainFrame()) return;
        const currentUrl = bankContents.getURL();
        if (!currentUrl || !currentUrl.startsWith('https://')) return;

        inspectingDom = true;
        try {
          const snap = (await bankContents.executeJavaScript(
            DOM_EXTRACTION_SCRIPT,
            true,
          )) as DomInspectionSnapshot;
          if (snap && typeof snap === 'object') {
            mergeDomSnapshot(snap, true);
            pushToolbarState();

            const counts = computeLiveCounts();
            const hasAuthenticatedData =
              !snap.isAuthScreen &&
              (counts.accountCount > 0 || counts.holdingCount > 0 || queuedRoutes.size > 0);
            if (hasAuthenticatedData && !autopilotRunning && !autopilotCompleted) {
              void runPostLoginAutopilot();
            }
          }
        } catch {
          // Ignore cross-navigation execution races
        } finally {
          inspectingDom = false;
        }
      };

      const pollTimer = setInterval(() => {
        void inspectMainDomQuietly();
      }, 1600);

      bankContents.on('did-finish-load', () => {
        layoutViews();
        syncWindowTitleToDomain();
        bankContents.focus();
        pushToolbarState();
        void inspectMainDomQuietly();
      });
      bankContents.on('did-navigate-in-page', () => {
        syncWindowTitleToDomain();
        void inspectMainDomQuietly();
      });

      // Tier 1: Capture structured QFX / OFX / CSV / FDX downloads
      const onWillDownload = (_event: Electron.Event, item: DownloadItem) => {
        const filename = item.getFilename();
        const mime = item.getMimeType().toLowerCase();
        const lower = filename.toLowerCase();
        const format: CapturedExportFile['format'] | null =
          lower.endsWith('.qfx')
            ? 'qfx'
            : lower.endsWith('.ofx') || mime.includes('ofx')
              ? 'ofx'
              : lower.endsWith('.csv') || mime.includes('csv')
                ? 'csv'
                : lower.endsWith('.fdx') || lower.endsWith('.json')
                  ? 'fdx'
                  : null;
        if (!format) return;

        const tempDir = mkdtempSync(path.join(tmpdir(), 'meld-vault-dl-'));
        const savePath = path.join(tempDir, filename.replace(/[^a-zA-Z0-9._-]/g, '_'));
        item.setSavePath(savePath);
        item.once('done', (_e, state) => {
          try {
            if (state === 'completed') {
              const content = readFileSync(savePath, 'utf8');
              exportsCaptured.push({ format, url: item.getURL(), filename, content });
              log('vault', `Captured ${format.toUpperCase()} download (${filename}) from ${recipe.name}`);
              pushToolbarState();
            }
          } catch (err) {
            log('vault', `Reading downloaded file failed: ${(err as Error).message}`);
          } finally {
            rmSync(tempDir, { recursive: true, force: true });
          }
        });
      };
      bankSession.on('will-download', onWillDownload);

      // Enforce HTTPS-only navigation in the bank viewport
      bankContents.setWindowOpenHandler(({ url }) => {
        if (url.startsWith('https://')) {
          void bankContents.loadURL(url);
        }
        return { action: 'deny' };
      });
      bankContents.on('will-navigate', (event, url) => {
        if (!url.startsWith('https://')) {
          event.preventDefault();
        }
      });

      const cleanup = () => {
        clearInterval(pollTimer);
        bankSession.off('will-download', onWillDownload);
        for (const contents of [bankContents, workerWin?.webContents]) {
          try {
            if (contents && !contents.isDestroyed() && contents.debugger.isAttached()) {
              contents.debugger.detach();
            }
          } catch {
            // Ignore detach races on window close
          }
        }
        try {
          if (workerWin && !workerWin.isDestroyed()) {
            workerWin.destroy();
          }
        } catch {}
        workerWin = null;
      };

      const finishSync = async () => {
        if (settled) return;
        settled = true;
        try {
          if (!bankContents.isDestroyed()) {
            const snap = (await bankContents.executeJavaScript(
              DOM_EXTRACTION_SCRIPT,
              true,
            )) as DomInspectionSnapshot;
            if (snap && typeof snap === 'object') mergeDomSnapshot(snap, true);
          }
        } catch (err) {
          log('vault', `Final DOM snapshot skipped: ${(err as Error).message}`);
        }

        const finalBundle = buildCurrentBundle();
        cleanup();
        if (!win.isDestroyed()) win.close();
        resolve(finalBundle);
      };

      const cancelSync = (reason = 'Vault window closed before syncing.') => {
        if (settled) return;
        settled = true;
        cleanup();
        if (!win.isDestroyed()) win.close();
        reject(new Error(reason));
      };

      // Trusted toolbar actions navigate `toolbarView` to `https://vault.meld.internal/{...}`
      toolbarView.webContents.on('will-navigate', (event, url) => {
        event.preventDefault();
        if (url === 'https://vault.meld.internal/sync') {
          void finishSync();
        } else if (url === 'https://vault.meld.internal/cancel') {
          cancelSync('Vault session cancelled.');
        } else if (url === 'https://vault.meld.internal/toggle-auto') {
          autoImportEnabled = !autoImportEnabled;
          pushToolbarState();
        } else if (url === 'https://vault.meld.internal/paste') {
          void pasteOrTypeClipboardIntoBank(true);
        } else if (url === 'https://vault.meld.internal/open-passwords') {
          openPasswordManagerApp();
          bankContents.focus();
        } else if (url === 'https://vault.meld.internal/switch-browser') {
          cancelSync('SWITCH_TO_BROWSER');
        }
      });

      win.on('closed', () => cancelSync('Vault window closed before syncing.'));

      void toolbarView.webContents.loadURL(renderToolbarHtml(recipe.name, passwordApp?.label ?? null));
      toolbarView.webContents.once('did-finish-load', () => {
        pushToolbarState();
      });
      void bankContents.loadURL(recipe.loginUrl);
    });
  }
}

function renderToolbarHtml(institutionName: string, passwordAppLabel: string | null): string {
  const safeName = institutionName.replace(/[<>&"]/g, '');
  const safePwLabel = (passwordAppLabel ?? '').replace(/[<>&"]/g, '');
  const html = `<!doctype html>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; user-select: none; }
  body {
    height: ${TOOLBAR_HEIGHT}px;
    padding: 0 18px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    font: 13px/1.35 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
    background: #0f172a;
    color: #f8fafc;
    border-bottom: 1px solid #1e293b;
    transition: background-color 180ms ease, border-color 180ms ease;
  }
  body[data-phase="autopilot"] {
    background: #0c1e3a;
    border-bottom-color: #1d4ed8;
  }
  body[data-phase="ready"] {
    background: #06281e;
    border-bottom-color: #065f46;
  }
  .left {
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
  }
  .badge {
    width: 28px;
    height: 28px;
    border-radius: 999px;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    background: rgba(148, 163, 184, 0.14);
    color: #cbd5e1;
  }
  body[data-phase="scanning"] .badge,
  body[data-phase="autopilot"] .badge {
    background: rgba(56, 189, 248, 0.18);
    color: #38bdf8;
  }
  body[data-phase="ready"] .badge {
    background: rgba(16, 185, 129, 0.22);
    color: #34d399;
  }
  .copy {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .headline {
    font-size: 13.5px;
    font-weight: 600;
    color: #f8fafc;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .subline {
    font-size: 12px;
    color: #94a3b8;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  body[data-phase="autopilot"] .subline {
    color: #bfdbfe;
  }
  body[data-phase="ready"] .subline {
    color: #a7f3d0;
  }
  .actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
  }
  a.btn {
    text-decoration: none;
    font-size: 12px;
    font-weight: 600;
    padding: 7px 12px;
    border-radius: 8px;
    cursor: pointer;
    transition: background-color 140ms ease, opacity 140ms ease;
    white-space: nowrap;
  }
  a.signin-tool {
    display: none;
    color: #e2e8f0;
    background: rgba(255, 255, 255, 0.1);
  }
  a.signin-tool:hover {
    background: rgba(255, 255, 255, 0.18);
  }
  body[data-phase="signin"] a.signin-tool.enabled {
    display: inline-flex;
  }
  a.auto-toggle {
    display: none;
    color: #bfdbfe;
    background: rgba(59, 130, 246, 0.18);
    font-size: 11.5px;
    padding: 7px 10px;
  }
  a.auto-toggle:hover {
    background: rgba(59, 130, 246, 0.28);
  }
  body[data-phase="autopilot"] a.auto-toggle {
    display: inline-flex;
  }
  a.cancel {
    color: #cbd5e1;
    background: rgba(255, 255, 255, 0.08);
  }
  a.cancel:hover {
    background: rgba(255, 255, 255, 0.14);
  }
  a.sync {
    display: none;
    color: #ffffff;
    background: #334155;
  }
  a.sync:hover {
    background: #475569;
  }
  body[data-phase="scanning"] a.sync,
  body[data-phase="autopilot"] a.sync {
    display: inline-flex;
  }
  body[data-phase="autopilot"] a.sync {
    background: #2563eb;
  }
  body[data-phase="autopilot"] a.sync:hover {
    background: #1d4ed8;
  }
  body[data-phase="ready"] a.sync {
    display: inline-flex;
    background: #10b981;
    color: #022c22;
    font-weight: 700;
    padding: 8px 16px;
  }
  body[data-phase="ready"] a.sync:hover {
    background: #34d399;
  }
  @keyframes spin {
    to { transform: rotate(360deg); }
  }
  .spinner {
    width: 14px;
    height: 14px;
    border: 2.2px solid rgba(56, 189, 248, 0.28);
    border-top-color: #38bdf8;
    border-radius: 999px;
    animation: spin 0.8s linear infinite;
  }
</style>
<body data-phase="signin">
  <div class="left">
    <div class="badge" id="icon">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
    </div>
    <div class="copy">
      <div class="headline" id="headline">Sign in to ${safeName}</div>
      <div class="subline" id="subline">Autofill or paste (⌘V) from your password manager, or right-click any field.</div>
    </div>
  </div>
  <div class="actions">
    <a class="btn signin-tool enabled" id="browserBtn" title="Opens in your default browser so Bitwarden, RoboForm, and browser extensions autofill normally" href="https://vault.meld.internal/switch-browser">Use My Browser</a>
    <a class="btn signin-tool ${safePwLabel ? 'enabled' : ''}" id="pwBtn" href="https://vault.meld.internal/open-passwords">${safePwLabel ? `Open ${safePwLabel}` : 'Passwords'}</a>
    <a class="btn signin-tool enabled" id="pasteBtn" title="Types clipboard into the focused input even if the bank blocks paste" href="https://vault.meld.internal/paste">Paste Clipboard</a>
    <a class="btn auto-toggle" id="autoBtn" href="https://vault.meld.internal/toggle-auto">Auto-finish: On</a>
    <a class="btn cancel" href="https://vault.meld.internal/cancel">Cancel</a>
    <a class="btn sync" id="syncBtn" href="https://vault.meld.internal/sync">Import to Meld</a>
  </div>
  <script>
    var ICONS = {
      signin: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
      scanning: '<span class="spinner"></span>',
      autopilot: '<span class="spinner"></span>',
      ready: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>'
    };
    window.__setToolbarState = function(st) {
      if (!st) return;
      document.body.setAttribute('data-phase', st.phase || 'signin');
      var h = document.getElementById('headline');
      var s = document.getElementById('subline');
      var ic = document.getElementById('icon');
      var btn = document.getElementById('syncBtn');
      var autoBtn = document.getElementById('autoBtn');
      var pwBtn = document.getElementById('pwBtn');
      if (h) h.textContent = st.headline || '';
      if (s) s.textContent = st.subline || '';
      if (ic) ic.innerHTML = ICONS[st.phase] || ICONS.signin;
      if (btn && st.ctaLabel) btn.textContent = st.ctaLabel;
      if (autoBtn) autoBtn.textContent = st.autoImport ? 'Auto-finish: On' : 'Auto-finish: Off';
      if (pwBtn) {
        if (st.passwordAppLabel) {
          pwBtn.textContent = 'Open ' + st.passwordAppLabel;
          pwBtn.classList.add('enabled');
        } else {
          pwBtn.classList.remove('enabled');
        }
      }
    };
  </script>
</body>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

function buildExpandAndPaginateScript(expandRange: boolean): string {
  return `(() => {
    const clean = (s) => (s || '').replace(/\\s+/g, ' ').trim();
    const isVisible = (el) => {
      if (!el || typeof el.getBoundingClientRect !== 'function') return false;
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) return false;
      const st = window.getComputedStyle(el);
      return st.visibility !== 'hidden' && st.display !== 'none';
    };

    if (${expandRange ? 'true' : 'false'}) {
      const selects = Array.from(document.querySelectorAll('select')).filter(isVisible);
      for (const sel of selects) {
        const opts = Array.from(sel.options);
        const target =
          opts.find((o) => /\\b(24\\s*months?|2\\s*years?|730\\s*days?|all\\s*transactions|all\\s*available|all\\s*activity|max)\\b/i.test(o.text)) ||
          opts.find((o) => /\\b(18\\s*months?|12\\s*months?|1\\s*year|365\\s*days?|last\\s*year)\\b/i.test(o.text));
        if (target && sel.value !== target.value) {
          sel.value = target.value;
          sel.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        }
      }
    }

    const forbidden = /\\b(logout|sign\\s*out|transfer|pay|zelle|wire|trade|buy|sell|submit|apply|open|close|delete|cancel)\\b/i;
    const controls = Array.from(
      document.querySelectorAll('button, a[role="button"], [aria-label*="Next" i], a[rel="next"], [class*="pagination" i] button, [class*="pagination" i] a'),
    ).filter(isVisible);

    for (const btn of controls) {
      if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') continue;
      const label = clean(btn.textContent + ' ' + (btn.getAttribute('aria-label') || ''));
      if (forbidden.test(label)) continue;
      if (/^(show\\s+more|load\\s+more|view\\s+more|more\\s+transactions|more\\s+activity|next(\\s+page)?|›|»)$/i.test(label) || /\\b(next\\s+page|load\\s+more\\s+transactions)\\b/i.test(label)) {
        btn.click();
        return true;
      }
    }
    return false;
  })()`;
}

const DOM_EXTRACTION_SCRIPT = `(() => {
  const clean = (s) => (s || '').replace(/\\s+/g, ' ').trim();
  const isVisible = (el) => {
    if (!el || typeof el.getBoundingClientRect !== 'function') return false;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    const st = window.getComputedStyle(el);
    return st.visibility !== 'hidden' && st.display !== 'none' && st.opacity !== '0';
  };

  const docs = [document];
  for (const frame of Array.from(document.querySelectorAll('iframe'))) {
    try {
      if (frame.contentDocument) docs.push(frame.contentDocument);
    } catch {}
  }

  const maskRe = /(?:[*•.…]{2,}|\\(\\s*[.…*•-]{2,}|ending\\s+in\\s+|[A-Za-z)]\\s+[-–—]\\s*|(?<![A-Za-z0-9:#])[xX]{2,4})(\\d{4})\\b/i;
  const txnNoiseRe = /(?:^\\s*\\d{1,2}[/-]\\d{1,2}(?:[/-]\\d{2,4})?\\b|\\b\\d{1,2}\\/\\d{1,2}\\/\\d{4}\\b|\\b(?:DES|INDN|CO\\s+ID|PPD\\s+ID|WEB\\s+ID|ORIG\\s+CO)\\s*:|\\bID:[xX*0-9]+|#\\s*[xX*]{3,}\\d{3,4}|\\b(?:WITHDRWL|ATM\\s+\\d{1,2}\\/\\d{1,2}|POS\\s+DEBIT|ACH\\s+DEBIT|ACH\\s+CREDIT|DIRECT\\s+DEP|RECURRING\\s+DEBIT|CHECK\\s+#\\d+)\\b)/i;
  const debitCheckcardRe = /\\b(check\\s*card|debit\\s*card|atm\\s*card)\\b/i;
  const balGlobalRe = /[+-]?\\$\\s*[0-9,]+\\.\\d{2}/g;
  const parseSimpleDollar = (str) => {
    const m = String(str || '').match(/([+-])?\\s*\\$\\s*([0-9,]+\\.\\d{2})/);
    if (!m) return null;
    const n = Number(m[2].replace(/,/g, ''));
    return Number.isFinite(n) ? (m[1] === '-' ? -n : n) : null;
  };
  const queryAllDeep = (root, selector, maxDepth = 6) => {
    const out = [];
    const seenEl = new Set();
    const visit = (node, depth) => {
      if (!node || depth > maxDepth || typeof node.querySelectorAll !== 'function') return;
      try {
        for (const el of node.querySelectorAll(selector)) {
          if (!seenEl.has(el)) { seenEl.add(el); out.push(el); }
        }
        for (const el of node.querySelectorAll('*')) {
          if (el.shadowRoot) visit(el.shadowRoot, depth + 1);
        }
      } catch {}
    };
    visit(root, 0);
    return out;
  };
  const isInsideTableElement = (el) => {
    let cur = el;
    for (let depth = 0; cur && depth < 12; depth++) {
      const tag = cur.tagName ? cur.tagName.toUpperCase() : '';
      const role = typeof cur.getAttribute === 'function' ? cur.getAttribute('role') : null;
      if (tag === 'TABLE' || tag === 'TBODY' || tag === 'TR' || tag === 'TD' || role === 'table' || role === 'grid' || role === 'row') return true;
      cur = cur.parentElement || (cur.getRootNode && cur.getRootNode().host) || null;
    }
    return false;
  };

  let accountMaskHint = null;
  let accountNameHint = null;
  for (const doc of docs) {
    const headings = queryAllDeep(doc, 'h1, h2, [aria-current="page"]').map((el) => clean(el.textContent));
    headings.push(clean(doc.title));
    for (const h of headings) {
      if (txnNoiseRe.test(h)) continue;
      const m = h.match(maskRe);
      if (m) {
        accountMaskHint = m[1];
        accountNameHint = h.slice(0, 80);
        break;
      }
    }
    if (accountMaskHint) break;
  }

  const tables = [];
  for (const doc of docs) {
    const tableNodes = queryAllDeep(doc, 'table, [role="table"], [role="grid"]');
    for (const tbl of tableNodes.slice(0, 18)) {
      const headerCells = queryAllDeep(tbl, 'thead th, thead td, [role="columnheader"]', 3);
      let headers = headerCells.map((c) => clean(c.textContent)).filter(Boolean);
      const rowNodes = queryAllDeep(tbl, 'tbody tr, tr, [role="row"]', 3);
      const rows = [];
      for (const r of rowNodes) {
        if (r.querySelector('th, [role="columnheader"]') && headers.length > 0) continue;
        const cells = queryAllDeep(r, 'td, [role="cell"], [role="gridcell"]', 2).map((c) => clean(c.textContent));
        if (cells.length >= 2 && cells.some(Boolean)) {
          if (headers.length === 0) headers = cells;
          else rows.push(cells);
        }
        if (rows.length >= 1500) break;
      }
      if (headers.length >= 2 && rows.length >= 1) {
        tables.push({ headers, rows, accountMaskHint, accountNameHint });
      }
    }
  }

  const accountCards = [];
  const seen = new Set();
  for (const doc of docs) {
    const candidates = queryAllDeep(doc, 'li, article, section, [role="listitem"], [role="region"], div')
      .filter((el) => !isInsideTableElement(el))
      .map((el) => ({ el, txt: clean(el.textContent) }))
      .filter(({ txt }) => txt.length >= 8 && txt.length <= 180)
      .sort((a, b) => a.txt.length - b.txt.length);

    for (const { txt } of candidates) {
      if (accountCards.length >= 24) break;
      if (txnNoiseRe.test(txt)) continue;
      const maskMatch = txt.match(maskRe);
      if (!maskMatch) continue;
      const balances = txt.match(balGlobalRe);
      if (!balances || balances.length === 0 || balances.length > 2) continue;
      const mask = maskMatch[1];
      if (seen.has(mask)) continue;
      const firstBal = balances[0];
      const parsedBal = parseSimpleDollar(firstBal);
      const rawTitle = clean(txt.split(firstBal)[0]).replace(/[-–—,:]+$/, '').trim();
      if (!rawTitle || txnNoiseRe.test(rawTitle)) continue;
      if (debitCheckcardRe.test(rawTitle) && (parsedBal === null || Math.abs(parsedBal) < 0.01)) continue;
      seen.add(mask);
      const titlePart = rawTitle.slice(0, 80) || ('Account ••' + mask);
      accountCards.push({ name: titlePart, mask, balance: firstBal });
    }
  }

  const liabilityCards = [];
  if (accountMaskHint || accountNameHint) {
    const bodyText = clean(document.body ? document.body.innerText : '');
    const aprMatch = bodyText.match(/(?:Purchase\\s+APR|Interest\\s+Rate|Standard\\s+APR|APR)[:\\s]+(\\d{1,2}\\.\\d{1,3})\\s*%/i);
    const minPayMatch = bodyText.match(/(?:Minimum\\s+Payment(?:\\s+Due)?|Min\\.?\\s+Payment)[:\\s]+(\\$\\s*[0-9,]+\\.\\d{2})/i);
    const dueMatch = bodyText.match(/(?:Payment\\s+Due\\s+Date|Next\\s+Due\\s+Date|Due\\s+Date)[:\\s]+([A-Za-z]{3,9}\\s+\\d{1,2},?\\s+\\d{4}|\\d{1,2}\\/\\d{1,2}\\/\\d{2,4})/i);
    const limitMatch = bodyText.match(/(?:Credit\\s+Limit|Credit\\s+Line|Total\\s+Credit\\s+Line)[:\\s]+(\\$\\s*[0-9,]+(?:\\.\\d{2})?)/i);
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
  const exportLinks = [];
  const seenUrls = new Set();
  const curApex = location.hostname.toLowerCase().split('.').slice(-2).join('.');
  for (const doc of docs) {
    for (const a of queryAllDeep(doc, 'a[href]')) {
      const href = a.getAttribute('href') || '';
      if (!href || href.startsWith('#') || href.startsWith('javascript:')) continue;
      let resolved;
      try {
        resolved = new URL(href, location.href);
      } catch {
        continue;
      }
      const resHost = resolved.hostname.toLowerCase();
      if (resolved.protocol !== 'https:' || (resHost !== curApex && !resHost.endsWith('.' + curApex))) continue;
      const full = resolved.toString();
      if (seenUrls.has(full)) continue;
      seenUrls.add(full);

      const lowerPath = (resolved.pathname + resolved.search).toLowerCase();
      if (/\\.qfx($|\\?|&)/.test(lowerPath)) {
        exportLinks.push({ url: full, format: 'qfx' });
        continue;
      }
      if (/\\.ofx($|\\?|&)|format=ofx/.test(lowerPath)) {
        exportLinks.push({ url: full, format: 'ofx' });
        continue;
      }
      if (/\\.csv($|\\?|&)|format=csv/.test(lowerPath)) {
        exportLinks.push({ url: full, format: 'csv' });
        continue;
      }

      const label = clean(a.textContent || a.getAttribute('aria-label') || '');
      if (label.length >= 2 && label.length <= 120 && candidateLinks.length < 40) {
        candidateLinks.push({ url: full, label });
      }
    }
  }

  let hasVisibleAuthInput = false;
  for (const doc of docs) {
    const authInputs = Array.from(
      doc.querySelectorAll(
        'input[type="password"], input[autocomplete="one-time-code"], input[autocomplete="username"], input[name*="passcode" i], input[id*="passcode" i], input[id*="onlineid" i], input[id*="userid" i], input[name*="userid" i], input[name*="otp" i], input[id*="otp" i]',
      ),
    );
    if (authInputs.some(isVisible)) {
      hasVisibleAuthInput = true;
      break;
    }
  }
  const authUrlPattern = /\\b(login|signin|sign-in|logon|signon|authenticate|mfa|2fa|otp|verify|challenge|security-code)\\b/i;
  const isAuthScreen =
    accountCards.length === 0 &&
    tables.length === 0 &&
    (hasVisibleAuthInput || authUrlPattern.test(location.pathname + location.hash));

  return {
    pageUrl: location.href,
    pageTitle: document.title,
    isAuthScreen,
    tables,
    accountCards,
    liabilityCards,
    candidateLinks,
    exportLinks,
  };
})()`;
