// naru desktop (M17, docs/specs/side-view.md §15): the real browser pane beside a
// conversation. The naru page (any computer's, shown in this app) keeps a placeholder
// box in its side view and tells us where it is; we lay real WebContentsViews (tabs)
// over that box. Each target computer gets its own profile (partition), and that
// profile's loopback goes to the conversation's computer through browser-tunnel.js,
// so `http://localhost:3107` in the pane is that computer's localhost.
import crypto from 'node:crypto';

import { Menu, WebContentsView, clipboard, session, shell } from 'electron';

import { PaneCdpLink } from './browser-pane-cdp.js';
import { captureMaskedPage, memoOnTabs, restoreTabPins, runMemoMode, stopMemoMode } from './browser-pane-memo.js';
import { loopbackRedirectPort, startBrowserTunnel, startPortForward } from './browser-tunnel.js';
import { memoUiStrings, tr } from './strings.js';

const MOD = process.platform === 'darwin' ? 'meta' : 'control';
/** A pane not shown for this long drops its tabs' pages (the addresses stay and reload when shown again). */
const SUSPEND_AFTER_MS = 30 * 60 * 1000;
const VIEWPORT_WIDTH = { desktop: null, tablet: 820, phone: 390 };
const PANE_PERMISSIONS = new Set(['clipboard-sanitized-write', 'fullscreen', 'pointerLock']);
const TUNNEL_PATH = /^(\/c\/[^/?#]+)?\/side-view-tunnel$/;
/** Conversations whose pane stays lent to Claude (most recently opened first); older empty ones let go. */
const MAX_LINKS = 8;
/** How long a sign-in's return port stays carried, and how long after the browser came back. */
const FORWARD_MAX_MS = 10 * 60 * 1000;
const FORWARD_AFTER_RETURN_MS = 30 * 1000;
const PERSON_INPUT = new Set(['mouseDown', 'keyDown', 'rawKeyDown', 'mouseWheel', 'touchStart']);

/** Text typed into an address box → a URL (localhost and bare IPs as http, words as a search). */
export function toAddress(input) {
  const text = String(input || '').trim();
  if (!text) return 'about:blank';
  if (/^(https?|about|data|file):/i.test(text)) return text;
  if (/^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(text) || /^[\w-]+\.localhost(:\d+)?(\/|$)/i.test(text)) return `http://${text}`;
  if (/^\d+\.\d+\.\d+\.\d+(:\d+)?(\/|$)/.test(text)) return `http://${text}`;
  if (/^[^\s/]+\.[a-z]{2,}(:\d+)?(\/.*)?$/i.test(text)) return `https://${text}`;
  return `https://www.google.com/search?q=${encodeURIComponent(text)}`;
}

const safeId = (value) => String(value).replace(/[^\w.-]/g, '_').slice(0, 64) || 'x';

export class BrowserPanes {
  /**
   * @param {object} deps
   * @param {() => import('electron').BrowserWindow | null} deps.window
   * @param {(hostId: string) => import('electron').WebContentsView | undefined} deps.hostView
   * @param {(hostId: string) => any} deps.host
   * @param {(host: any) => Promise<string | null>} deps.getToken
   * @param {() => string | null} deps.localComputerId
   * @param {(hostId: string) => string | null} deps.hostComputerId  the computer a host's own server is
   * @param {() => { activeHostId: string, covered: boolean }} deps.shownHost
   */
  constructor(deps) {
    this.deps = deps;
    /** key `${hostId}\n${sessionId}` → pane */
    this.panes = new Map();
    /** hostId → key of the pane that host's page shows now */
    this.shown = new Map();
    /** target computer → Promise<tunnel> */
    this.tunnels = new Map();
    this.partitions = new Set();
    this.sweep = setInterval(() => this.suspendIdle(), 60_000);
  }

  // ── panes ──────────────────────────────────────────────────────────────
  paneKey(hostId, sessionId) {
    return `${hostId}\n${sessionId}`;
  }

  /**
   * The page opened a conversation (side view shown or not): make its pane and lend it to
   * Claude, so a browser tool call there lands in a tab the person can see.
   */
  async ensure(hostId, hostContents, { sessionId, tunnelPath }) {
    const pane = await this.paneFor(hostId, hostContents, { sessionId, tunnelPath });
    pane.lastShownAt = Math.max(pane.lastShownAt, Date.now() - 1);
    // Several computers' apps may hold this conversation: Claude uses the one it was opened in last.
    pane.openedAt = Date.now();
    pane.link?.sendState();
    this.trimLinks();
    return this.stateOf(pane);
  }

  /**
   * Where a host page's tunnel path leads: the target computer, whether that is this
   * computer, and the browser profile that reaches it (loopback through the tunnel).
   */
  route(hostId, tunnelPath) {
    const path = String(tunnelPath || '/side-view-tunnel');
    if (!TUNNEL_PATH.test(path)) throw new Error('tunnelPath');
    const viaHub = path.match(/^\/c\/([^/]+)/);
    const target = viaHub ? decodeURIComponent(viaHub[1]) : this.deps.hostComputerId(hostId);
    // NARU_DESKTOP_PANE_TUNNEL=1 (scripts/e2e only): go through the tunnel even to this computer.
    const local = process.env.NARU_DESKTOP_PANE_TUNNEL !== '1' && Boolean(target) && target === this.deps.localComputerId();
    const partition = local ? 'persist:naru-browser-local' : `persist:naru-browser-${safeId(target || hostId)}`;
    return { hostId, target, local, tunnelPath: path, partition };
  }

  async paneFor(hostId, hostContents, { sessionId, tunnelPath }) {
    if (!sessionId) throw new Error('sessionId');
    const { target, local, tunnelPath: path, partition } = this.route(hostId, tunnelPath);
    const key = this.paneKey(hostId, sessionId);
    let pane = this.panes.get(key);
    if (!pane) {
      pane = { key, hostId, sessionId, target, local, tunnelPath: path, tabs: [], activeId: null, rect: null, viewport: 'desktop', lastShownAt: Date.now(), openedAt: Date.now(), hostContents, memo: { on: false, mode: null, count: 0, end: null } };
      this.panes.set(key, pane);
    }
    pane.hostContents = hostContents;
    pane.partition = partition;
    await this.preparePartition(pane);
    if (!pane.link) pane.link = this.linkFor(pane);
    return pane;
  }

  /** The page shows this session's side view: remember where its localhost lives. */
  async attach(hostId, hostContents, options) {
    const pane = await this.paneFor(hostId, hostContents, options);
    const key = pane.key;
    const previous = this.shown.get(hostId);
    this.shown.set(hostId, key);
    if (previous && previous !== key) this.panes.get(previous) && (this.panes.get(previous).rect = null);
    // A pane that slept: bring its tabs back at their last addresses.
    for (const tab of pane.tabs) if (!tab.view) this.wake(pane, tab);
    pane.link?.tabsChanged();
    pane.lastShownAt = Date.now();
    this.layout();
    return this.stateOf(pane);
  }

  detach(hostId, sessionId) {
    const key = this.paneKey(hostId, sessionId);
    if (this.shown.get(hostId) === key) this.shown.delete(hostId);
    const pane = this.panes.get(key);
    if (pane) pane.rect = null;
    this.layout();
  }

  setRect(hostId, sessionId, rect) {
    const pane = this.panes.get(this.paneKey(hostId, sessionId));
    if (!pane) return;
    pane.rect = rect && rect.width > 0 && rect.height > 0 ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null;
    if (pane.rect) pane.lastShownAt = Date.now();
    this.layout();
  }

  pane(hostId, sessionId) {
    const pane = this.panes.get(this.paneKey(hostId, sessionId));
    if (!pane) throw new Error('pane not attached');
    return pane;
  }

  linkFor(pane) {
    return new PaneCdpLink({
      pane,
      panes: this,
      computerName: () => this.deps.computerName?.() || '',
      target: async () => {
        const host = this.deps.host(pane.hostId);
        if (!host?.url) return null;
        const token = await this.deps.getToken(host);
        const prefix = pane.tunnelPath.replace(/\/side-view-tunnel$/, '');
        return { url: `${host.url.replace(/^http/, 'ws')}${prefix}/side-view-pane`, token };
      },
    });
  }

  /** Keeps at most MAX_LINKS conversations lent; the oldest ones without tabs let go first. */
  trimLinks() {
    const linked = [...this.panes.values()].filter((pane) => pane.link).sort((a, b) => b.lastShownAt - a.lastShownAt);
    for (const pane of linked.slice(MAX_LINKS)) {
      if (pane.tabs.length || pane.rect) continue;
      pane.link.stop();
      pane.link = null;
      this.panes.delete(pane.key);
    }
  }

  /**
   * naru (2026-12-05): a link the page wants opened as if on the page's own computer —
   * a sign-in link a CLI printed in a terminal there (agy, codex, claude). It always opens
   * in this computer's system browser (Google refuses sign-in in an app window). When the
   * page's computer is another one and the link returns to a localhost port (agy, codex),
   * that port here is carried to the same port there for a while, so the browser's last
   * step reaches the CLI waiting on that computer. Claude's sign-in returns a code to paste.
   */
  async openLink(hostId, { url, tunnelPath } = {}) {
    const address = String(url || '');
    if (!/^https?:\/\//i.test(address)) throw new Error('url');
    const route = this.route(hostId, tunnelPath);
    const port = route.local ? null : loopbackRedirectPort(address);
    const forwardedPort = port ? await this.forwardPort(route, port) : null;
    await shell.openExternal(address);
    return { forwardedPort };
  }

  /** Carries this computer's localhost:<port> to the route's computer; null when the port is taken here. */
  async forwardPort(route, port) {
    this.forwards ??= new Map();
    this.forwards.get(port)?.stop();
    const forward = await startPortForward({ port, target: this.tunnelTarget(route), log: (line) => console.log(line) }).catch((error) => {
      console.log(`[browser-tunnel] sign-in return port ${port} not carried: ${error.code || error.message}`);
      return null;
    });
    if (!forward) return null;
    let after = null;
    const stop = () => {
      clearTimeout(limit);
      clearTimeout(after);
      forward.close();
      if (this.forwards.get(port)?.forward === forward) this.forwards.delete(port);
    };
    // Open while the person signs in; shortly after the browser came back, close.
    const limit = setTimeout(stop, FORWARD_MAX_MS);
    forward.onConnection = (client) => client.on('close', () => { clearTimeout(after); after = setTimeout(stop, FORWARD_AFTER_RETURN_MS); });
    this.forwards.set(port, { forward, stop });
    console.log(`[browser-tunnel] sign-in return port ${port} carried to ${route.target || route.hostId}`);
    return port;
  }

  // ── profiles and the tunnel ────────────────────────────────────────────
  async preparePartition(pane) {
    if (this.partitions.has(pane.partition)) return;
    const ses = session.fromPartition(pane.partition);
    // Sites that refuse "embedded browsers" look for these tokens (Google sign-in does).
    ses.setUserAgent(ses.getUserAgent().replace(/\s(naru|Electron)\/\S+/g, ''));
    ses.setPermissionRequestHandler((_contents, permission, callback) => callback(PANE_PERMISSIONS.has(permission)));
    ses.setPermissionCheckHandler((_contents, permission) => PANE_PERMISSIONS.has(permission));
    if (!pane.local) {
      const tunnel = await this.tunnelFor(pane);
      await ses.setProxy({ proxyRules: `socks5://127.0.0.1:${tunnel.port}`, proxyBypassRules: '<-loopback>' });
    }
    this.partitions.add(pane.partition);
  }

  /** Where a tunnel connection for this host page goes: the WebSocket URL and token, read per connection. */
  tunnelTarget({ hostId, tunnelPath }) {
    return async () => {
      const host = this.deps.host(hostId);
      if (!host?.url) return null;
      const token = await this.deps.getToken(host);
      return { url: `${host.url.replace(/^http/, 'ws')}${tunnelPath}`, token };
    };
  }

  tunnelFor(pane) {
    const key = pane.partition;
    if (!this.tunnels.has(key)) {
      this.tunnels.set(key, startBrowserTunnel({ target: this.tunnelTarget(pane), log: (line) => console.log(line) }));
    }
    return this.tunnels.get(key);
  }

  // ── tabs ───────────────────────────────────────────────────────────────
  activeTab(pane) {
    return pane.tabs.find((tab) => tab.id === pane.activeId) || null;
  }

  open(hostId, sessionId, url, { newTab = true } = {}) {
    const pane = this.pane(hostId, sessionId);
    const address = toAddress(url);
    let tab = newTab ? null : this.activeTab(pane);
    if (!tab) {
      tab = { id: crypto.randomUUID().slice(0, 8), url: address, title: '', favicon: null, loading: true, error: null, zoom: 0 };
      pane.tabs.push(tab);
      this.wake(pane, tab);
    }
    pane.activeId = tab.id;
    if (address !== 'about:blank' || newTab) void tab.view.webContents.loadURL(address).catch(() => undefined);
    this.layout();
    this.push(pane);
    pane.link?.tabsChanged();
    return tab.id;
  }

  wake(pane, tab) {
    const view = new WebContentsView({
      webPreferences: { partition: pane.partition, contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
    });
    view.setBackgroundColor('#ffffff');
    view.setVisible(false);
    tab.view = view;
    const contents = view.webContents;
    const update = () => {
      if (contents.isDestroyed()) return;
      tab.url = contents.getURL() || tab.url;
      tab.title = contents.getTitle();
      tab.loading = contents.isLoading();
      this.push(pane);
    };
    contents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
      if (isMainFrame && !isInPlace && tab.error) { tab.error = null; this.layout(); }
      if (isMainFrame && !isInPlace && pane.activeId === tab.id) this.endMemo(pane);
    });
    for (const name of ['did-navigate', 'did-navigate-in-page', 'page-title-updated', 'did-start-loading', 'did-stop-loading']) contents.on(name, update);
    contents.on('page-favicon-updated', (_event, icons) => { tab.favicon = icons?.[0] || null; this.push(pane); });
    contents.on('did-fail-load', (_event, code, description, failedUrl, isMainFrame) => {
      if (!isMainFrame || code === -3) return; // -3: replaced by a newer load
      tab.error = { code, description, url: failedUrl };
      tab.url = failedUrl || tab.url;
      tab.loading = false;
      this.layout();
      this.push(pane);
    });
    contents.on('render-process-gone', () => {
      tab.error = { code: -1, description: 'crashed', url: tab.url };
      this.layout();
      this.push(pane);
    });
    contents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url)) setImmediate(() => this.open(pane.hostId, pane.sessionId, url, { newTab: true }));
      else if (/^mailto:/i.test(url)) void shell.openExternal(url);
      return { action: 'deny' };
    });
    contents.on('before-input-event', (event, input) => {
      if (this.shortcut(pane, tab, input)) event.preventDefault();
    });
    contents.on('context-menu', (_event, params) => this.contextMenu(pane, tab, params));
    // The person's own clicks and keys: Claude's next action in this pane waits for them (§15.4).
    contents.on('input-event', (_event, input) => {
      if (PERSON_INPUT.has(input.type)) pane.link?.personInput();
    });
    contents.on('zoom-changed', (_event, direction) => this.zoom(pane.hostId, pane.sessionId, direction === 'in' ? 1 : -1));
    this.deps.window()?.contentView.addChildView(view);
    if (tab.zoom) contents.setZoomLevel(tab.zoom);
    if (tab.url && tab.url !== 'about:blank' && tab.view && !tab.loading) void contents.loadURL(tab.url).catch(() => undefined);
  }

  /** Drops a tab's page; its address stays so it can come back. */
  sleep(tab) {
    if (!tab.view) return;
    this.deps.window()?.contentView.removeChildView(tab.view);
    if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close();
    tab.view = null;
    tab.loading = false;
  }

  select(hostId, sessionId, tabId) {
    const pane = this.pane(hostId, sessionId);
    if (!pane.tabs.some((tab) => tab.id === tabId)) return;
    if (pane.activeId !== tabId) this.endMemo(pane);
    pane.activeId = tabId;
    const tab = this.activeTab(pane);
    if (tab && !tab.view) this.wake(pane, tab);
    this.layout();
    this.push(pane);
    pane.link?.tabsChanged();
  }

  close(hostId, sessionId, tabId) {
    const pane = this.pane(hostId, sessionId);
    const index = pane.tabs.findIndex((tab) => tab.id === tabId);
    if (index < 0) return;
    if (pane.activeId === tabId) this.endMemo(pane);
    const [tab] = pane.tabs.splice(index, 1);
    this.sleep(tab);
    if (pane.activeId === tabId) pane.activeId = (pane.tabs[index] || pane.tabs[index - 1] || null)?.id ?? null;
    this.layout();
    this.push(pane);
    pane.link?.tabsChanged();
  }

  nav(hostId, sessionId, tabId, action, url) {
    const pane = this.pane(hostId, sessionId);
    const tab = pane.tabs.find((row) => row.id === (tabId || pane.activeId));
    if (!tab?.view) return;
    const contents = tab.view.webContents;
    const history = contents.navigationHistory;
    if (action === 'back' && history.canGoBack()) history.goBack();
    else if (action === 'forward' && history.canGoForward()) history.goForward();
    else if (action === 'reload') { tab.error = null; contents.reload(); }
    else if (action === 'hard-reload') { tab.error = null; contents.reloadIgnoringCache(); }
    else if (action === 'stop') contents.stop();
    else if (action === 'url') { tab.error = null; void contents.loadURL(toAddress(url)).catch(() => undefined); }
    this.layout();
  }

  /** [메모 / 가져오기]: point at the page (annotate or grab); each saved one goes to the page (§15.4, T3). */
  annotate(hostId, sessionId, onOrMode) {
    const pane = this.pane(hostId, sessionId);
    const tab = this.activeTab(pane);
    const wantMode = onOrMode === 'grab' ? 'grab' : onOrMode === 'annotate' || onOrMode === true ? 'annotate' : null;
    if (!wantMode || !tab?.view || tab.error) {
      this.endMemo(pane);
      return false;
    }
    const contents = tab.view.webContents;
    if (pane.memo.on && pane.memo.contents === contents) {
      pane.memo.mode = wantMode;
      void memoOnTabs([tab], `window.__naruMemo.setMode(${JSON.stringify(wantMode)})`);
      this.push(pane);
      contents.focus();
      return true;
    }
    let end;
    const stopped = new Promise((resolve) => { end = () => resolve(null); });
    pane.memo.on = true;
    pane.memo.mode = wantMode;
    pane.memo.end = end;
    pane.memo.contents = contents;
    this.push(pane);
    contents.focus();
    void runMemoMode({
      contents,
      firstNumber: pane.memo.count + 1,
      mode: wantMode,
      stopped,
      strings: memoUiStrings(this.deps.language?.() ?? 'en'),
      isOn: () => pane.memo.on && pane.memo.end === end,
      onModeChange: (nextMode) => {
        if (nextMode === 'draw') {
          this.command(pane, 'draw-mode');
        } else if (nextMode === 'annotate' || nextMode === 'grab') {
          pane.memo.mode = nextMode;
          this.push(pane);
        }
      },
      onMemo: (memo) => {
        pane.memo.count = Math.max(pane.memo.count, memo.number);
        this.command(pane, 'memo', { memo });
      },
    }).catch((error) => console.warn('[naru] memo mode', error?.message || error)).finally(() => {
      if (pane.memo.end !== end) return;
      pane.memo.on = false;
      pane.memo.mode = null;
      pane.memo.end = null;
      this.push(pane);
    });
    return true;
  }

  /** Restores persistent page comment pins on the active tab (T3c). */
  async restorePins(hostId, sessionId, pins) {
    const tab = this.activeTab(this.pane(hostId, sessionId));
    if (!tab?.view) return 0;
    return restoreTabPins(tab.view.webContents, pins);
  }

  /** The batch went with a message: pins off every tab, numbering from 1 again (§15.4). */
  async clearMemos(hostId, sessionId) {
    const pane = this.pane(hostId, sessionId);
    pane.memo.count = 0;
    // A memo mode still running hands out numbers from its own counter: restart it at 1.
    const running = pane.memo.on;
    if (running) this.endMemo(pane);
    await memoOnTabs(pane.tabs, 'window.__naruMemo.clearPins()');
    if (running) this.annotate(hostId, sessionId, true);
    this.push(pane);
  }

  /** One memo dropped from the batch: its pin goes. */
  async removeMemo(hostId, sessionId, number) {
    const pane = this.pane(hostId, sessionId);
    await memoOnTabs(pane.tabs, `window.__naruMemo.removePin(${Number(number) || 0})`);
  }

  endMemo(pane) {
    if (!pane.memo?.on) return;
    const { end, contents } = pane.memo;
    pane.memo.on = false;
    pane.memo.mode = null;
    pane.memo.end = null;
    end?.();
    void stopMemoMode(contents);
    this.push(pane);
  }

  zoom(hostId, sessionId, step) {
    const pane = this.pane(hostId, sessionId);
    const tab = this.activeTab(pane);
    if (!tab?.view) return;
    tab.zoom = step === 0 ? 0 : Math.max(-5, Math.min(5, tab.zoom + step * 0.5));
    tab.view.webContents.setZoomLevel(tab.zoom);
    this.push(pane);
  }

  devtools(hostId, sessionId) {
    const tab = this.activeTab(this.pane(hostId, sessionId));
    if (tab?.view) tab.view.webContents.openDevTools({ mode: 'detach' });
  }

  setViewport(hostId, sessionId, mode) {
    const pane = this.pane(hostId, sessionId);
    pane.viewport = Object.hasOwn(VIEWPORT_WIDTH, mode) ? mode : 'desktop';
    this.layout();
    this.push(pane);
  }

  focus(hostId, sessionId) {
    const tab = this.activeTab(this.pane(hostId, sessionId));
    tab?.view?.webContents.focus();
  }

  /** A still of the shown tab, with password inputs masked (for menus and Draw mode). */
  async capture(hostId, sessionId) {
    const tab = this.activeTab(this.pane(hostId, sessionId));
    if (!tab?.view || tab.view.webContents.isDestroyed()) return null;
    const masked = await captureMaskedPage(tab.view.webContents);
    if (masked) return masked;
    try {
      const image = await tab.view.webContents.capturePage();
      return image.isEmpty() ? null : image.toDataURL();
    } catch {
      return null;
    }
  }

  // ── layout ─────────────────────────────────────────────────────────────
  layout() {
    const { activeHostId, covered } = this.deps.shownHost();
    for (const pane of this.panes.values()) {
      const visible = !covered && pane.hostId === activeHostId && this.shown.get(pane.hostId) === pane.key && pane.rect;
      const hostView = this.deps.hostView(pane.hostId);
      for (const tab of pane.tabs) {
        if (!tab.view) continue;
        const show = Boolean(visible && hostView && tab.id === pane.activeId && !tab.error);
        if (show) tab.view.setBounds(this.boundsFor(pane, hostView));
        tab.view.setVisible(show);
      }
    }
  }

  boundsFor(pane, hostView) {
    const host = hostView.getBounds();
    const zoom = hostView.webContents.getZoomFactor() || 1;
    const rect = pane.rect;
    let x = host.x + Math.round(rect.x * zoom);
    const y = host.y + Math.round(rect.y * zoom);
    let width = Math.round(rect.width * zoom);
    const height = Math.round(rect.height * zoom);
    const wanted = VIEWPORT_WIDTH[pane.viewport];
    if (wanted && wanted * zoom < width) {
      const narrow = Math.round(wanted * zoom);
      x += Math.round((width - narrow) / 2);
      width = narrow;
    }
    return { x, y, width: Math.max(1, width), height: Math.max(1, height) };
  }

  /** Puts the panes on top again (a host view added later would cover them). */
  raise() {
    const win = this.deps.window();
    if (!win) return;
    for (const pane of this.panes.values()) for (const tab of pane.tabs) if (tab.view) win.contentView.addChildView(tab.view);
  }

  suspendIdle() {
    const now = Date.now();
    for (const pane of this.panes.values()) {
      if (pane.rect || now - pane.lastShownAt < SUSPEND_AFTER_MS || pane.link?.agentActive) continue;
      for (const tab of pane.tabs) this.sleep(tab);
      pane.link?.tabsChanged();
    }
  }

  /** The host page went away (reload or another origin): its panes stay, hidden, until it attaches again. */
  forgetHost(hostId) {
    this.shown.delete(hostId);
    for (const pane of this.panes.values()) if (pane.hostId === hostId) pane.rect = null;
    this.layout();
  }

  // ── what the page sees ─────────────────────────────────────────────────
  stateOf(pane) {
    return {
      sessionId: pane.sessionId,
      local: Boolean(pane.local),
      target: pane.target,
      viewport: pane.viewport,
      activeId: pane.activeId,
      /** Claude acted in this pane in the last few seconds. */
      agent: Boolean(pane.link?.agentActive),
      memo: Boolean(pane.memo?.on),
      memoMode: pane.memo?.on ? (pane.memo.mode || 'annotate') : null,
      memoCount: pane.memo?.count ?? 0,
      tabs: pane.tabs.map((tab) => {
        const contents = tab.view && !tab.view.webContents.isDestroyed() ? tab.view.webContents : null;
        return {
          id: tab.id,
          url: tab.url,
          title: tab.title,
          favicon: tab.favicon,
          loading: Boolean(tab.loading),
          error: tab.error,
          zoom: tab.zoom,
          asleep: !contents,
          canGoBack: Boolean(contents?.navigationHistory.canGoBack()),
          canGoForward: Boolean(contents?.navigationHistory.canGoForward()),
        };
      }),
    };
  }

  push(pane) {
    const contents = pane.hostContents;
    if (contents && !contents.isDestroyed()) contents.send('naru-browser:state', this.stateOf(pane));
  }

  command(pane, name, detail = {}) {
    const contents = pane.hostContents;
    if (contents && !contents.isDestroyed()) contents.send('naru-browser:command', { sessionId: pane.sessionId, name, ...detail });
  }

  // ── keys and the right-click menu ──────────────────────────────────────
  shortcut(pane, tab, input) {
    if (input.type !== 'keyDown') return false;
    const mod = input[MOD];
    const key = String(input.key || '').toLowerCase();
    const { hostId, sessionId } = pane;
    if (mod && !input.shift && key === 'l') { this.command(pane, 'focus-address'); return true; }
    if (mod && !input.shift && key === 't') { this.open(hostId, sessionId, 'about:blank'); this.command(pane, 'focus-address'); return true; }
    if (mod && !input.shift && key === 'w') { this.close(hostId, sessionId, tab.id); return true; }
    if ((mod && key === 'r') || key === 'f5') { this.nav(hostId, sessionId, tab.id, input.shift ? 'hard-reload' : 'reload'); return true; }
    if ((mod && key === '[') || (input.alt && key === 'arrowleft')) { this.nav(hostId, sessionId, tab.id, 'back'); return true; }
    if ((mod && key === ']') || (input.alt && key === 'arrowright')) { this.nav(hostId, sessionId, tab.id, 'forward'); return true; }
    if (mod && key === '\\') { this.command(pane, 'toggle-side'); return true; }
    if (mod && input.shift && key === 'b') { this.command(pane, 'toggle-wide'); return true; }
    if (key === 'f12' || (mod && input.alt && key === 'i')) { this.devtools(hostId, sessionId); return true; }
    if (mod && (key === '=' || key === '+')) { this.zoom(hostId, sessionId, 1); return true; }
    if (mod && key === '-') { this.zoom(hostId, sessionId, -1); return true; }
    if (mod && key === '0') { this.zoom(hostId, sessionId, 0); return true; }
    if (key === 'escape') this.command(pane, 'escape');
    return false;
  }

  contextMenu(pane, tab, params) {
    const contents = tab.view?.webContents;
    if (!contents) return;
    const lang = this.deps.language?.() ?? 'en';
    const { hostId, sessionId } = pane;
    const history = contents.navigationHistory;
    const items = [];
    if (params.linkURL) {
      items.push(
        { label: tr(lang, 'pane.openLinkNewTab'), click: () => this.open(hostId, sessionId, params.linkURL) },
        { label: tr(lang, 'pane.copyLinkAddress'), click: () => clipboard.writeText(params.linkURL) },
        { type: 'separator' },
      );
    }
    if (params.mediaType === 'image' && params.srcURL) {
      items.push(
        { label: tr(lang, 'pane.copyImage'), click: () => contents.copyImageAt(params.x, params.y) },
        { label: tr(lang, 'pane.copyImageAddress'), click: () => clipboard.writeText(params.srcURL) },
        { type: 'separator' },
      );
    }
    if (params.isEditable) {
      items.push(
        { label: tr(lang, 'pane.cut'), role: 'cut', enabled: params.editFlags.canCut },
        { label: tr(lang, 'pane.copy'), role: 'copy', enabled: params.editFlags.canCopy },
        { label: tr(lang, 'pane.paste'), role: 'paste', enabled: params.editFlags.canPaste },
        { label: tr(lang, 'pane.selectAll'), role: 'selectAll' },
        { type: 'separator' },
      );
    } else if (params.selectionText) {
      items.push({ label: tr(lang, 'pane.copy'), role: 'copy' }, { type: 'separator' });
    }
    items.push(
      { label: tr(lang, 'pane.back'), enabled: history.canGoBack(), click: () => history.goBack() },
      { label: tr(lang, 'pane.forward'), enabled: history.canGoForward(), click: () => history.goForward() },
      { label: tr(lang, 'pane.reload'), click: () => this.nav(hostId, sessionId, tab.id, 'reload') },
      { type: 'separator' },
      { label: tr(lang, 'pane.copyAddress'), click: () => clipboard.writeText(contents.getURL()) },
      { label: tr(lang, 'pane.inspect'), click: () => { contents.inspectElement(params.x, params.y); } },
    );
    Menu.buildFromTemplate(items).popup({ window: this.deps.window() || undefined });
  }

  destroy() {
    clearInterval(this.sweep);
    for (const pane of this.panes.values()) {
      pane.link?.stop();
      for (const tab of pane.tabs) this.sleep(tab);
    }
    for (const tunnel of this.tunnels.values()) void tunnel.then((t) => t.close()).catch(() => undefined);
  }
}
