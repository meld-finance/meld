import { INSTITUTION_RECIPES } from '@meld/connect';
import type { DesktopVaultIpcReply, DesktopVaultIpcRequest } from '@meld/shared';
import { describe, expect, it } from 'vitest';
import { createIpcVault } from './vault';

describe('createIpcVault', () => {
  it('round-trips vault-open requests and session captures over the Electron parent-child IPC channel', async () => {
    const listeners = new Set<(msg: unknown) => void>();
    const sent: DesktopVaultIpcRequest[] = [];

    const vault = createIpcVault({
      channel: {
        send: (msg) => {
          sent.push(msg);
          const reply: DesktopVaultIpcReply = {
            type: 'vault-reply',
            id: msg.id,
            ok: true,
            capture: {
              provider: 'vault',
              pageUrl: 'https://secure.chase.com/dashboard',
              accountCards: [{ name: 'Total Checking ••4821', mask: '4821', balance: 4200.5 }],
            },
          };
          for (const fn of listeners) fn(reply);
        },
        onMessage: (fn) => {
          listeners.add(fn);
          return () => listeners.delete(fn);
        },
      },
    });

    expect(vault).not.toBeNull();
    const capture = await vault!.openSession('part-1', INSTITUTION_RECIPES[0]!);
    expect(sent[0]).toMatchObject({ type: 'vault-open', partitionId: 'part-1' });
    expect(capture.accountCards?.[0]?.balance).toBe(4200.5);
  });

  it('propagates user cancellation cleanly', async () => {
    const listeners = new Set<(msg: unknown) => void>();
    const vault = createIpcVault({
      channel: {
        send: (msg) => {
          const reply: DesktopVaultIpcReply = {
            type: 'vault-reply',
            id: msg.id,
            ok: false,
            cancelled: true,
            error: 'Vault window closed before syncing.',
          };
          for (const fn of listeners) fn(reply);
        },
        onMessage: (fn) => {
          listeners.add(fn);
          return () => listeners.delete(fn);
        },
      },
    });

    await expect(vault!.openSession('part-2', INSTITUTION_RECIPES[0]!)).rejects.toThrow(/closed before syncing/);
  });
});
