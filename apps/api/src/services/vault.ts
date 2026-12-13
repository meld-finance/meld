import type { InstitutionRecipe, SessionCaptureBundle } from '@meld/connect';
import type { DesktopVaultIpcReply, DesktopVaultIpcRequest } from '@meld/shared';
import { HttpError } from '../lib/http';
import { processUpdateChannel } from './updater';

/** Allow up to 10 minutes for the user to complete sign-in, 2FA/Passkey, and click "Sync to Meld". */
const VAULT_SESSION_TIMEOUT_MS = 10 * 60 * 1000;

export type DesktopVaultBridge = {
  openSession: (partitionId: string, recipe: InstitutionRecipe) => Promise<SessionCaptureBundle>;
};

export type VaultIpcChannel = {
  send: (msg: DesktopVaultIpcRequest) => void;
  onMessage: (listener: (msg: unknown) => void) => () => void;
};

/**
 * Bridges HTTP `/connect/vault/open` requests in `@meld/api` to Electron's isolated Vault
 * `BrowserWindow` manager over the parent-child IPC channel. Returns null outside the desktop app.
 */
export function createIpcVault(options: { channel?: VaultIpcChannel | null; timeoutMs?: number } = {}): DesktopVaultBridge | null {
  const channel =
    options.channel === undefined
      ? (processUpdateChannel() as unknown as VaultIpcChannel | null)
      : options.channel;
  if (!channel) return null;

  const timeoutMs = options.timeoutMs ?? VAULT_SESSION_TIMEOUT_MS;
  let nextId = 1;
  const pending = new Map<
    number,
    {
      resolve: (capture: SessionCaptureBundle) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  channel.onMessage((raw) => {
    if (!raw || typeof raw !== 'object' || !('type' in raw)) return;
    const msg = raw as DesktopVaultIpcReply;
    if (msg.type !== 'vault-reply') return;
    const entry = pending.get(msg.id);
    if (!entry) return;
    clearTimeout(entry.timer);
    pending.delete(msg.id);
    if (msg.ok) {
      entry.resolve(msg.capture);
    } else {
      entry.reject(new HttpError(msg.cancelled ? 499 : 502, msg.error));
    }
  });

  return {
    openSession(partitionId, recipe) {
      const id = nextId++;
      return new Promise<SessionCaptureBundle>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new HttpError(504, 'Meld Vault session timed out before completing sync.'));
        }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        try {
          channel.send({ type: 'vault-open', id, partitionId, recipe });
        } catch {
          clearTimeout(timer);
          pending.delete(id);
          reject(new HttpError(503, 'Could not reach the Meld desktop Vault manager.'));
        }
      });
    },
  };
}
