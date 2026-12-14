import type { InstitutionRecipe, SessionCaptureBundle } from '@meld/connect';
import type { DesktopVaultIpcReply, DesktopVaultIpcRequest } from '@meld/shared';
import { HttpError } from '../lib/http';
import { processUpdateChannel } from './updater';

/** Allow up to 10 minutes for the user to complete sign-in, 2FA/Passkey, and finish sync. */
const VAULT_SESSION_TIMEOUT_MS = 10 * 60 * 1000;
const SHORT_IPC_TIMEOUT_MS = 10 * 1000;

export class VaultSwitchToBrowserError extends Error {
  constructor() {
    super('SWITCH_TO_BROWSER');
    this.name = 'VaultSwitchToBrowserError';
  }
}

export type DesktopVaultBridge = {
  openSession: (partitionId: string, recipe: InstitutionRecipe) => Promise<SessionCaptureBundle>;
  openExternalUrl?: (url: string) => Promise<boolean>;
  revealPath?: (targetPath: string) => Promise<boolean>;
};

export type VaultIpcChannel = {
  send: (msg: DesktopVaultIpcRequest) => void;
  onMessage: (listener: (msg: unknown) => void) => () => void;
};

/**
 * Bridges HTTP `/connect/vault/open` and Browser Handoff desktop actions in `@meld/api` to
 * Electron's `VaultManager` over the parent-child IPC channel. Returns null outside desktop.
 */
export function createIpcVault(
  options: { channel?: VaultIpcChannel | null; timeoutMs?: number } = {},
): DesktopVaultBridge | null {
  const channel =
    options.channel === undefined
      ? (processUpdateChannel() as unknown as VaultIpcChannel | null)
      : options.channel;
  if (!channel) return null;
  const activeChannel = channel;

  const timeoutMs = options.timeoutMs ?? VAULT_SESSION_TIMEOUT_MS;
  let nextId = 1;
  const pending = new Map<
    number,
    {
      resolve: (reply: Extract<DesktopVaultIpcReply, { ok: true }>) => void;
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
      entry.resolve(msg);
    } else if (msg.switchToBrowser) {
      entry.reject(new VaultSwitchToBrowserError());
    } else {
      entry.reject(new HttpError(msg.cancelled ? 499 : 502, msg.error));
    }
  });

  function sendRequest(
    buildMsg: (id: number) => DesktopVaultIpcRequest,
    ms: number,
    timeoutLabel: string,
  ): Promise<Extract<DesktopVaultIpcReply, { ok: true }>> {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new HttpError(504, timeoutLabel));
      }, ms);
      pending.set(id, { resolve, reject, timer });
      try {
        activeChannel.send(buildMsg(id));
      } catch {
        clearTimeout(timer);
        pending.delete(id);
        reject(new HttpError(503, 'Could not reach the Meld desktop manager.'));
      }
    });
  }

  return {
    async openSession(partitionId, recipe) {
      const reply = await sendRequest(
        (id) => ({ type: 'vault-open', id, partitionId, recipe }),
        timeoutMs,
        'Meld Vault session timed out before completing sync.',
      );
      if (!reply.capture) {
        throw new HttpError(502, 'Meld Vault returned an empty session capture.');
      }
      return reply.capture;
    },
    async openExternalUrl(url) {
      try {
        await sendRequest(
          (id) => ({ type: 'vault-open-external', id, url }),
          SHORT_IPC_TIMEOUT_MS,
          'Timed out opening default browser.',
        );
        return true;
      } catch {
        return false;
      }
    },
    async revealPath(targetPath) {
      try {
        await sendRequest(
          (id) => ({ type: 'vault-reveal-path', id, targetPath }),
          SHORT_IPC_TIMEOUT_MS,
          'Timed out opening Finder.',
        );
        return true;
      } catch {
        return false;
      }
    },
  };
}
