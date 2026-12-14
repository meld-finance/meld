import { randomUUID } from 'node:crypto';
import {
  DIRECT_OFX_PRESETS,
  executeSessionCapture,
  INSTITUTION_RECIPES,
  parseApplePayTap,
  parseBankAlertEmail,
  parseFinanceKitPayload,
  redactTableToStructure,
  resolveRecipeForUrl,
} from '@meld/connect';
import {
  ApplePayWebhookRequest,
  CreateDirectOfxRequest,
  CreateIbkrFlexRequest,
  CreateSchwabRequest,
  CreateSimpleFinRequest,
  EmailAlertWebhookRequest,
  ExtensionCaptureRequest,
  FinanceKitSyncPayload,
  MAX_CHAT_PDF_BYTES,
  StatementImportRequest,
  VaultOpenRequest,
  type BrowserHandoffStartResponse,
  type BrowserHandoffStatus,
  type ConnectAccessSettings,
  type ConnectionSummary,
  type ConnectTokenReveal,
  type DirectSyncResult,
} from '@meld/shared';
import { eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { isDesktopToken } from '../auth';
import { connections } from '../db/schema';
import { passphraseRequired } from '../env';
import { API_PREFIX } from '../web';
import { HttpError, IdParams, parse } from '../lib/http';
import type { RouteDeps } from '../server';
import {
  assertLoopbackRequest,
  createBrowserHandoffSession,
  getBrowserHandoffSession,
  renderBrowserHandoffHtml,
  toBrowserHandoffStatus,
} from '../services/browser-handoff';
import {
  createDirectConnectionAndSync,
  extractPdfStatementEnvelope,
  getOrCreateConnectTokens,
  ingestSyncEnvelope,
  listConnections,
  parseStatementText,
  rotateConnectToken,
  syncDirectConnection,
  verifyScopedConnectToken,
} from '../services/connect';
import { resolveDropzoneDir } from '../services/dropzone';
import { VaultSwitchToBrowserError } from '../services/vault';

export const DEMO_CONNECT_MESSAGE =
  'You are viewing demo data. Switch to your own accounts first to connect institutions or import statements.';

const LARGE_CAPTURE_BODY_LIMIT = 16 * 1024 * 1024;

const SessionIdParams = z.object({
  sessionId: z.string().min(8).max(128),
});

const HandoffProgressRequest = z.object({
  state: z.enum(['extension_claimed', 'syncing']).optional(),
  progressNote: z.string().trim().max(240),
  progressPercent: z.number().min(0).max(100).optional(),
});

const HandoffTextUploadRequest = z.object({
  filename: z.string().min(1),
  content: z.string().min(1),
});

const TokenActionRequest = z.object({
  kind: z.enum(['webhook', 'extension']),
  rotate: z.boolean().default(false),
});

export async function registerConnectRoutes(app: FastifyInstance, deps: RouteDeps) {
  const { env, ai, vault, runtime, recheckAlerts } = deps;
  const { getDb, isDemo } = runtime;

  const requireRealData = () => {
    if (isDemo()) throw new HttpError(409, DEMO_CONNECT_MESSAGE);
  };

  async function hasFullSessionAuth(req: FastifyRequest): Promise<boolean> {
    if (!passphraseRequired(env)) return true;
    if (isDesktopToken(req.headers.authorization, env)) return true;
    try {
      await req.jwtVerify();
      return true;
    } catch {
      return false;
    }
  }

  async function requireScopedOrSessionAuth(req: FastifyRequest, kind: 'webhook' | 'extension') {
    const db = getDb();
    const validScoped = await verifyScopedConnectToken(db, env.ENCRYPTION_KEY, kind, req.headers.authorization);
    if (validScoped) return;
    if (await hasFullSessionAuth(req)) return;
    throw new HttpError(401, `Valid ${kind} token or login required`);
  }

  // --- Connections management ---

  app.get('/connections', async (): Promise<ConnectionSummary[]> => {
    return listConnections(getDb());
  });

  app.post('/connections/:id/sync', async (req): Promise<DirectSyncResult> => {
    requireRealData();
    const db = getDb();
    const { id } = parse(IdParams, req.params);
    const conn = await db.query.connections.findFirst({ where: eq(connections.id, id) });
    if (!conn) throw new HttpError(404, 'Connection not found');

    if (conn.kind === 'vault') {
      if (!vault) {
        throw new HttpError(409, 'Meld Vault sessions run in the Meld desktop app. Use the Browser Companion extension or statement upload here.');
      }
      const recipe = conn.metadata?.loginUrl
        ? resolveRecipeForUrl(conn.metadata.loginUrl, conn.label)
        : (INSTITUTION_RECIPES.find((r) => r.id === conn.metadata?.recipeId) ??
          resolveRecipeForUrl('https://localhost', conn.label));
      const partitionId = conn.metadata?.partitionId ?? conn.id;
      const capture = await vault.openSession(partitionId, recipe);
      const envelope = executeSessionCapture(capture, recipe);
      return ingestSyncEnvelope(db, envelope, {
        connectionId: conn.id,
        metadata: { ...conn.metadata, partitionId, recipeId: recipe.id, loginUrl: recipe.loginUrl },
        recheckAlerts,
      });
    }

    return syncDirectConnection({ db, encryptionKey: env.ENCRYPTION_KEY, recheckAlerts }, id);
  });

  app.delete('/connections/:id', async (req) => {
    requireRealData();
    const db = getDb();
    const { id } = parse(IdParams, req.params);
    const conn = await db.query.connections.findFirst({ where: eq(connections.id, id) });
    if (!conn) throw new HttpError(404, 'Connection not found');
    await db.delete(connections).where(eq(connections.id, id));
    recheckAlerts(db);
    return { ok: true };
  });

  // --- Recipes & Access Settings ---

  app.get('/connect/recipes', async () => ({
    recipes: INSTITUTION_RECIPES,
    directOfxPresets: DIRECT_OFX_PRESETS,
  }));

  app.get('/connect/access', async (): Promise<ConnectAccessSettings> => {
    const tokens = await getOrCreateConnectTokens(getDb(), env.ENCRYPTION_KEY);
    return {
      webhookTokenMasked: tokens.webhookTokenMasked,
      extensionTokenMasked: tokens.extensionTokenMasked,
      dropzoneDir: resolveDropzoneDir(env),
      vaultAvailable: !!vault,
    };
  });

  app.post('/connect/access/token', async (req): Promise<ConnectTokenReveal> => {
    requireRealData();
    const { kind, rotate } = parse(TokenActionRequest, req.body ?? {});
    const db = getDb();
    if (rotate) {
      const token = await rotateConnectToken(db, env.ENCRYPTION_KEY, kind);
      return { kind, token };
    }
    const tokens = await getOrCreateConnectTokens(db, env.ENCRYPTION_KEY);
    return {
      kind,
      token: kind === 'webhook' ? tokens.webhookToken : tokens.extensionToken,
    };
  });

  async function resolveRequestedRecipe(body: z.infer<typeof VaultOpenRequest>) {
    const db = getDb();
    const existingConn = body.connectionId
      ? await db.query.connections.findFirst({ where: eq(connections.id, body.connectionId) })
      : undefined;

    const recipe = body.recipeId
      ? (INSTITUTION_RECIPES.find((r) => r.id === body.recipeId) ??
        resolveRecipeForUrl(body.customUrl ?? 'https://localhost', body.institutionName))
      : body.customUrl
        ? resolveRecipeForUrl(body.customUrl, body.institutionName)
        : existingConn?.metadata?.loginUrl
          ? resolveRecipeForUrl(existingConn.metadata.loginUrl, existingConn.label)
          : INSTITUTION_RECIPES[0]!;

    return { existingConn, recipe };
  }

  function resolveLoopbackApiBaseUrl(req: FastifyRequest): string {
    let port = String(env.API_PORT);
    const rawHost = req.headers.host;
    if (rawHost) {
      try {
        const parsed = new URL(`http://${rawHost}`);
        if (parsed.port) port = parsed.port;
      } catch {
        // Fall back to configured API_PORT
      }
    }
    const prefix = env.WEB_DIR ? API_PREFIX : '';
    return `http://127.0.0.1:${port}${prefix}`;
  }

  // --- Real-Browser Handoff (Bitwarden, RoboForm, 1Password, Passkeys) ---

  app.post('/connect/browser-handoff', async (req): Promise<BrowserHandoffStartResponse> => {
    requireRealData();
    const body = parse(VaultOpenRequest, req.body ?? {});
    const { existingConn, recipe } = await resolveRequestedRecipe(body);
    const apiBaseUrl = resolveLoopbackApiBaseUrl(req);
    const session = createBrowserHandoffSession({
      recipe,
      apiBaseUrl,
      connectionId: existingConn?.id,
    });

    const openedInDesktopBrowser = vault?.openExternalUrl
      ? await vault.openExternalUrl(session.handoffUrl)
      : false;

    return {
      sessionId: session.sessionId,
      handoffUrl: session.handoffUrl,
      institutionName: recipe.name,
      loginUrl: recipe.loginUrl,
      openedInDesktopBrowser,
      extensionDir: session.extensionDir,
    };
  });

  app.get('/connect/browser-handoff/:sessionId/status', async (req): Promise<BrowserHandoffStatus> => {
    const { sessionId } = parse(SessionIdParams, req.params);
    const session = getBrowserHandoffSession(sessionId);
    return toBrowserHandoffStatus(session);
  });

  app.post('/connect/browser-handoff/:sessionId/cancel', async (req): Promise<BrowserHandoffStatus> => {
    const { sessionId } = parse(SessionIdParams, req.params);
    const session = getBrowserHandoffSession(sessionId);
    if (session.state !== 'completed') {
      session.state = 'cancelled';
      session.progressNote = 'Browser sign-in cancelled.';
    }
    return toBrowserHandoffStatus(session);
  });

  app.get('/connect/browser-handoff/:sessionId', { config: { public: true } }, async (req, reply) => {
    assertLoopbackRequest(req.ip);
    const { sessionId } = parse(SessionIdParams, req.params);
    const session = getBrowserHandoffSession(sessionId);
    const tokens = await getOrCreateConnectTokens(getDb(), env.ENCRYPTION_KEY);
    const html = renderBrowserHandoffHtml({
      session,
      extensionToken: tokens.extensionToken,
      canRevealInFinder: !!vault?.revealPath,
    });
    return reply.type('text/html; charset=utf-8').send(html);
  });

  app.post('/connect/browser-handoff/:sessionId/reveal-extension', { config: { public: true } }, async (req) => {
    assertLoopbackRequest(req.ip);
    const { sessionId } = parse(SessionIdParams, req.params);
    const session = getBrowserHandoffSession(sessionId);
    const revealed = vault?.revealPath ? await vault.revealPath(session.extensionDir) : false;
    return { ok: true, revealed, extensionDir: session.extensionDir };
  });

  app.post('/connect/browser-handoff/:sessionId/claim', { config: { public: true } }, async (req) => {
    assertLoopbackRequest(req.ip);
    const { sessionId } = parse(SessionIdParams, req.params);
    const session = getBrowserHandoffSession(sessionId);
    if (session.state === 'awaiting_browser') {
      session.state = 'extension_claimed';
      session.progressPercent = 12;
      session.progressNote = `Sign in to ${session.recipe.name} in your browser — Meld Companion will sync automatically.`;
    }
    return {
      ok: true,
      sessionId: session.sessionId,
      recipe: session.recipe,
    };
  });

  app.post('/connect/browser-handoff/:sessionId/progress', { config: { public: true } }, async (req) => {
    assertLoopbackRequest(req.ip);
    const { sessionId } = parse(SessionIdParams, req.params);
    const session = getBrowserHandoffSession(sessionId);
    const body = parse(HandoffProgressRequest, req.body ?? {});
    if (session.state !== 'completed' && session.state !== 'cancelled') {
      session.state = body.state ?? 'syncing';
      session.progressNote = body.progressNote;
      if (typeof body.progressPercent === 'number') {
        session.progressPercent = Math.round(body.progressPercent);
      }
    }
    return { ok: true };
  });

  app.post(
    '/connect/browser-handoff/:sessionId/preview',
    { config: { public: true }, bodyLimit: LARGE_CAPTURE_BODY_LIMIT },
    async (req) => {
      assertLoopbackRequest(req.ip);
      const { sessionId } = parse(SessionIdParams, req.params);
      const session = getBrowserHandoffSession(sessionId);
      const body = parse(ExtensionCaptureRequest, req.body);
      const envelope = executeSessionCapture(
        {
          provider: 'extension',
          pageUrl: body.pageUrl,
          pageTitle: body.pageTitle,
          exports: body.exports,
          network: body.network,
          tables: body.tables,
          accountCards: body.accountCards,
          liabilityCards: body.liabilityCards,
        },
        session.recipe,
      );
      return {
        ok: true,
        accounts: envelope.accounts.length,
        transactions: envelope.transactions.length,
        holdings: envelope.holdings.length,
        investmentTransactions: envelope.investmentTransactions.length,
      };
    },
  );

  app.post(
    '/connect/browser-handoff/:sessionId/complete',
    { config: { public: true }, bodyLimit: LARGE_CAPTURE_BODY_LIMIT },
    async (req): Promise<DirectSyncResult> => {
      assertLoopbackRequest(req.ip);
      requireRealData();
      const { sessionId } = parse(SessionIdParams, req.params);
      const session = getBrowserHandoffSession(sessionId);
      const body = parse(ExtensionCaptureRequest, req.body);
      const envelope = executeSessionCapture(
        {
          provider: 'extension',
          pageUrl: body.pageUrl,
          pageTitle: body.pageTitle,
          exports: body.exports,
          network: body.network,
          tables: body.tables,
          accountCards: body.accountCards,
          liabilityCards: body.liabilityCards,
        },
        session.recipe,
      );
      // Zero-PII structural diagnostic log (paths, redacted headers, and counts only—never user values)
      req.log.info(
        {
          recipeId: session.recipe.id,
          rawCounts: {
            exports: body.exports.length,
            network: body.network.length,
            tables: body.tables.length,
            accountCards: body.accountCards.length,
          },
          redactedTableHeaders: body.tables.slice(0, 8).map((t) => redactTableToStructure(t).headers),
          networkPaths: body.network.slice(0, 12).map((n) => {
            try {
              const u = new URL(n.url);
              return `${u.hostname}${u.pathname}${u.hash ? u.hash.slice(0, 32) : ''}`;
            } catch {
              return 'invalid-url';
            }
          }),
          extracted: {
            accounts: envelope.accounts.length,
            transactions: envelope.transactions.length,
            holdings: envelope.holdings.length,
            investmentTransactions: envelope.investmentTransactions.length,
          },
        },
        'Browser handoff extraction summary',
      );
      if (envelope.accounts.length === 0 && envelope.transactions.length === 0 && envelope.holdings.length === 0) {
        throw new HttpError(
          422,
          `No accounts, transactions, or holdings were detected on ${session.recipe.name} yet. Finish signing in to your account summary first.`,
        );
      }
      const res = await ingestSyncEnvelope(getDb(), envelope, {
        connectionId: session.connectionId,
        label: `${session.recipe.name} (Browser Companion)`,
        metadata: { recipeId: session.recipe.id, loginUrl: session.recipe.loginUrl },
        recheckAlerts,
      });
      session.state = 'completed';
      session.progressPercent = 100;
      session.result = res;
      session.progressNote = `Imported ${session.recipe.name} into Meld.`;
      return res;
    },
  );

  app.post(
    '/connect/browser-handoff/:sessionId/upload-text',
    { config: { public: true }, bodyLimit: LARGE_CAPTURE_BODY_LIMIT },
    async (req): Promise<DirectSyncResult> => {
      assertLoopbackRequest(req.ip);
      requireRealData();
      const { sessionId } = parse(SessionIdParams, req.params);
      const session = getBrowserHandoffSession(sessionId);
      const body = parse(HandoffTextUploadRequest, req.body);
      const envelope = parseStatementText({
        filename: body.filename,
        content: body.content,
        format: 'auto',
        institutionName: session.recipe.name,
        accountType: session.recipe.defaultAccountType,
      });
      if (envelope.accounts.length === 0 && envelope.transactions.length === 0 && envelope.holdings.length === 0) {
        throw new HttpError(422, 'No accounts, transactions, or holdings were found in that file.');
      }
      const res = await ingestSyncEnvelope(getDb(), envelope, {
        connectionId: session.connectionId,
        recheckAlerts,
      });
      session.state = 'completed';
      session.progressPercent = 100;
      session.result = res;
      session.progressNote = `Imported ${body.filename} into Meld.`;
      return res;
    },
  );

  app.post('/connect/browser-handoff/:sessionId/upload-pdf', { config: { public: true } }, async (req): Promise<DirectSyncResult> => {
    assertLoopbackRequest(req.ip);
    requireRealData();
    const { sessionId } = parse(SessionIdParams, req.params);
    const session = getBrowserHandoffSession(sessionId);
    if (!ai) {
      throw new HttpError(
        503,
        'Configure an AI provider in Meld Settings to extract PDF statements, or download a QFX, OFX, or CSV export instead (which needs no AI).',
      );
    }
    const file = await req.file();
    if (!file) throw new HttpError(400, 'Attach a PDF statement file.');
    const buf = await file.toBuffer();
    if (buf.byteLength > MAX_CHAT_PDF_BYTES) {
      throw new HttpError(413, 'Statement PDF exceeds the maximum allowed size.');
    }
    const envelope = await extractPdfStatementEnvelope(ai, buf, file.filename || 'statement.pdf');
    const res = await ingestSyncEnvelope(getDb(), envelope, {
      connectionId: session.connectionId,
      recheckAlerts,
    });
    session.state = 'completed';
    session.progressPercent = 100;
    session.result = res;
    session.progressNote = `Imported ${file.filename || 'statement.pdf'} into Meld.`;
    return res;
  });

  // --- Desktop Electron Vault Sessions ---

  app.post('/connect/vault/open', async (req): Promise<DirectSyncResult> => {
    requireRealData();
    if (!vault) {
      throw new HttpError(
        409,
        'Meld Vault requires the Meld desktop app. In a browser or Docker, use Sign in with Your Browser or Statement Dropzone.',
      );
    }
    const db = getDb();
    const body = parse(VaultOpenRequest, req.body ?? {});
    const { existingConn, recipe } = await resolveRequestedRecipe(body);

    // Stable per-institution partition ID so trusted device cookies survive retries and future syncs
    const partitionId = existingConn?.metadata?.partitionId ?? recipe.id ?? randomUUID();
    let capture;
    try {
      capture = await vault.openSession(partitionId, recipe);
    } catch (err) {
      if (err instanceof VaultSwitchToBrowserError) {
        throw new HttpError(409, 'SWITCH_TO_BROWSER');
      }
      throw err;
    }
    const envelope = executeSessionCapture(capture, recipe);

    if (envelope.accounts.length === 0 && envelope.transactions.length === 0 && envelope.holdings.length === 0) {
      throw new HttpError(
        422,
        'No accounts, transactions, or holdings were detected yet. Navigate to your account summary or download an OFX/QFX/CSV activity file inside the Vault window, then click Sync to Meld.',
      );
    }

    return ingestSyncEnvelope(db, envelope, {
      connectionId: existingConn?.id,
      label: `${recipe.name} (Meld Vault)`,
      metadata: {
        recipeId: recipe.id,
        loginUrl: recipe.loginUrl,
        partitionId,
      },
      recheckAlerts,
    });
  });

  // --- Direct Unattended Connectors ---

  app.post('/connect/direct-ofx', async (req): Promise<DirectSyncResult> => {
    requireRealData();
    const body = parse(CreateDirectOfxRequest, req.body);
    return createDirectConnectionAndSync(
      { db: getDb(), encryptionKey: env.ENCRYPTION_KEY, recheckAlerts },
      {
        kind: 'direct_ofx',
        label: body.label ?? `${body.institutionName} (Direct OFX)`,
        institutionName: body.institutionName,
        config: body,
      },
    );
  });

  app.post('/connect/ibkr-flex', async (req): Promise<DirectSyncResult> => {
    requireRealData();
    const body = parse(CreateIbkrFlexRequest, req.body);
    return createDirectConnectionAndSync(
      { db: getDb(), encryptionKey: env.ENCRYPTION_KEY, recheckAlerts },
      {
        kind: 'ibkr_flex',
        label: body.label ?? 'Interactive Brokers (Flex)',
        institutionName: 'Interactive Brokers',
        config: body,
      },
    );
  });

  app.post('/connect/schwab', async (req): Promise<DirectSyncResult> => {
    requireRealData();
    const body = parse(CreateSchwabRequest, req.body);
    if (!body.refreshToken && (!body.code || !body.redirectUri)) {
      throw new HttpError(400, 'Provide either a Schwab Refresh Token or an OAuth authorization code and redirect URI.');
    }
    return createDirectConnectionAndSync(
      { db: getDb(), encryptionKey: env.ENCRYPTION_KEY, recheckAlerts },
      {
        kind: 'schwab',
        label: body.label ?? 'Charles Schwab (Personal API)',
        institutionName: 'Charles Schwab',
        config: body,
      },
    );
  });

  app.post('/connect/simplefin', async (req): Promise<DirectSyncResult> => {
    requireRealData();
    const body = parse(CreateSimpleFinRequest, req.body);
    return createDirectConnectionAndSync(
      { db: getDb(), encryptionKey: env.ENCRYPTION_KEY, recheckAlerts },
      {
        kind: 'simplefin',
        label: body.label ?? 'SimpleFIN Bridge',
        config: body,
      },
    );
  });

  // --- Statement Ground-Truth Import (OFX / QFX / CSV / FDX / PDF) ---

  app.post('/connect/statements/import', { bodyLimit: LARGE_CAPTURE_BODY_LIMIT }, async (req): Promise<DirectSyncResult> => {
    requireRealData();
    const body = parse(StatementImportRequest, req.body);
    const envelope = parseStatementText(body);
    if (envelope.accounts.length === 0 && envelope.transactions.length === 0 && envelope.holdings.length === 0) {
      throw new HttpError(422, 'No accounts, transactions, or holdings were found in that file.');
    }
    return ingestSyncEnvelope(getDb(), envelope, { recheckAlerts });
  });

  app.post('/connect/statements/pdf', async (req): Promise<DirectSyncResult> => {
    requireRealData();
    if (!ai) {
      throw new HttpError(
        503,
        'Configure an AI provider in Settings to extract PDF statements, or upload an OFX, QFX, or CSV statement (which requires no AI).',
      );
    }
    const file = await req.file();
    if (!file) throw new HttpError(400, 'Attach a PDF statement file.');
    const buf = await file.toBuffer();
    if (buf.byteLength > MAX_CHAT_PDF_BYTES) {
      throw new HttpError(413, 'Statement PDF exceeds the maximum allowed size.');
    }
    const envelope = await extractPdfStatementEnvelope(ai, buf, file.filename || 'statement.pdf');
    return ingestSyncEnvelope(getDb(), envelope, { recheckAlerts });
  });

  // --- Localhost Browser Companion Extension Endpoints (Scoped Token Auth) ---

  app.get('/connect/extension/ping', { config: { public: true } }, async (req) => {
    await requireScopedOrSessionAuth(req, 'extension');
    return {
      ok: true,
      demo: isDemo(),
      recipes: INSTITUTION_RECIPES.map((r) => ({ id: r.id, name: r.name, domains: r.domains })),
    };
  });

  app.post(
    '/connect/extension/sync',
    { config: { public: true }, bodyLimit: LARGE_CAPTURE_BODY_LIMIT },
    async (req): Promise<DirectSyncResult> => {
      await requireScopedOrSessionAuth(req, 'extension');
      requireRealData();
      const body = parse(ExtensionCaptureRequest, req.body);
      const recipe = resolveRecipeForUrl(body.pageUrl, body.institutionName);
      const envelope = executeSessionCapture(
        {
          provider: 'extension',
          pageUrl: body.pageUrl,
          pageTitle: body.pageTitle,
          exports: body.exports,
          network: body.network,
          tables: body.tables,
          accountCards: body.accountCards,
          liabilityCards: body.liabilityCards,
        },
        recipe,
      );
      if (envelope.accounts.length === 0 && envelope.transactions.length === 0 && envelope.holdings.length === 0) {
        throw new HttpError(422, 'No financial accounts, transactions, or holdings were found on this page.');
      }
      return ingestSyncEnvelope(getDb(), envelope, {
        label: `${recipe.name} (Browser Companion)`,
        metadata: { recipeId: recipe.id, loginUrl: recipe.loginUrl },
        recheckAlerts,
      });
    },
  );

  // --- Real-Time Push & On-Device Mobile Webhooks (Scoped Webhook Token Auth) ---

  app.post('/connect/webhooks/apple-pay', { config: { public: true } }, async (req): Promise<DirectSyncResult> => {
    await requireScopedOrSessionAuth(req, 'webhook');
    requireRealData();
    const body = parse(ApplePayWebhookRequest, req.body);
    const envelope = parseApplePayTap(body);
    return ingestSyncEnvelope(getDb(), envelope, { recheckAlerts });
  });

  app.post('/connect/webhooks/email-alert', { config: { public: true } }, async (req): Promise<DirectSyncResult | { skipped: true }> => {
    await requireScopedOrSessionAuth(req, 'webhook');
    requireRealData();
    const body = parse(EmailAlertWebhookRequest, req.body);
    const envelope = parseBankAlertEmail(body);
    if (!envelope) return { skipped: true };
    return ingestSyncEnvelope(getDb(), envelope, { recheckAlerts });
  });

  app.post('/connect/webhooks/financekit', { config: { public: true } }, async (req): Promise<DirectSyncResult[]> => {
    await requireScopedOrSessionAuth(req, 'webhook');
    requireRealData();
    const body = parse(FinanceKitSyncPayload, req.body);
    const envelopes = parseFinanceKitPayload(body);
    const results: DirectSyncResult[] = [];
    for (const envelope of envelopes) {
      results.push(await ingestSyncEnvelope(getDb(), envelope, { recheckAlerts }));
    }
    return results;
  });
}
