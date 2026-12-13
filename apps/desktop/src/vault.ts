import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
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
import { BrowserWindow, session, WebContentsView, type DownloadItem } from 'electron';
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

const SAFE_REPLAY_HEADER_RE = /^(accept|accept-language|x-csrf-token|x-xsrf-token|csrf-token|authorization|x-requested-with|x-app-.*|x-client-.*)$/i;

/**
 * Isolated Electron Vault session manager with hands-free Post-Login 2-Year & Investment Autopilot.
 *
 * Architecture:
 *  - Top 62px trusted Meld header bar (completely isolated from bank DOM/CSP)
 *  - Visible `bankView` where the user signs in directly with Passkeys / 2FA
 *  - Off-screen desktop-sized `workerView` stacked underneath `bankView` in the same
 *    `persist:meld-vault-<partitionId>` session, allowing Autopilot to crawl every discovered
 *    account's 24-month transaction history, paginated tables, investment positions, cost basis,
 *    trade/dividend activity, and loan/card APRs without flickering the user's visible screen.
 *  - Automatically imports and closes the window once hydration finishes (Plaid-Link parity).
 */
export class VaultManager {
  handleApiMessage(msg: unknown, reply: (msg: DesktopVaultIpcReply) => void) {
    if (!msg || typeof msg !== 'object' || !('type' in msg)) return;
    const req = msg as DesktopVaultIpcRequest;
    if (req.type !== 'vault-open') return;

    void this.openVaultWindow(req.partitionId, req.recipe)
      .then((capture) => reply({ type: 'vault-reply', id: req.id, ok: true, capture }))
      .catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        const cancelled = /closed before syncing|cancelled/i.test(message);
        reply({ type: 'vault-reply', id: req.id, ok: false, cancelled, error: message });
      });
  }

  private openVaultWindow(partitionId: string, recipe: InstitutionRecipe): Promise<SessionCaptureBundle> {
    return new Promise<SessionCaptureBundle>((resolve, reject) => {
      const safePartition = `persist:meld-vault-${partitionId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
      const bankSession = session.fromPartition(safePartition);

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
      const queuedRoutes = new Map<string, string>(); // url -> label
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

      const win = new BrowserWindow({
        width: 1180,
        height: 840,
        minWidth: 720,
        minHeight: 560,
        title: `Connect ${recipe.name} — Meld`,
        autoHideMenuBar: true,
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
        },
      });

      // Off-screen desktop-width worker view stacked BELOW `bankView` so `bankView` paints 100%
      // opaque on top while `workerView` keeps full 1180px desktop layout for multi-column tables.
      const workerView = new WebContentsView({
        webPreferences: {
          session: bankSession,
          sandbox: true,
          contextIsolation: true,
        },
      });
      const bankView = new WebContentsView({
        webPreferences: {
          session: bankSession,
          sandbox: true,
          contextIsolation: true,
        },
      });
      win.contentView.addChildView(workerView);
      win.contentView.addChildView(bankView);

      const layoutViews = () => {
        if (win.isDestroyed()) return;
        const [width = 1180, height = 840] = win.getContentSize();
        const bounds = {
          x: 0,
          y: TOOLBAR_HEIGHT,
          width: Math.max(100, width),
          height: Math.max(100, height - TOOLBAR_HEIGHT),
        };
        workerView.setBounds({
          x: 0,
          y: TOOLBAR_HEIGHT,
          width: Math.max(1180, width),
          height: Math.max(760, height - TOOLBAR_HEIGHT),
        });
        bankView.setBounds(bounds);
      };
      layoutViews();
      win.on('resize', layoutViews);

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
        if (win.isDestroyed() || settled) return;
        const counts = computeLiveCounts();
        const totalFound = counts.accountCount + counts.transactionCount + counts.holdingCount + counts.invTxnCount;
        const summary = formatCountParts(counts);
        let ui: ToolbarUiState;

        if (autopilotRunning) {
          ui = {
            phase: 'autopilot',
            headline: autopilotProgressNote || `Syncing 2-year history & investments…`,
            subline: summary
              ? `${summary} collected so far — Meld is gathering all accounts automatically.`
              : 'Gathering your accounts, 24-month history, and investment positions…',
            ctaLabel: 'Import Now',
            autoImport: autoImportEnabled,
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
          };
        } else if (isAuthScreen) {
          ui = {
            phase: 'signin',
            headline: `Sign in to ${recipe.name}`,
            subline: 'Sign in once below. Meld will automatically gather all accounts, 2-year history & investments.',
            ctaLabel: null,
            autoImport: autoImportEnabled,
          };
        } else {
          ui = {
            phase: 'scanning',
            headline: `Connecting your ${recipe.name} accounts…`,
            subline: 'Waiting for your Accounts Overview page to finish loading…',
            ctaLabel: 'Try Import',
            autoImport: autoImportEnabled,
          };
        }

        void win.webContents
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
          for (const cand of snap.candidateLinks ?? []) {
            const safeUrl = isSafeReadOnlyAccountUrl(cand.url, snap.pageUrl, cand.label);
            if (safeUrl && !visitedRoutes.has(safeUrl) && queuedRoutes.size < MAX_AUTOPILOT_ROUTES * 2) {
              queuedRoutes.set(safeUrl, cand.label || 'Account');
            }
          }
          for (const exp of snap.exportLinks ?? []) {
            try {
              const resolved = new URL(exp.url, snap.pageUrl);
              if (resolved.origin === new URL(snap.pageUrl).origin) {
                void fetchExportInSession(bankView, resolved.toString(), exp.format);
              }
            } catch {
              // Ignore invalid export hrefs
            }
          }
        }
      };

      const fetchExportInSession = async (
        view: WebContentsView,
        exportUrl: string,
        format: 'qfx' | 'ofx' | 'csv',
      ) => {
        if (settled || fetchedExportUrls.has(exportUrl) || view.webContents.isDestroyed()) return;
        fetchedExportUrls.add(exportUrl);
        try {
          const content = (await view.webContents.executeJavaScript(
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
        view: WebContentsView,
        targetUrl: string,
        headers: Record<string, string>,
      ): Promise<unknown | null> => {
        if (settled || view.webContents.isDestroyed()) return null;
        try {
          const currentOrigin = new URL(view.webContents.getURL()).origin;
          if (new URL(targetUrl).origin !== currentOrigin) return null;
        } catch {
          return null;
        }
        try {
          return (await view.webContents.executeJavaScript(
            `fetch(${JSON.stringify(targetUrl)}, { method: 'GET', credentials: 'include', headers: ${JSON.stringify(headers)} }).then(r => r.ok ? r.json() : null).catch(() => null)`,
            true,
          )) as unknown | null;
        } catch {
          return null;
        }
      };

      // Replays observed financial GET APIs across 24 months (four 6-month windows) & all discovered
      // account IDs, and follows `nextCursor` / `nextUrl` / `offset` pagination automatically.
      const runApiTwoYearBackfill = async (view: WebContentsView) => {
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
              const json = await fetchJsonInSession(view, curUrl, obsReq.headers);
              if (!json) break;
              const yielded = ingestNetworkJson(curUrl, json);
              if (!yielded) break;

              // Stop paginating if this batch already reached >= 2 years back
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

      const loadWorkerUrlWithTimeout = (url: string, timeoutMs = 5500): Promise<void> =>
        new Promise((done) => {
          if (settled || workerView.webContents.isDestroyed()) {
            done();
            return;
          }
          let finished = false;
          const finish = () => {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            workerView.webContents.off('did-finish-load', onLoad);
            workerView.webContents.off('did-fail-load', onLoad);
            done();
          };
          const onLoad = () => setTimeout(finish, 850); // Allow SPA XHRs to fire after load
          const timer = setTimeout(finish, timeoutMs);
          workerView.webContents.once('did-finish-load', onLoad);
          workerView.webContents.once('did-fail-load', onLoad);
          void workerView.webContents.loadURL(url).catch(() => finish());
        });

      const prioritizeQueuedRoute = (): [string, string] | null => {
        const entries = [...queuedRoutes.entries()].filter(([u]) => !visitedRoutes.has(u));
        if (entries.length === 0) return null;
        // Prioritize individual account links (with 4-digit masks) & investment positions/activity tabs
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
        autopilotProgressNote = `Syncing 2-year history & investments…`;
        pushToolbarState();

        try {
          // 1. Let initial post-login dashboard XHRs settle, then snapshot main view
          await new Promise((r) => setTimeout(r, 900));
          if (settled) return;

          try {
            const mainSnap = (await bankView.webContents.executeJavaScript(
              DOM_EXTRACTION_SCRIPT,
              true,
            )) as DomInspectionSnapshot;
            if (mainSnap && typeof mainSnap === 'object') mergeDomSnapshot(mainSnap, true);
          } catch {}

          // 2. First pass: replay any dashboard APIs across 24 months & all discovered accounts
          await runApiTwoYearBackfill(bankView);

          // 3. Second pass: visit discovered account, positions, holdings, and activity routes in
          //    off-screen `workerView` (zero flicker on `bankView`), expanding date ranges to 24 months
          //    and auto-advancing pagination!
          const mainUrl = bankView.webContents.getURL();
          if (mainUrl) visitedRoutes.add(mainUrl);

          let visitedCount = 0;
          while (!settled && visitedCount < MAX_AUTOPILOT_ROUTES) {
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

            await loadWorkerUrlWithTimeout(routeUrl);
            if (settled || workerView.webContents.isDestroyed()) break;

            // Expand date filters to 24 months / 2 years & paginate up to 10 pages on this account
            for (let pageStep = 0; pageStep < 10 && !settled; pageStep++) {
              try {
                const snap = (await workerView.webContents.executeJavaScript(
                  DOM_EXTRACTION_SCRIPT,
                  true,
                )) as DomInspectionSnapshot;
                if (snap && typeof snap === 'object') {
                  mergeDomSnapshot(snap, false);
                  pushToolbarState();
                }

                const advanced = (await workerView.webContents.executeJavaScript(
                  buildExpandAndPaginateScript(pageStep === 0),
                  true,
                )) as boolean;
                if (!advanced) break;
                await new Promise((r) => setTimeout(r, 550));
              } catch {
                break;
              }
            }

            // Also widen any new XHR endpoints discovered while visiting this account route
            await runApiTwoYearBackfill(workerView);
          }

          autopilotCompleted = true;
        } finally {
          autopilotRunning = false;
          pushToolbarState();
        }

        // Hands-free Plaid-style auto-import once hydration finishes with real financial data
        if (!settled && autoImportEnabled) {
          const finalCounts = computeLiveCounts();
          if (finalCounts.accountCount > 0 || finalCounts.holdingCount > 0 || finalCounts.transactionCount > 0) {
            const summary = formatCountParts(finalCounts);
            void win.webContents
              .executeJavaScript(
                `window.__setToolbarState && window.__setToolbarState(${JSON.stringify({
                  phase: 'ready',
                  headline: `Complete! Importing ${summary}…`,
                  subline: 'Saving directly to your computer and closing window…',
                  ctaLabel: 'Importing…',
                  autoImport: true,
                } satisfies ToolbarUiState)});`,
              )
              .catch(() => {});
            await new Promise((r) => setTimeout(r, 750));
            if (!settled) void finishSync();
          }
        }
      };

      const inspectMainDomQuietly = async () => {
        if (settled || inspectingDom || win.isDestroyed() || bankView.webContents.isDestroyed()) return;
        if (bankView.webContents.isLoadingMainFrame()) return;
        const currentUrl = bankView.webContents.getURL();
        if (!currentUrl || !currentUrl.startsWith('https://')) return;

        inspectingDom = true;
        try {
          const snap = (await bankView.webContents.executeJavaScript(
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

      bankView.webContents.on('did-finish-load', () => {
        void inspectMainDomQuietly();
      });
      bankView.webContents.on('did-navigate-in-page', () => {
        void inspectMainDomQuietly();
      });

      // Tier 1: Capture structured QFX / OFX / CSV / FDX downloads across both views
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

      // Tier 2: Attach out-of-band CDP Network tap to both `bankView` and `workerView`
      const attachCdpNetworkTap = (view: WebContentsView) => {
        const reqMeta = new Map<string, { url: string; method: string; headers: Record<string, string> }>();
        const jsonReqIds = new Map<string, { url: string; method: string; headers: Record<string, string> }>();
        try {
          view.webContents.debugger.attach('1.3');
          void view.webContents.debugger.sendCommand('Network.enable', {
            maxPostDataSize: 0,
            maxResourceBufferSize: MAX_JSON_BYTES,
          });
          view.webContents.debugger.on('message', (_event, method, params: Record<string, unknown>) => {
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

              void view.webContents.debugger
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
      attachCdpNetworkTap(bankView);
      attachCdpNetworkTap(workerView);

      // Enforce HTTPS-only navigation in both bank viewports
      for (const view of [bankView, workerView]) {
        view.webContents.setWindowOpenHandler(({ url }) => {
          if (url.startsWith('https://') && view === bankView) {
            void bankView.webContents.loadURL(url);
          }
          return { action: 'deny' };
        });
        view.webContents.on('will-navigate', (event, url) => {
          if (!url.startsWith('https://')) {
            event.preventDefault();
          }
        });
      }

      const cleanup = () => {
        clearInterval(pollTimer);
        bankSession.off('will-download', onWillDownload);
        for (const view of [bankView, workerView]) {
          try {
            if (!view.webContents.isDestroyed() && view.webContents.debugger.isAttached()) {
              view.webContents.debugger.detach();
            }
          } catch {
            // Ignore detach races on window close
          }
        }
      };

      const finishSync = async () => {
        if (settled) return;
        settled = true;
        try {
          if (!bankView.webContents.isDestroyed()) {
            const snap = (await bankView.webContents.executeJavaScript(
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

      // Trusted toolbar actions navigate to `https://vault.meld.internal/{sync|cancel|toggle-auto}`
      win.webContents.on('will-navigate', (event, url) => {
        event.preventDefault();
        if (url === 'https://vault.meld.internal/sync') {
          void finishSync();
        } else if (url === 'https://vault.meld.internal/cancel') {
          cancelSync('Vault session cancelled.');
        } else if (url === 'https://vault.meld.internal/toggle-auto') {
          autoImportEnabled = !autoImportEnabled;
          pushToolbarState();
        }
      });

      win.on('closed', () => cancelSync('Vault window closed before syncing.'));

      void win.loadURL(renderToolbarHtml(recipe.name));
      void bankView.webContents.loadURL(recipe.loginUrl);
    });
  }
}

function renderToolbarHtml(institutionName: string): string {
  const safeName = institutionName.replace(/[<>&"]/g, '');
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
    font-size: 12.5px;
    font-weight: 600;
    padding: 8px 13px;
    border-radius: 8px;
    cursor: pointer;
    transition: background-color 140ms ease, opacity 140ms ease;
    white-space: nowrap;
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
      <div class="subline" id="subline">Sign in once below. Meld will automatically gather all accounts, 2-year history &amp; investments.</div>
    </div>
  </div>
  <div class="actions">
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
      if (h) h.textContent = st.headline || '';
      if (s) s.textContent = st.subline || '';
      if (ic) ic.innerHTML = ICONS[st.phase] || ICONS.signin;
      if (btn && st.ctaLabel) btn.textContent = st.ctaLabel;
      if (autoBtn) autoBtn.textContent = st.autoImport ? 'Auto-finish: On' : 'Auto-finish: Off';
    };
  </script>
</body>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

/**
 * Executed inside the off-screen `workerView` on each account route:
 *  1. On first pass (`expandRange === true`), selects the widest available date-range option
 *     (e.g. "24 months", "2 years", "All", "18 months", "12 months") in any date filter `<select>`.
 *  2. Otherwise clicks safe table/activity pagination buttons ("Load more", "Show more", "View more", "Next")
 *     to advance through up to 2 years of paginated transactions or investment trades.
 */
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
      // 1. Expand <select> date range dropdowns to 2 years / 24 months / All available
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

    // 2. Click safe non-destructive "Show more" / "Load more" / "Next page" controls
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

/**
 * Self-contained read-only DOM/ARIA inspection script. Mutates zero page state and attaches zero
 * globals. Extracts tables, account summary cards, liability APR/minimum-payment details, direct
 * QFX/OFX/CSV export links, and candidate same-origin account/positions/activity links for Autopilot.
 */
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

  const maskRe = /(?:[*•xX.…]{2,}|\\(\\s*[.…*•xX-]{2,}|ending\\s+in\\s+|[A-Za-z)]\\s+[-–—]\\s*)(\\d{4})\\b/i;
  const balGlobalRe = /[+-]?\\$\\s*[0-9,]+\\.\\d{2}/g;

  // Detect active account heading hint when viewing a single account's detail/activity/positions page
  let accountMaskHint = null;
  let accountNameHint = null;
  for (const doc of docs) {
    const headings = Array.from(doc.querySelectorAll('h1, h2, [aria-current="page"]')).map((el) => clean(el.textContent));
    headings.push(clean(doc.title));
    for (const h of headings) {
      const m = h.match(maskRe);
      if (m) {
        accountMaskHint = m[1];
        accountNameHint = h.slice(0, 80);
        break;
      }
    }
    if (accountMaskHint) break;
  }

  // 1. Standard HTML <table> and ARIA [role="table"], [role="grid"]
  const tables = [];
  for (const doc of docs) {
    const tableNodes = Array.from(doc.querySelectorAll('table, [role="table"], [role="grid"]'));
    for (const tbl of tableNodes.slice(0, 16)) {
      const headerCells = Array.from(tbl.querySelectorAll('thead th, thead td, [role="columnheader"]'));
      let headers = headerCells.map((c) => clean(c.textContent)).filter(Boolean);
      const rowNodes = Array.from(tbl.querySelectorAll('tbody tr, tr, [role="row"]'));
      const rows = [];
      for (const r of rowNodes) {
        if (r.querySelector('th, [role="columnheader"]') && headers.length > 0) continue;
        const cells = Array.from(r.querySelectorAll('td, [role="cell"], [role="gridcell"]')).map((c) => clean(c.textContent));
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

  // 2. Semantic account summary cards
  const accountCards = [];
  const seen = new Set();
  for (const doc of docs) {
    const candidates = Array.from(
      doc.querySelectorAll('li, tr, article, section, [role="listitem"], [role="row"], [role="region"], div'),
    )
      .map((el) => ({ el, txt: clean(el.textContent) }))
      .filter(({ txt }) => txt.length >= 8 && txt.length <= 260)
      .sort((a, b) => a.txt.length - b.txt.length);

    for (const { txt } of candidates) {
      if (accountCards.length >= 24) break;
      const maskMatch = txt.match(maskRe);
      if (!maskMatch) continue;
      const balances = txt.match(balGlobalRe);
      if (!balances || balances.length === 0 || balances.length > 2) continue;
      const mask = maskMatch[1];
      if (seen.has(mask)) continue;
      seen.add(mask);
      const firstBal = balances[0];
      const rawTitle = clean(txt.split(firstBal)[0]).replace(/[-–—,:]+$/, '').trim();
      const titlePart = rawTitle.slice(0, 80) || ('Account ••' + mask);
      accountCards.push({ name: titlePart, mask, balance: firstBal });
    }
  }

  // 3. Liability details on credit card / loan / mortgage pages (APR %, Minimum Payment, Due Date, Credit Limit)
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

  // 4. Candidate account / positions / holdings / activity links & direct QFX/OFX/CSV export links
  const candidateLinks = [];
  const exportLinks = [];
  const seenUrls = new Set();
  for (const doc of docs) {
    for (const a of Array.from(doc.querySelectorAll('a[href]'))) {
      const href = a.getAttribute('href') || '';
      if (!href || href.startsWith('#') || href.startsWith('javascript:')) continue;
      let resolved;
      try {
        resolved = new URL(href, location.href);
      } catch {
        continue;
      }
      if (resolved.origin !== location.origin) continue;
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

  // 5. Detect whether the user is still on a sign-in / 2FA / security verification page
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
