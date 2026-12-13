import { createChatGPTAuth } from './ai/chatgpt-auth';
import { createAIProvider } from './ai/provider';
import { readSettings, settingsFromEnv, withSettingsFile, writeSettings } from './config-file';
import { createDb } from './db/client';
import { migrateAll } from './db/migrations';
import { documents } from './db/schema';
import { createDemoModeController } from './demo/mode';
import { ensureDatabase, ensureDemoData, seedDemo } from './demo/seed';
import { configuredDatabaseUrls, loadEnv, setupComplete } from './env';
import { fetchYahooCloses } from './lib/prices';
import { createMcpConfig } from './mcp/config';
import { createPlaidClient } from './plaid/client';
import { syncAllItems } from './plaid/sync';
import { pruneOrphanDocuments } from './services/documents';
import type { SettingsDeps } from './routes/setup';
import { buildServer, buildSetupServer } from './server';
import { evaluateAlerts } from './services/alerts';
import { syncAllDirectConnections } from './services/connect';
import { resolveDropzoneDir, startDropzoneWatcher } from './services/dropzone';
import { recordSnapshot } from './services/overview';
import { PhoneAccessService } from './services/tailscale';
import { createIpcUpdater } from './services/updater';
import { createIpcVault } from './services/vault';
import { createStorage } from './storage';

const SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000;
/** Exit status that asks whoever runs the API (Docker, the desktop app) to start it again, e.g. after new settings. */
const RESTART_EXIT_CODE = 75;

// Settings saved from the app fill in whatever the environment leaves unset.
const env = loadEnv(withSettingsFile(process.env));
// Demo data lives in its own database, which Meld creates and keeps up to date itself.
const demo = env.MELD_DEMO && setupComplete(env);
if (demo) await ensureDatabase(env.DATABASE_URL);
if (env.MIGRATE_ON_START) {
  await migrateAll([...new Set([...configuredDatabaseUrls(), env.DATABASE_URL])], env.MIGRATIONS_DIR);
} else if (demo) {
  await migrateAll([env.DATABASE_URL], env.MIGRATIONS_DIR);
}

let app: Awaited<ReturnType<typeof buildSetupServer>>;
const settings: SettingsDeps = {
  fromEnv: settingsFromEnv(process.env),
  restart: () => {
    app.log.info('Settings saved; restarting');
    // Let the response finish, then exit for a fresh start with the new settings.
    setTimeout(() => void app.close().finally(() => process.exit(RESTART_EXIT_CODE)), 100);
  },
};

if (!setupComplete(env)) {
  app = await buildSetupServer(env, settings);
  app.log.warn('Meld isn’t set up yet; serving first-run setup only.');
  await app.listen({ port: env.API_PORT, host: env.API_HOST });
} else {
  await startMeld();
}

async function startMeld() {
  const { db: initialDb, sql: initialSql } = createDb(env.DATABASE_URL);
  const plaid = createPlaidClient(env);
  const sync = { db: initialDb, plaid, encryptionKey: env.ENCRYPTION_KEY };
  const ai = createAIProvider(env);
  const chatgpt = createChatGPTAuth(env);
  const mcp = createMcpConfig(env);
  const storage = createStorage(env);
  const phoneAccess = env.TAILSCALE_CONTROL ? new PhoneAccessService(`http://127.0.0.1:${env.API_PORT}`) : null;
  const updater = env.DESKTOP_UPDATES ? createIpcUpdater() : null;
  const vault = createIpcVault();
  const runtime = createDemoModeController({
    env,
    initialDb,
    initialSql,
    persistDemo: async (enabled) => {
      if (!env.MELD_CONFIG_FILE || settings.fromEnv.has('MELD_DEMO')) return;
      const current = readSettings(env.MELD_CONFIG_FILE, env.ENCRYPTION_KEY);
      const next = { ...current };
      if (enabled) next.MELD_DEMO = '1';
      else {
        delete next.MELD_DEMO;
        next.MELD_DIRECT = '1';
      }
      await writeSettings(env.MELD_CONFIG_FILE, env.ENCRYPTION_KEY, next);
    },
    migrate: (url) => migrateAll([url], env.MIGRATIONS_DIR),
    ensureDemoData: (db) => ensureDemoData(db, { fetchCloses: fetchYahooCloses }),
    seedDemo: (db) => seedDemo(db, { fetchCloses: fetchYahooCloses }),
    onRealDbReady: (db) => {
      void recordSnapshot(db).catch((err) => app.log.error({ err }, 'Net worth snapshot failed'));
    },
  });
  // Before listening, so the first page already has the demo household. Only tickers go out, for today's prices.
  const refreshDemo = (db = runtime.getDb()) => ensureDemoData(db, { fetchCloses: fetchYahooCloses });
  // A failed rebuild leaves the last demo data in place rather than stopping Meld from starting.
  if (demo) await refreshDemo().catch((err) => console.error('Building demo data failed', err));
  app = await buildServer({ env, db: initialDb, plaid, sync, ai, chatgpt, mcp, storage, settings, phoneAccess, updater, vault, runtime });
  const stopDropzone = startDropzoneWatcher({
    dir: resolveDropzoneDir(env),
    getDb: () => runtime.getDb(),
    isDemo: () => runtime.isDemo(),
    ai,
    log: (msg) => app.log.info(msg),
  });
  app.addHook('onClose', async () => {
    stopDropzone();
    await runtime.close?.();
  });
  if (!ai) app.log.warn('No AI provider configured (ANTHROPIC_API_KEY and OPENROUTER_API_KEY are empty); AI features are disabled.');

  // Localhost only unless API_HOST says otherwise (the Docker setup listens inside its private network).
  await app.listen({ port: env.API_PORT, host: env.API_HOST });

  // Meld's port can change between starts, so phone access is set up again each time.
  if (phoneAccess && env.PHONE_ACCESS) {
    void phoneAccess.enable().catch((err) => app.log.warn({ err }, 'Couldn’t turn phone access back on'));
  }

  // Local stand-in for Plaid webhooks: refresh all items periodically. The snapshot
  // also runs on its own so net-worth history gets a point each day even with no items.
  async function scheduledRefresh() {
    const isDemo = runtime.isDemo();
    const db = runtime.getDb();
    // Demo data has nothing to sync; it's rebuilt once it's a couple of days old.
    if (isDemo) await refreshDemo(db).catch((err) => app.log.error({ err }, 'Refreshing demo data failed'));
    else {
      await syncAllItems({ ...sync, db }, (msg) => app.log.warn(msg));
      await syncAllDirectConnections({ db, encryptionKey: env.ENCRYPTION_KEY }, (msg) => app.log.warn(msg));
    }
    await recordSnapshot(db).catch((err) => app.log.error({ err }, 'Net worth snapshot failed'));
    // Due dates come closer without any new data, so check even when nothing synced.
    await evaluateAlerts(db, isDemo ? async () => {} : undefined).catch((err) => app.log.error({ err }, 'Alert check failed'));
    await pruneOrphanDocuments(db, storage).catch((err) => app.log.error({ err }, 'Document cleanup failed'));
  }
  void recordSnapshot(runtime.getDb()).catch((err) => app.log.error({ err }, 'Net worth snapshot failed'));
  void (async () => {
    const db = runtime.getDb();
    // Documents uploaded before encryption was added are encrypted once, on the next start.
    // Done before the orphan cleanup so the two never touch the same file at once.
    try {
      const rows = await db.select({ key: documents.storageKey }).from(documents);
      const n = await storage.encryptExisting(rows.map((r) => r.key));
      if (n) app.log.info(`Encrypted ${n} stored document${n === 1 ? '' : 's'}`);
    } catch (err) {
      app.log.error({ err }, 'Encrypting stored documents failed');
    }
    await pruneOrphanDocuments(db, storage).catch((err) => app.log.error({ err }, 'Document cleanup failed'));
  })();
  setInterval(() => void scheduledRefresh(), SYNC_INTERVAL_MS);
}
