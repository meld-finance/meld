import cors from '@fastify/cors';
import jwt from '@fastify/jwt';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance } from 'fastify';
import { MAX_CHAT_PDF_BYTES, type AppFeatures } from '@meld/shared';
import type { PlaidApi } from 'plaid';
import type { ChatGPTAuth } from './ai/chatgpt-auth';
import type { AIProvider } from './ai/provider';
import { isDesktopToken, registerAuth } from './auth';
import type { Db } from './db/client';
import { staticRuntimeMode, type RuntimeMode } from './demo/mode';
import type { Env } from './env';
import { isAllowedHost } from './lib/hosts';
import { HttpError } from './lib/http';
import type { McpConfig } from './mcp/config';
import { getPlaidError } from './plaid/client';
import type { SyncDeps } from './plaid/sync';
import { registerAccountRoutes } from './routes/accounts';
import { registerAlertRoutes } from './routes/alerts';
import { registerCashRoutes } from './routes/cash';
import { registerChatRoutes } from './routes/chat';
import { registerChatGPTRoutes } from './routes/chatgpt';
import { registerConnectRoutes } from './routes/connect';
import { registerEstateRoutes } from './routes/estate';
import { registerEquityRoutes } from './routes/equity';
import { registerInsuranceRoutes } from './routes/insurance';
import { registerManualAssetRoutes } from './routes/manual-assets';
import { registerMcpRoutes } from './routes/mcp';
import { registerOverviewRoutes } from './routes/overview';
import { registerPhoneAccessRoutes } from './routes/phone-access';
import { registerPlaidRoutes } from './routes/plaid';
import { registerProfileRoutes } from './routes/profile';
import { registerRecurringRoutes } from './routes/recurring';
import { registerReleaseRoutes } from './routes/releases';
import { registerRetirementRoutes } from './routes/retirement';
import { registerTaxRoutes } from './routes/tax';
import { registerTransactionRoutes } from './routes/transactions';
import { registerUpdateRoutes } from './routes/updates';
import { registerSetupRoutes, type SettingsDeps } from './routes/setup';
import { evaluateAlerts } from './services/alerts';
import { ReleaseNotes, appVersion } from './services/releases';
import type { PhoneAccessService } from './services/tailscale';
import type { DesktopUpdater } from './services/updater';
import type { DesktopVaultBridge } from './services/vault';
import type { DocumentStorage } from './storage';
import { API_PREFIX, registerWebApp } from './web';

export type AppDeps = {
  env: Env;
  db: Db;
  plaid: PlaidApi;
  sync: SyncDeps;
  /** Null when no AI provider is configured. */
  ai: AIProvider | null;
  /** Sign in with ChatGPT, for Ask Meld on the user's plan; tests can leave it out. */
  chatgpt?: ChatGPTAuth | null;
  /** Opt-in read-only MCP server settings; defaults from env when omitted in tests. */
  mcp?: McpConfig;
  storage: DocumentStorage;
  /** For changing settings from the app; tests can leave it out. */
  settings?: SettingsDeps;
  /** Phone access over Tailscale; only the desktop app has it. */
  phoneAccess?: PhoneAccessService | null;
  /** Desktop app updates over parent-child IPC; only the packaged desktop app has it. */
  updater?: DesktopUpdater | null;
  /** Desktop isolated Vault browser sessions over parent-child IPC; desktop app only. */
  vault?: DesktopVaultBridge | null;
  /** Release notes from GitHub; tests can pass their own. */
  releases?: ReleaseNotes;
  /** Runtime demo/real DB mode controller; defaults to static `deps.db` and `env.MELD_DEMO`. */
  runtime?: RuntimeMode;
};

/** Effective route dependencies guaranteed non-optional by `registerApi`. */
export type RouteDeps = Omit<AppDeps, 'runtime'> & {
  runtime: RuntimeMode;
  /** Runs non-blocking alert re-evaluation after mutations that affect bills, accounts, or estate gaps. */
  recheckAlerts: (db: Db) => void;
};

const NO_SETTINGS: SettingsDeps = { fromEnv: new Set(), restart: () => {} };

/** The full API. */
export async function buildServer(deps: AppDeps) {
  const app = await createApp(deps.env);
  // Serving the web app too (Docker, desktop): the API moves under /api so app paths
  // like /alerts and API paths like /alerts don't collide. Without it (dev), it stays at /.
  await app.register((api) => registerApi(api, deps), { prefix: deps.env.WEB_DIR ? API_PREFIX : '' });
  if (deps.env.WEB_DIR) await registerWebApp(app, deps.env.WEB_DIR);
  return app;
}

/**
 * Before first-run setup: only the setup routes and the web app that shows the wizard. There's
 * no login yet, except on the desktop app, where only its own window may finish setup.
 */
export async function buildSetupServer(env: Env, settings: SettingsDeps) {
  const app = await createApp(env);
  await app.register(
    async (api) => {
      if (env.DESKTOP_TOKEN) {
        api.addHook('onRequest', async (req, reply) => {
          if (req.routeOptions.config?.public || isDesktopToken(req.headers.authorization, env)) return;
          return reply.code(401).send({ error: 'Unauthorized' });
        });
      }
      api.get('/health', { config: { public: true } }, async () => ({ ok: true }));
      await registerSetupRoutes(api, env, settings, false);
    },
    { prefix: env.WEB_DIR ? API_PREFIX : '' },
  );
  if (env.WEB_DIR) await registerWebApp(app, env.WEB_DIR);
  return app;
}

async function createApp(env: Env) {
  const app = Fastify({
    logger: {
      level: 'info',
      // Keep auth headers and secrets out of logs.
      redact: ['req.headers.authorization', 'req.body.passphrase'],
    },
  });

  app.setErrorHandler((err, req, reply) => {
    const plaidError = getPlaidError(err);
    if (plaidError) {
      // Never log the raw error: axios errors carry request headers, including PLAID-SECRET.
      req.log.warn(
        { plaidError: { type: plaidError.error_type, code: plaidError.error_code, requestId: plaidError.request_id } },
        'Plaid request failed',
      );
      return reply.code(502).send({
        error: plaidError.display_message ?? plaidError.error_message,
        plaidErrorCode: plaidError.error_code,
      });
    }
    // HttpError messages are written for the user, whatever the status.
    if (err instanceof HttpError) return reply.code(err.statusCode).send({ error: err.message });
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) return reply.code(status).send({ error: err instanceof Error ? err.message : 'Bad request' });
    req.log.error({ err }, 'Unhandled error');
    return reply.code(500).send({ error: 'Internal server error' });
  });

  // Before anything else, so no route (setup included) answers a page that rebound its own name to Meld.
  app.addHook('onRequest', async (req, reply) => {
    if (isAllowedHost(req.headers.host, env.ALLOWED_HOSTS)) return;
    return reply
      .code(403)
      .send({ error: `Meld doesn’t answer to ${req.headers.host}. If you reach it through that name, add it to ALLOWED_HOSTS.` });
  });

  app.addHook('onSend', async (_req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('X-Frame-Options', 'DENY');
  });

  await app.register(cors, {
    origin: (origin, cb) => {
      if (!origin) return cb(null, true);
      if (/^(chrome-extension|moz-extension|safari-web-extension):\/\//i.test(origin)) return cb(null, true);
      if (env.CORS_ORIGINS.includes(origin)) return cb(null, true);
      cb(null, false);
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
  });
  await app.register(jwt, { secret: env.SESSION_SECRET });
  // Off by default; routes opt in (the login route, against passphrase guessing).
  await app.register(rateLimit, { global: false });
  return app;
}

async function registerApi(app: FastifyInstance, deps: AppDeps) {
  const { env } = deps;
  const runtime = deps.runtime ?? staticRuntimeMode(deps.db, env);
  const runtimeDeps: RouteDeps = {
    ...deps,
    runtime,
    recheckAlerts: (db: Db) =>
      void evaluateAlerts(db, runtime.isDemo() ? async () => {} : undefined).catch((err) =>
        app.log.error({ err }, 'Alert check failed'),
      ),
  };
  // Inside this scope only, so the web app's files need no login.
  await registerAuth(app, env);
  await app.register(multipart, { limits: { fileSize: MAX_CHAT_PDF_BYTES, files: 1 } });

  app.get('/health', { config: { public: true } }, async () => {
    await runtime.getDb().execute('select 1');
    return { ok: true };
  });

  app.get('/me', async () => ({ user: 'owner' }));
  await registerSetupRoutes(app, env, deps.settings ?? NO_SETTINGS, true, runtime);
  if (deps.phoneAccess) await registerPhoneAccessRoutes(app, env, deps.phoneAccess);
  if (deps.updater) await registerUpdateRoutes(app, deps.updater);
  if (deps.chatgpt) await registerChatGPTRoutes(app, deps.chatgpt);
  const version = appVersion(env);
  app.get(
    '/features',
    async (): Promise<AppFeatures> => ({
      cloudAI: deps.ai !== null,
      cloudAIProvider: deps.ai?.name === 'anthropic' || deps.ai?.name === 'openrouter' ? deps.ai.name : null,
      version,
      updates: !!deps.updater,
      ...(deps.vault ? { vault: true } : {}),
    }),
  );
  await registerReleaseRoutes(app, deps.releases ?? new ReleaseNotes());

  await registerPlaidRoutes(app, runtimeDeps);
  await registerConnectRoutes(app, runtimeDeps);
  await registerAccountRoutes(app, runtimeDeps);
  await registerTransactionRoutes(app, runtimeDeps);
  await registerOverviewRoutes(app, runtimeDeps);
  await registerManualAssetRoutes(app, runtimeDeps);
  await registerInsuranceRoutes(app, runtimeDeps);
  await registerEquityRoutes(app, runtimeDeps);
  await registerProfileRoutes(app, runtimeDeps);
  await registerRetirementRoutes(app, runtimeDeps);
  await registerTaxRoutes(app, runtimeDeps);
  await registerCashRoutes(app, runtimeDeps);
  await registerRecurringRoutes(app, runtimeDeps);
  await registerAlertRoutes(app, runtimeDeps);
  await registerEstateRoutes(app, runtimeDeps);
  await registerChatRoutes(app, runtimeDeps);
  await registerMcpRoutes(app, runtimeDeps);
}
