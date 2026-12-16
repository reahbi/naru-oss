// naru desktop (docs/specs/computer-screen.md §12): a computer's whole screen in a window of
// its own. The [원격] button's screen is not a web page to browse, so it does not live in the
// side browser: it gets a plain window that is moved, resized and closed by itself, with no
// address bar and no tools, and the conversation's AI has no handle on it.
//
// This file knows nothing of Electron: main.js hands it a way to make a window.

/** The only thing this window ever shows: a computer's viewer on the tailnet (TailRemote's port). */
export function remoteScreenUrl(value) {
  let url;
  try {
    url = new URL(String(value ?? ''));
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.port !== '7443' || url.username || url.password) return null;
  if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net$/i.test(url.hostname)) return null;
  return `${url.origin}/`;
}

/** What the viewer page may ask the app for; everything else is refused. */
export const REMOTE_SCREEN_PERMISSIONS = new Set(['fullscreen', 'pointerLock', 'keyboardLock', 'clipboard-read', 'clipboard-sanitized-write']);

/** A window that takes most of the screen it opens on, whatever that screen's size. */
export function remoteScreenSize(workArea) {
  const width = Number(workArea?.width) || 1440;
  const height = Number(workArea?.height) || 900;
  return { width: Math.max(640, Math.round(width * 0.85)), height: Math.max(400, Math.round(height * 0.85)) };
}

export const REMOTE_SCREEN_PARTITION = 'persist:naru-remote-screen';

/**
 * Makes the window (main.js passes Electron's BrowserWindow and session). It shows that
 * computer's viewer and nothing else: it cannot go to another site or open windows, runs no
 * naru code (no preload), and keeps a profile of its own.
 */
export function remoteScreenWindowMaker({ BrowserWindow, session }) {
  return ({ url, title, width, height }) => {
    const ses = session.fromPartition(REMOTE_SCREEN_PARTITION);
    const fromViewer = (address) => remoteScreenUrl(address) !== null;
    ses.setPermissionRequestHandler((_contents, permission, callback, details) => callback(REMOTE_SCREEN_PERMISSIONS.has(permission) && fromViewer(details?.requestingUrl || '')));
    ses.setPermissionCheckHandler((_contents, permission, requestingOrigin) => REMOTE_SCREEN_PERMISSIONS.has(permission) && fromViewer(requestingOrigin || ''));
    const window = new BrowserWindow({
      width,
      height,
      minWidth: 640,
      minHeight: 400,
      title,
      backgroundColor: '#000000',
      autoHideMenuBar: true,
      webPreferences: { session: ses, contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    window.setMenuBarVisibility(false);
    const origin = new URL(url).origin;
    const stay = (event, target) => {
      try { if (new URL(target).origin === origin) return; } catch { /* not a URL */ }
      event.preventDefault();
    };
    window.webContents.on('will-navigate', stay);
    window.webContents.on('will-redirect', stay);
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    // The viewer names itself after the computer; keep the name naru gave the window.
    window.on('page-title-updated', (event) => event.preventDefault());
    void window.loadURL(url).catch(() => undefined);
    return window;
  };
}

export class RemoteScreens {
  /**
   * @param {{ createWindow: (options: { url: string, title: string, width: number, height: number }) => any, workArea?: () => { width: number, height: number } }} deps
   * `createWindow` returns an Electron BrowserWindow (or something with the same few methods).
   */
  constructor({ createWindow, workArea = () => ({ width: 1440, height: 900 }) }) {
    this.createWindow = createWindow;
    this.workArea = workArea;
    this.windows = new Map();
  }

  /** Opens that computer's screen, or brings its window back: one window per computer. */
  open({ key, url, title } = {}) {
    const address = remoteScreenUrl(url);
    if (!address) throw new Error('not a computer screen address');
    const id = String(key || new URL(address).hostname).slice(0, 120);
    const existing = this.windows.get(id);
    if (existing && !existing.isDestroyed()) {
      if (existing.isMinimized()) existing.restore();
      existing.show();
      existing.focus();
      return 'focused';
    }
    const window = this.createWindow({ url: address, title: String(title || 'naru').slice(0, 120), ...remoteScreenSize(this.workArea()) });
    this.windows.set(id, window);
    window.on('closed', () => {
      if (this.windows.get(id) === window) this.windows.delete(id);
    });
    return 'opened';
  }

  closeAll() {
    for (const window of this.windows.values()) {
      if (!window.isDestroyed()) window.close();
    }
    this.windows.clear();
  }
}
