import { randomUUID } from 'node:crypto';
import {
  DIRECT_OFX_PRESETS,
  executeSessionCapture,
  INSTITUTION_RECIPES,
  parseApplePayTap,
  parseBankAlertEmail,
  parseFinanceKitPayload,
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
import { HttpError, IdParams, parse } from '../lib/http';
import type { RouteDeps } from '../server';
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

export const DEMO_CONNECT_MESSAGE =
  'You are viewing demo data. Switch to your own accounts first to connect institutions or import statements.';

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

  // --- Desktop Electron Vault Sessions ---

  app.post('/connect/vault/open', async (req): Promise<DirectSyncResult> => {
    requireRealData();
    if (!vault) {
      throw new HttpError(
        409,
        'Meld Vault requires the Meld desktop app. In a browser or Docker, use the Browser Companion extension, Direct APIs, or Statement Dropzone.',
      );
    }
    const db = getDb();
    const body = parse(VaultOpenRequest, req.body ?? {});

    let existingConn = body.connectionId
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

    // Stable per-institution partition ID so trusted device cookies survive retries and future syncs
    const partitionId = existingConn?.metadata?.partitionId ?? recipe.id ?? randomUUID();
    const capture = await vault.openSession(partitionId, recipe);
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

  app.post('/connect/statements/import', async (req): Promise<DirectSyncResult> => {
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

  app.post('/connect/extension/sync', { config: { public: true } }, async (req): Promise<DirectSyncResult> => {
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
  });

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
