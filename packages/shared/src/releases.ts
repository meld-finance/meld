/** A published Meld release, with its notes tidied for reading in the app. */
export type Release = {
  /** Without the tag's leading v, e.g. 0.2.0. */
  version: string;
  /** The release title, e.g. "Meld 0.2.0". */
  name: string;
  publishedAt: string;
  /** Markdown. */
  notes: string;
  /** The release on GitHub. */
  url: string;
};

export type ReleaseList = {
  /** Newest first. */
  releases: Release[];
};

/** Where the desktop app is with updates, as the page sees it through the desktop bridge or the API. */
export type UpdateState =
  /** Not checked yet. */
  | { status: 'idle' }
  | { status: 'checking' }
  /** Checked: this is the newest version. */
  | { status: 'current' }
  | { status: 'available'; version: string }
  | { status: 'downloading'; version: string; percent: number }
  /** Downloaded: restarting installs it (so does quitting). */
  | { status: 'ready'; version: string }
  /** `version` is set when the failure was while downloading it. */
  | { status: 'error'; message: string; version?: string };

/** Returned by POST /updates/install once the desktop app has been scheduled to restart and install. */
export type UpdateInstallResponse = {
  ok: true;
  version: string;
};

/** Messages sent from the API child process to the Electron main process over parent-child IPC. */
export type DesktopUpdateIpcRequest =
  | { type: 'update-state'; id: number }
  | { type: 'update-check'; id: number }
  | { type: 'update-download'; id: number }
  | { type: 'update-install' };

/** Messages sent from the Electron main process to the API child process over parent-child IPC. */
export type DesktopUpdateIpcMessage =
  | { type: 'update-state'; state: UpdateState }
  | { type: 'update-reply'; id: number; state: UpdateState };

/** What the Mac app's window exposes to the page as `window.meldDesktop`. Absent in a browser. */
export type DesktopBridge = {
  version: string;
  /** Node `process.platform` from the Electron preload; absent on older desktop builds. */
  platform?: 'darwin' | 'win32' | 'linux';
  /** Signs this window in without a passphrase; empty on a page that isn't Meld's own. Older apps don't have it. */
  sessionToken?: string;
  getUpdateState: () => Promise<UpdateState>;
  /** Calls back with every change; returns the unsubscribe. */
  onUpdateState: (listener: (state: UpdateState) => void) => () => void;
  checkForUpdates: () => Promise<void>;
  downloadUpdate: () => Promise<void>;
  /** Quits, installs the downloaded update and opens Meld again. */
  installUpdate: () => Promise<void>;
};
