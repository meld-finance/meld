import type { DesktopUpdateIpcMessage, DesktopUpdateIpcRequest, UpdateInstallResponse, UpdateState } from '@meld/shared';
import { HttpError } from '../lib/http';

const IPC_TIMEOUT_MS = 5_000;
/** Short delay before asking Electron to quit and install, so the HTTP response finishes sending over Tailscale. */
const DEFAULT_INSTALL_DELAY_MS = 150;

export type DesktopUpdater = {
  getState: () => Promise<UpdateState>;
  check: () => Promise<UpdateState>;
  download: () => Promise<UpdateState>;
  install: () => Promise<UpdateInstallResponse>;
};

export type UpdateIpcChannel = {
  send: (msg: DesktopUpdateIpcRequest) => void;
  onMessage: (listener: (msg: unknown) => void) => () => void;
};

type ElectronParentPort = {
  postMessage: (msg: unknown) => void;
  on: (event: 'message', listener: (event: { data: unknown }) => void) => void;
  off?: (event: 'message', listener: (event: { data: unknown }) => void) => void;
  removeListener?: (event: 'message', listener: (event: { data: unknown }) => void) => void;
  start?: () => void;
};

/**
 * Connects to the Electron parent process's IPC channel: `process.parentPort` inside a packaged
 * utilityProcess, or `process.send` in desktop dev mode. Returns null outside the desktop app.
 */
export function processUpdateChannel(): UpdateIpcChannel | null {
  const parentPort = (process as unknown as { parentPort?: ElectronParentPort }).parentPort;
  if (parentPort && typeof parentPort.postMessage === 'function') {
    parentPort.start?.();
    return {
      send: (msg) => parentPort.postMessage(msg),
      onMessage: (listener) => {
        const wrapped = (event: { data: unknown }) => listener(event.data);
        parentPort.on('message', wrapped);
        return () => {
          if (parentPort.off) parentPort.off('message', wrapped);
          else parentPort.removeListener?.('message', wrapped);
        };
      },
    };
  }
  if (typeof process.send === 'function') {
    const send = process.send.bind(process);
    return {
      send: (msg) => {
        if (process.connected) send(msg);
      },
      onMessage: (listener) => {
        process.on('message', listener);
        return () => void process.off('message', listener);
      },
    };
  }
  return null;
}

type Pending = {
  resolve: (state: UpdateState) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

export type IpcUpdaterOptions = {
  channel?: UpdateIpcChannel | null;
  timeoutMs?: number;
  installDelayMs?: number;
};

/** Bridges HTTP update routes to Electron's Updater over the parent-child IPC channel. */
export function createIpcUpdater(options: IpcUpdaterOptions = {}): DesktopUpdater | null {
  const channel = options.channel === undefined ? processUpdateChannel() : options.channel;
  if (!channel) return null;

  const timeoutMs = options.timeoutMs ?? IPC_TIMEOUT_MS;
  const installDelayMs = options.installDelayMs ?? DEFAULT_INSTALL_DELAY_MS;
  let cached: UpdateState | null = null;
  let nextId = 1;
  let installingVersion: string | null = null;
  const pending = new Map<number, Pending>();

  channel.onMessage((raw) => {
    if (!raw || typeof raw !== 'object' || !('type' in raw)) return;
    const msg = raw as DesktopUpdateIpcMessage;
    if (msg.type === 'update-state') {
      cached = msg.state;
      return;
    }
    if (msg.type === 'update-reply') {
      cached = msg.state;
      const entry = pending.get(msg.id);
      if (!entry) return;
      clearTimeout(entry.timer);
      pending.delete(msg.id);
      entry.resolve(msg.state);
    }
  });

  function request(type: 'update-state' | 'update-check' | 'update-download'): Promise<UpdateState> {
    const id = nextId++;
    return new Promise<UpdateState>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new HttpError(503, 'The desktop app didn’t answer. Try again.'));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      try {
        channel!.send({ type, id });
      } catch {
        clearTimeout(timer);
        pending.delete(id);
        reject(new HttpError(503, 'The desktop app didn’t answer. Try again.'));
      }
    });
  }

  return {
    async getState() {
      return cached ?? request('update-state');
    },
    async check() {
      return request('update-check');
    },
    async download() {
      const current = cached ?? (await request('update-state'));
      if (current.status === 'downloading' || current.status === 'ready') return current;
      if (current.status !== 'available' && !(current.status === 'error' && current.version)) {
        throw new HttpError(409, 'No update is available to download.');
      }
      return request('update-download');
    },
    async install() {
      if (installingVersion) return { ok: true, version: installingVersion };
      const current = await request('update-state');
      if (current.status !== 'ready') {
        throw new HttpError(409, 'No downloaded update is ready to install.');
      }
      installingVersion = current.version;
      setTimeout(() => {
        try {
          channel.send({ type: 'update-install' });
        } catch {
          installingVersion = null;
        }
      }, installDelayMs);
      return { ok: true, version: current.version };
    },
  };
}
