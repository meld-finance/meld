import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { AIProvider } from '../ai/provider';
import type { Db } from '../db/client';
import type { Env } from '../env';
import { extractPdfStatementEnvelope, ingestSyncEnvelope, parseStatementText } from './connect';

const SUPPORTED_EXTS = new Set(['.ofx', '.qfx', '.csv', '.fdx', '.pdf']);

export function resolveDropzoneDir(env: Pick<Env, 'DROPZONE_DIR' | 'DOCUMENTS_DIR'>): string {
  if (env.DROPZONE_DIR) return env.DROPZONE_DIR;
  if (env.DOCUMENTS_DIR) return path.resolve(env.DOCUMENTS_DIR, '..', 'dropzone');
  return path.resolve(process.cwd(), 'data', 'dropzone');
}

/**
 * Scans the Statement Dropzone directory once, ingesting any new `.ofx`, `.qfx`, `.csv`, `.fdx`,
 * or `.pdf` files and moving them into `processed/` (or `failed/` with an error note).
 */
export async function scanDropzoneOnce(deps: {
  dir: string;
  getDb: () => Db;
  isDemo: () => boolean;
  ai: AIProvider | null;
  log?: (msg: string) => void;
}): Promise<{ processed: number; failed: number }> {
  const { dir, getDb, isDemo, ai, log } = deps;
  if (isDemo()) return { processed: 0, failed: 0 };

  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
    return { processed: 0, failed: 0 };
  }

  const processedDir = path.join(dir, 'processed');
  const failedDir = path.join(dir, 'failed');
  let processed = 0;
  let failed = 0;

  for (const entry of readdirSync(dir)) {
    if (entry.startsWith('.') || entry === 'processed' || entry === 'failed') continue;
    const fullPath = path.join(dir, entry);
    let st;
    try {
      st = statSync(fullPath);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;

    const ext = path.extname(entry).toLowerCase();
    if (!SUPPORTED_EXTS.has(ext)) continue;

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    try {
      const db = getDb();
      if (ext === '.pdf') {
        if (!ai) throw new Error('Configure an AI provider in Settings to extract PDF statements, or drop an OFX/QFX/CSV file.');
        const buf = readFileSync(fullPath);
        const envelope = await extractPdfStatementEnvelope(ai, buf, entry);
        await ingestSyncEnvelope(db, envelope);
      } else {
        const content = readFileSync(fullPath, 'utf8');
        const envelope = parseStatementText({ filename: entry, content, format: 'auto' });
        await ingestSyncEnvelope(db, envelope);
      }
      mkdirSync(processedDir, { recursive: true });
      renameSync(fullPath, path.join(processedDir, `${stamp}-${entry}`));
      processed++;
      log?.(`[dropzone] Ingested statement ${entry}`);
    } catch (err) {
      mkdirSync(failedDir, { recursive: true });
      const dest = path.join(failedDir, `${stamp}-${entry}`);
      try {
        renameSync(fullPath, dest);
        writeFileSync(`${dest}.error.txt`, `${(err as Error).message}\n`, 'utf8');
      } catch {
        // Ignore move races
      }
      failed++;
      log?.(`[dropzone] Failed to ingest ${entry}: ${(err as Error).message}`);
    }
  }

  return { processed, failed };
}

/** Periodically scans the Statement Dropzone folder while Meld is running. */
export function startDropzoneWatcher(deps: {
  dir: string;
  getDb: () => Db;
  isDemo: () => boolean;
  ai: AIProvider | null;
  intervalMs?: number;
  log?: (msg: string) => void;
}): () => void {
  try {
    mkdirSync(deps.dir, { recursive: true });
  } catch {
    // Directory creation may fail in read-only test containers; skip watcher quietly.
    return () => {};
  }
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await scanDropzoneOnce(deps);
    } finally {
      busy = false;
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), deps.intervalMs ?? 10_000);
  timer.unref?.();
  return () => clearInterval(timer);
}
