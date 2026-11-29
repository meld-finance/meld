import type { DesktopBridge, FeedbackInstallMethod, UpdateInstallResponse, UpdateState } from '@meld/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

import { api, getAuthToken } from './api';
import { API_URL } from './config';
import { confirm } from './confirm';
import { useFeatures } from './queries/chat-app';
import { keys } from './queries/keys';

/** Poll every second while checking or downloading so progress stays smooth; quietly otherwise. */
const ACTIVE_POLL_MS = 1_000;
const IDLE_POLL_MS = 5 * 60_000;
const RESTART_INITIAL_WAIT_MS = 2_000;
const RESTART_POLL_MS = 1_500;
const RESTART_TIMEOUT_MS = 90_000;

export type RestartState =
  | { status: 'restarting'; version: string }
  | { status: 'timeout'; version: string; message: string }
  | { status: 'error'; version: string; message: string };

let currentRestart: RestartState | null = null;
const restartListeners = new Set<() => void>();

function setRestart(next: RestartState | null) {
  currentRestart = next;
  for (const listener of restartListeners) listener();
}

function subscribeRestart(listener: () => void) {
  restartListeners.add(listener);
  return () => {
    restartListeners.delete(listener);
  };
}

function getRestartSnapshot() {
  return currentRestart;
}

/** Shared across the top-bar pill and the release notes page while a remote update restarts Meld. */
export function useRestartState(): RestartState | null {
  return useSyncExternalStore(subscribeRestart, getRestartSnapshot, getRestartSnapshot);
}

/** The desktop app's bridge (its window's preload sets it); null in a browser, on a phone and in native builds. */
export function desktop(): DesktopBridge | null {
  if (typeof window === 'undefined') return null;
  return (window as { meldDesktop?: DesktopBridge }).meldDesktop ?? null;
}

/** Infers the GitHub / Tally install option only when running inside the Electron desktop window. */
export function desktopInstallMethod(bridge: DesktopBridge | null): FeedbackInstallMethod | null {
  if (!bridge) return null;
  if (bridge.platform === 'win32') return 'Windows app';
  if (bridge.platform === 'darwin') return 'Mac app';
  if (bridge.platform === 'linux') return null;
  return typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent) ? 'Windows app' : 'Mac app';
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type ProbeResult = { kind: 'up'; version: string | null } | { kind: 'unauthorized' } | { kind: 'down' };

async function probeServer(): Promise<ProbeResult> {
  const headers: Record<string, string> = {};
  const token = getAuthToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  try {
    const res = await fetch(`${API_URL}/features`, { headers, cache: 'no-store' });
    if (res.status === 401) return { kind: 'unauthorized' };
    if (!res.ok) return { kind: 'down' };
    const data = (await res.json().catch(() => null)) as { version?: string | null } | null;
    return { kind: 'up', version: data?.version ?? null };
  } catch {
    return { kind: 'down' };
  }
}

/** Waits for the desktop app to restart and come back online after a remote update install. */
async function waitForAppRestart(previousVersion: string | null): Promise<boolean> {
  const deadline = Date.now() + RESTART_TIMEOUT_MS;
  let sawDown = false;
  await sleep(RESTART_INITIAL_WAIT_MS);
  while (Date.now() < deadline) {
    const probe = await probeServer();
    if (probe.kind === 'down') {
      sawDown = true;
    } else if (probe.kind === 'unauthorized') {
      return true;
    } else if (sawDown || (previousVersion && probe.version && probe.version !== previousVersion)) {
      return true;
    }
    await sleep(RESTART_POLL_MS);
  }
  return false;
}

/** The desktop app's update state, kept current both in its own window and from browsers/phones; null when updates aren't available. */
export function useUpdateState(): UpdateState | null {
  const bridge = desktop();
  const features = useFeatures();
  const restart = useRestartState();
  const [ipcState, setIpcState] = useState<UpdateState | null>(bridge ? { status: 'idle' } : null);

  useEffect(() => {
    if (!bridge) return;
    let live = true;
    const off = bridge.onUpdateState(setIpcState);
    void bridge.getUpdateState().then((s) => live && setIpcState(s));
    return () => {
      live = false;
      off();
    };
  }, [bridge]);

  const remoteEnabled = !bridge && !!features.data?.updates;
  const remote = useQuery({
    queryKey: keys.updates,
    queryFn: () => api<UpdateState>('/updates'),
    enabled: remoteEnabled && !restart,
    refetchInterval: (q) => {
      const status = q.state.data?.status;
      return status === 'checking' || status === 'downloading' ? ACTIVE_POLL_MS : IDLE_POLL_MS;
    },
  });

  if (bridge) return ipcState;
  if (!remoteEnabled) return null;
  return remote.data ?? null;
}

/** Update state plus actions (check, download, restart to install) that work in the desktop window and from a phone/browser. */
export function useUpdates() {
  const bridge = desktop();
  const qc = useQueryClient();
  const features = useFeatures();
  const state = useUpdateState();
  const restart = useRestartState();
  const isRemote = !bridge;
  const currentVersion = bridge?.version || features.data?.version || null;

  const check = useCallback(async () => {
    if (bridge) {
      await bridge.checkForUpdates();
      return;
    }
    try {
      const next = await api<UpdateState>('/updates/check', { method: 'POST' });
      qc.setQueryData<UpdateState>(keys.updates, next);
    } catch (err) {
      const next: UpdateState = {
        status: 'error',
        message: err instanceof Error ? err.message : 'Couldn’t check for updates. Try again.',
      };
      qc.setQueryData<UpdateState>(keys.updates, () => next);
    }
  }, [bridge, qc]);

  const download = useCallback(async () => {
    if (bridge) {
      await bridge.downloadUpdate();
      return;
    }
    try {
      const next = await api<UpdateState>('/updates/download', { method: 'POST' });
      qc.setQueryData<UpdateState>(keys.updates, next);
    } catch (err) {
      const version = pendingVersion(qc.getQueryData<UpdateState>(keys.updates) ?? null) ?? undefined;
      const next: UpdateState = {
        status: 'error',
        version,
        message: err instanceof Error ? err.message : 'Couldn’t start the download. Try again.',
      };
      qc.setQueryData<UpdateState>(keys.updates, () => next);
    }
  }, [bridge, qc]);

  const reload = useCallback(() => {
    if (typeof window !== 'undefined' && typeof window.location?.reload === 'function') {
      window.location.reload();
      return;
    }
    setRestart(null);
    void qc.invalidateQueries({ queryKey: keys.features });
    void qc.invalidateQueries({ queryKey: keys.updates });
  }, [qc]);

  const install = useCallback(
    async (version: string) => {
      if (bridge) {
        await bridge.installUpdate();
        return;
      }
      if (currentRestart?.status === 'restarting') return;
      const ok = await confirm(
        'Restart Meld to update?',
        `Meld ${version} will be installed on your computer. Meld will go offline for a moment while it restarts.`,
        'Restart',
      );
      if (!ok) return;

      setRestart({ status: 'restarting', version });
      try {
        await api<UpdateInstallResponse>('/updates/install', { method: 'POST' });
      } catch (err) {
        setRestart({
          status: 'error',
          version,
          message: err instanceof Error ? err.message : 'Couldn’t start the update. Try again.',
        });
        return;
      }

      const back = await waitForAppRestart(currentVersion);
      if (back) {
        reload();
      } else {
        setRestart({
          status: 'timeout',
          version,
          message: 'Meld hasn’t come back yet. Check your computer to make sure it reopened, then reload.',
        });
      }
    },
    [bridge, currentVersion, reload],
  );

  return { state, restart, isRemote, check, download, install, reload };
}

/** The version an update offers, when there's one to act on (found, downloading, ready, or a failed download). */
export function pendingVersion(state: UpdateState | null): string | null {
  if (!state) return null;
  if (state.status === 'available' || state.status === 'downloading' || state.status === 'ready') return state.version;
  if (state.status === 'error') return state.version ?? null;
  return null;
}

/** Compares dotted versions numerically: 0.10.0 is newer than 0.9.2. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split(/[.-]/).map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return Math.sign(d);
  }
  return 0;
}
