import { browserPaneBridge } from '@/modules/side-view/desktopBrowser';
import { setOpen } from '@/modules/side-view/sideViewStore';

/**
 * naru (docs/specs/computer-screen.md §10, §12, §14): opening and tracking a computer's
 * screen from the header's [원격] button. The desktop app opens an isolated window wrapped in
 * naru's top bar, border, shortcuts, and guide panel; a plain browser opens a popup window
 * and tracks whether it is still open.
 */

/** Tells the side view to show its browser (and not the phone or an agent's tab). */
export const SHOW_SIDE_BROWSER_EVENT = 'naru:side-view-show-browser';

export type OpenedIn = 'app-window' | 'side-browser' | 'window';

export type OpenRemoteScreen = {
  key: string;
  name: string;
  platform?: string;
  captureMode?: boolean;
  focused?: boolean;
};

type RemoteScreenOpenOptions = {
  key: string;
  url: string;
  title: string;
  name?: string;
  platform?: string;
};

type RemoteScreenBridge = {
  version?: number;
  open(options: RemoteScreenOpenOptions): Promise<string>;
  close?(key: string): Promise<boolean>;
  list?(): Promise<OpenRemoteScreen[]>;
  focusLast?(): Promise<boolean>;
  onState?(callback: (items: OpenRemoteScreen[]) => void): () => void;
};

/** The desktop app's own-window bridge; null in a browser or an older app. */
export function remoteScreenBridge(scope: unknown = typeof window === 'undefined' ? undefined : window): RemoteScreenBridge | null {
  const bridge = (scope as { naruDesktop?: { remoteScreen?: RemoteScreenBridge } } | undefined)?.naruDesktop?.remoteScreen;
  return bridge && typeof bridge.open === 'function' ? bridge : null;
}

/** Platform-appropriate display labels for the remote screen shortcuts. */
export function remoteShortcutKeys(userAgent: string = typeof navigator === 'undefined' ? '' : `${navigator.platform || ''} ${navigator.userAgent || ''}`) {
  const isMac = /Mac|Darwin/i.test(userAgent) && !/iPhone|iPad|iPod/i.test(userAgent);
  return isMac
    ? { returnNaru: '⌃⌥N', capture: '⌃⌥K', guide: '⌃⌥H', hangul: '⌃⌥Space' }
    : { returnNaru: 'Ctrl+Alt+N', capture: 'Ctrl+Alt+K', guide: 'Ctrl+Alt+H', hangul: 'Ctrl+Alt+Space' };
}

// Browser-mode popup tracker so plain-browser users also see which remote windows are open.
type PopupEntry = { win: Window; name: string; platform?: string };
const browserPopups = new Map<string, PopupEntry>();
const browserListeners = new Set<(items: OpenRemoteScreen[]) => void>();
let popupPollTimer: ReturnType<typeof setInterval> | null = null;

function pruneAndSnapshotPopups(): OpenRemoteScreen[] {
  let changed = false;
  for (const [key, entry] of browserPopups.entries()) {
    try {
      if (entry.win.closed) {
        browserPopups.delete(key);
        changed = true;
      }
    } catch {
      browserPopups.delete(key);
      changed = true;
    }
  }
  if (browserPopups.size === 0 && popupPollTimer) {
    clearInterval(popupPollTimer);
    popupPollTimer = null;
  }
  const items = Array.from(browserPopups.entries()).map(([key, entry]) => ({
    key,
    name: entry.name,
    platform: entry.platform,
    captureMode: false,
    focused: false,
  }));
  if (changed) {
    for (const listener of browserListeners) listener(items);
  }
  return items;
}

function notifyBrowserPopups() {
  const items = pruneAndSnapshotPopups();
  for (const listener of browserListeners) listener(items);
  if (browserPopups.size > 0 && !popupPollTimer && typeof setInterval === 'function') {
    popupPollTimer = setInterval(() => {
      pruneAndSnapshotPopups();
    }, 1500);
  }
}

type Deps = {
  appWindow?: RemoteScreenBridge | null;
  bridge?: ReturnType<typeof browserPaneBridge>;
  openWindow?: (url: string, name: string, features: string) => unknown;
};

export function openComputerScreen(
  url: string,
  target: { sessionId: string | null; computerId: string | null; title: string; name?: string; platform?: string },
  deps: Deps = {},
): OpenedIn {
  const key = target.computerId ?? 'local';
  const appWindow = deps.appWindow === undefined ? remoteScreenBridge() : deps.appWindow;
  if (appWindow) {
    const payload: RemoteScreenOpenOptions = { key, url, title: target.title };
    if (target.name) payload.name = target.name;
    if (target.platform) payload.platform = target.platform;
    void appWindow.open(payload).catch(() => undefined);
    return 'app-window';
  }
  const bridge = deps.bridge === undefined ? browserPaneBridge() : deps.bridge;
  const { sessionId } = target;
  if (bridge && sessionId) {
    void bridge.open(sessionId, url, { newTab: true }).then(() => bridge.focus(sessionId)).catch(() => undefined);
    setOpen(sessionId, true);
    window.dispatchEvent(new CustomEvent(SHOW_SIDE_BROWSER_EVENT, { detail: { sessionId } }));
    return 'side-browser';
  }
  // One window per computer: a second press brings the same window back.
  const open = deps.openWindow ?? ((address, name, features) => window.open(address, name, features));
  const popup = open(url, `naru-screen-${key}`, 'popup,width=1440,height=900');
  if (popup && typeof popup === 'object' && 'closed' in popup) {
    browserPopups.set(key, {
      win: popup as Window,
      name: target.name || target.title,
      platform: target.platform,
    });
    notifyBrowserPopups();
  }
  return 'window';
}

export function closeComputerScreen(key: string, deps: { appWindow?: RemoteScreenBridge | null } = {}): void {
  const appWindow = deps.appWindow === undefined ? remoteScreenBridge() : deps.appWindow;
  if (appWindow?.close) {
    void appWindow.close(key).catch(() => undefined);
    return;
  }
  const entry = browserPopups.get(key);
  if (entry) {
    try { entry.win.close(); } catch { /* cross-origin close may fail */ }
    browserPopups.delete(key);
    notifyBrowserPopups();
  }
}

export function focusComputerScreenPopup(key: string): boolean {
  const entry = browserPopups.get(key);
  if (!entry) return false;
  try {
    if (entry.win.closed) {
      browserPopups.delete(key);
      notifyBrowserPopups();
      return false;
    }
    entry.win.focus();
    return true;
  } catch {
    return false;
  }
}

/** Subscribes to currently open remote screen windows (desktop app IPC or browser popups). */
export function subscribeOpenRemoteScreens(
  callback: (items: OpenRemoteScreen[]) => void,
  deps: { appWindow?: RemoteScreenBridge | null } = {},
): () => void {
  const appWindow = deps.appWindow === undefined ? remoteScreenBridge() : deps.appWindow;
  if (appWindow) {
    let active = true;
    const unsub = appWindow.onState?.((items) => {
      if (active && Array.isArray(items)) callback(items);
    });
    void appWindow.list?.().then((items) => {
      if (active && Array.isArray(items)) callback(items);
    }).catch(() => undefined);
    return () => {
      active = false;
      unsub?.();
    };
  }
  browserListeners.add(callback);
  callback(pruneAndSnapshotPopups());
  return () => {
    browserListeners.delete(callback);
  };
}
