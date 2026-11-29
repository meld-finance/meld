import type { DesktopUpdateIpcMessage, DesktopUpdateIpcRequest, UpdateState } from '@meld/shared';
import type { PlaidApi } from 'plaid';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../db/client';
import { loadEnv } from '../env';
import { buildServer } from '../server';
import { createIpcUpdater, type DesktopUpdater, type UpdateIpcChannel } from '../services/updater';
import type { DocumentStorage } from '../storage';

const PASSPHRASE = 'correct horse battery';

function createFakeChannel(initial: UpdateState = { status: 'idle' }) {
  let state: UpdateState = initial;
  const listeners = new Set<(msg: unknown) => void>();
  const sent: DesktopUpdateIpcRequest[] = [];
  let autoReply = true;

  function emit(msg: DesktopUpdateIpcMessage) {
    for (const listener of listeners) listener(msg);
  }

  const channel: UpdateIpcChannel = {
    send(msg) {
      sent.push(msg);
      if (!autoReply) return;
      if (msg.type === 'update-state') {
        emit({ type: 'update-reply', id: msg.id, state });
      } else if (msg.type === 'update-check') {
        state = { status: 'checking' };
        emit({ type: 'update-reply', id: msg.id, state });
      } else if (msg.type === 'update-download') {
        const version = state.status === 'available' || state.status === 'error' ? state.version! : '0.0.0';
        state = { status: 'downloading', version, percent: 0 };
        emit({ type: 'update-reply', id: msg.id, state });
      }
    },
    onMessage(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };

  return {
    channel,
    sent,
    setState(next: UpdateState) {
      state = next;
      emit({ type: 'update-state', state });
    },
    setAutoReply(value: boolean) {
      autoReply = value;
    },
  };
}

function makeServer(updater?: DesktopUpdater | null) {
  const env = loadEnv({
    DATABASE_URL: 'postgres://unused@127.0.0.1:5432/unused',
    APP_PASSPHRASE: PASSPHRASE,
    SESSION_SECRET: 'x'.repeat(32),
    ENCRYPTION_KEY: Buffer.alloc(32, 3).toString('base64'),
  });
  const db = {} as Db;
  const plaid = {} as PlaidApi;
  return buildServer({
    env,
    db,
    plaid,
    sync: { db, plaid, encryptionKey: env.ENCRYPTION_KEY },
    ai: null,
    storage: {} as DocumentStorage,
    updater,
  });
}

describe('createIpcUpdater', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns null when no IPC channel is available', () => {
    expect(createIpcUpdater({ channel: null })).toBeNull();
  });

  it('requests initial state once, then follows pushed state updates', async () => {
    const fake = createFakeChannel({ status: 'idle' });
    const updater = createIpcUpdater({ channel: fake.channel })!;

    expect(await updater.getState()).toEqual({ status: 'idle' });
    expect(fake.sent).toHaveLength(1);

    // Cached until Electron pushes a change.
    expect(await updater.getState()).toEqual({ status: 'idle' });
    expect(fake.sent).toHaveLength(1);

    fake.setState({ status: 'available', version: '0.2.0' });
    expect(await updater.getState()).toEqual({ status: 'available', version: '0.2.0' });
  });

  it('rejects download when no update is available and is idempotent while downloading/ready', async () => {
    const fake = createFakeChannel({ status: 'current' });
    const updater = createIpcUpdater({ channel: fake.channel })!;

    await expect(updater.download()).rejects.toMatchObject({ statusCode: 409 });

    fake.setState({ status: 'available', version: '0.2.0' });
    expect(await updater.download()).toEqual({ status: 'downloading', version: '0.2.0', percent: 0 });

    const before = fake.sent.length;
    expect(await updater.download()).toEqual({ status: 'downloading', version: '0.2.0', percent: 0 });
    expect(fake.sent.length).toBe(before);

    fake.setState({ status: 'ready', version: '0.2.0' });
    expect(await updater.download()).toEqual({ status: 'ready', version: '0.2.0' });
    expect(fake.sent.length).toBe(before);
  });

  it('installs only when ready, delays the IPC trigger, and deduplicates repeat calls', async () => {
    vi.useFakeTimers();
    const fake = createFakeChannel({ status: 'available', version: '0.2.0' });
    const updater = createIpcUpdater({ channel: fake.channel, installDelayMs: 150 })!;

    await expect(updater.install()).rejects.toMatchObject({ statusCode: 409 });

    fake.setState({ status: 'ready', version: '0.2.0' });
    expect(await updater.install()).toEqual({ ok: true, version: '0.2.0' });
    expect(await updater.install()).toEqual({ ok: true, version: '0.2.0' });

    // Not sent yet before the response-flush delay elapses.
    expect(fake.sent.filter((m) => m.type === 'update-install')).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(150);
    expect(fake.sent.filter((m) => m.type === 'update-install')).toHaveLength(1);
  });

  it('fails with 503 if the desktop process does not answer in time', async () => {
    vi.useFakeTimers();
    const fake = createFakeChannel({ status: 'idle' });
    fake.setAutoReply(false);
    const updater = createIpcUpdater({ channel: fake.channel, timeoutMs: 200 })!;

    const promise = updater.getState();
    const assertion = expect(promise).rejects.toMatchObject({ statusCode: 503 });
    await vi.advanceTimersByTimeAsync(200);
    await assertion;
  });
});

describe('update HTTP routes', () => {
  it('hides update routes and reports updates: false when no desktop updater is present', async () => {
    const app = await makeServer(null);
    const { token } = (await app.inject({ method: 'POST', url: '/auth/login', payload: { passphrase: PASSPHRASE } })).json();
    const headers = { authorization: `Bearer ${token}` };

    expect((await app.inject({ method: 'GET', url: '/features', headers })).json().updates).toBe(false);
    expect((await app.inject({ method: 'GET', url: '/updates', headers })).statusCode).toBe(404);
    await app.close();
  });

  it('requires authentication and lets a phone/browser session check, download, and install updates', async () => {
    const fake = createFakeChannel({ status: 'idle' });
    const updater = createIpcUpdater({ channel: fake.channel, installDelayMs: 5 })!;
    const app = await makeServer(updater);

    // Every update endpoint requires login.
    expect((await app.inject({ method: 'GET', url: '/updates' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/updates/check' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/updates/download' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/updates/install' })).statusCode).toBe(401);

    const { token } = (await app.inject({ method: 'POST', url: '/auth/login', payload: { passphrase: PASSPHRASE } })).json();
    const headers = { authorization: `Bearer ${token}` };

    expect((await app.inject({ method: 'GET', url: '/features', headers })).json().updates).toBe(true);
    expect((await app.inject({ method: 'GET', url: '/updates', headers })).json()).toEqual({ status: 'idle' });

    const checked = await app.inject({ method: 'POST', url: '/updates/check', headers });
    expect(checked.statusCode).toBe(200);
    expect(checked.json()).toEqual({ status: 'checking' });

    // Simulate Electron finding a release.
    fake.setState({ status: 'available', version: '0.3.0' });
    expect((await app.inject({ method: 'GET', url: '/updates', headers })).json()).toEqual({
      status: 'available',
      version: '0.3.0',
    });

    // Cannot install before downloading.
    expect((await app.inject({ method: 'POST', url: '/updates/install', headers })).statusCode).toBe(409);

    const downloaded = await app.inject({ method: 'POST', url: '/updates/download', headers });
    expect(downloaded.statusCode).toBe(200);
    expect(downloaded.json()).toEqual({ status: 'downloading', version: '0.3.0', percent: 0 });

    // Simulate Electron finishing the download.
    fake.setState({ status: 'ready', version: '0.3.0' });
    const installed = await app.inject({ method: 'POST', url: '/updates/install', headers });
    expect(installed.statusCode).toBe(200);
    expect(installed.json()).toEqual({ ok: true, version: '0.3.0' });

    await new Promise((r) => setTimeout(r, 20));
    expect(fake.sent.filter((m) => m.type === 'update-install')).toHaveLength(1);
    await app.close();
  });
});
