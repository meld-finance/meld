import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { decrypt, encrypt } from './crypto';

/** Resolves a data file path: explicit env override > beside MELD_CONFIG_FILE > repo default. */
export function resolveDataFile(
  explicit: string | undefined,
  configFile: string | undefined,
  filename: string,
  defaultFile: string,
): string {
  return explicit || (configFile ? path.join(path.dirname(configFile), filename) : defaultFile);
}

/** Creates parent dir (0o700) and atomically writes `content` (0o600) via temp file + rename. */
export async function writeFileAtomic(file: string, content: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${randomUUID()}.tmp`;
  await writeFile(tmp, content, { mode: 0o600 });
  await rename(tmp, file);
}

/** Reads and decrypts a JSON file, returning `null` if absent or unreadable (e.g. different key). */
export function readEncryptedJson<T>(file: string, encryptionKey: string): T | null {
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(decrypt(readFileSync(file, 'utf8').trim(), encryptionKey)) as T;
  } catch {
    return null;
  }
}

/** Encrypts `data` as JSON and atomically writes it to `file`. */
export async function writeEncryptedJson(file: string, encryptionKey: string, data: unknown): Promise<void> {
  await writeFileAtomic(file, `${encrypt(JSON.stringify(data), encryptionKey)}\n`);
}
