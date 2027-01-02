// naru desktop app (M3, docs/specs/multi-machine.md §6). Modified for naru from
// CloudCLI's Electron shell: a thin client that attaches to the naru server on
// every computer in hosts.json and never runs a server itself.
//
// Window = one WebContentsView per computer, created when first shown, loading that
// computer's own origin, over the whole window. Computers are switched from each
// page's own computer button (the sidebar's, naruDesktop.computers) and Ctrl/Cmd+1..9.
// Under the views lies the frame (frame.html, file://, IPC only): it shows only when
// no view does — the open computer did not answer, or a computer is being renamed.
// (Until 2026-12-06 the frame was a 64px rail of computer buttons, kept for pages
// from before the computer button; every computer now updates its app with its server.)
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { app, BrowserWindow, Menu, Notification, desktopCapturer, dialog, WebContentsView, globalShortcut, ipcMain, nativeImage, net, screen, session, shell, systemPreferences } from 'electron';

import { TokenStore, exchangeTailscaleIdentity, isTokenValid } from './auth.js';
import { HostsStore, LOCAL_ID, normalizeHostUrl, parseSeal, planHubMirror, computerLabelFor } from './hosts.js';
import { LOCAL_HTTP_URL, fetchJson, isServerUp, resolveLocalUrl } from './localServer.js';
import { DeckLink } from './deck.js';
import { BrowserPanes } from './browser-pane.js';
import { RemoteScreens, createBoundsStore, createRemotePrefsStore, matchRemoteShortcut, remoteScreenWindowMaker } from './remote-screen.js';
import { installPrefsIdentity } from './prefsIdentity.js';
import { DesktopNotifications } from './notifications.js';
import { ComputerStatusPoller } from './status.js';
import { AppIconSync } from './appIcon.js';
import { captureForegroundWindow } from './snapshot.js';
import { loadSavedLanguage, normalizeLanguage, saveLanguage, tr } from './strings.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TOKEN_RECHECK_MS = 10 * 60 * 1000;
// Local mode: how often to see whether this computer's own ts.net origin answers again (§11-1).
const TS_RECHECK_MS = Number(process.env.NARU_DESKTOP_RECHECK_MS) || 30_000;
// Brings naru forward with the command palette in quick-ask mode, from any app
// (like ChatGPT's Alt+Space). NARU_QUICK_ASK_KEY overrides it, '' turns it off.
const QUICK_ASK_ACCELERATOR = process.env.NARU_QUICK_ASK_KEY ?? 'Alt+Space';
// Same, and starts voice dictation right away. NARU_QUICK_VOICE_KEY overrides it, '' turns it off.
const QUICK_VOICE_ACCELERATOR = process.env.NARU_QUICK_VOICE_KEY ?? 'Alt+Shift+Space';
// naru (T1 SnapShots): captures the external foreground window and attaches it to the active chat.
const QUICK_SNAPSHOT_ACCELERATOR = process.env.NARU_QUICK_SNAPSHOT_KEY ?? 'Alt+Shift+V';
// The page's theme tokens: pushed on theme/dark-mode change via `naru:look`, and probed on
// load/switch/focus as a fallback for older remote servers without `naruDesktop.setLook`.
const LOOK_PROBE = `(() => {
  const root = document.documentElement;
  const css = getComputedStyle(root);
  const v = (name) => css.getPropertyValue(name).trim();
  return { themeId: root.dataset.naruUi || '', dark: root.classList.contains('dark'),
    colors: { background: v('--background'), border: v('--border'), foreground: v('--foreground'),
      muted: v('--muted-foreground'), card: v('--card'), primary: v('--primary'), onPrimary: v('--primary-foreground') } };
})()`;
const TRIPLET = /^\d{1,3}(\.\d+)? \d{1,3}(\.\d+)?% \d{1,3}(\.\d+)?%$/;
const ALLOWED_PERMISSIONS = new Set(['notifications', 'media', 'clipboard-read', 'clipboard-sanitized-write', 'fullscreen']);

app.setName('naru');
// Kept apart from "Application Support/naru", where the server's LaunchAgent script lives.
app.setPath('userData', process.env.NARU_DESKTOP_USER_DATA || path.join(app.getPath('appData'), 'naru-desktop'));
const userData = app.getPath('userData');
const hostsStore = new HostsStore(path.join(userData, 'hosts.json'));
const tokens = new TokenStore(path.join(userData, 'tokens.bin.json'));

let mainWindow = null;
let activeHostId = LOCAL_ID;
/** The frame's rename panel is open: the views step aside. */
let panelOpen = false;
let statusSnapshot = {};
let tsRecheck = null;
let poller = null;
let notifications = null;
let deck = null;
let panes = null;
let remoteScreens = null;
let remoteBoundsStore = null;
let remotePrefsStore = null;
let remoteCaptureSuspended = false;
/** The open page's colours, kept in look.json so the next start opens in them (no white or wrong-theme flash). */
let look = { dark: false, colors: null };
// theming §5.4 (P4): the desktop icon follows this computer's theme; the page's theme id changing asks again.
let appIcon = null;
let lastThemeId = null;
let sealsSyncTimer = null;
const SEALS_SYNC_MS = 30_000;
const views = new Map(); // hostId -> WebContentsView
const tokenCheckedAt = new Map();

// ── state ────────────────────────────────────────────────────────────────
function hosts() {
  return hostsStore.list();
}

function getState() {
  return {
    hosts: hosts().map((host) => ({ ...host, ...computerLabelFor(host.name, hostsStore.seals) })),
    activeHostId,
    status: statusSnapshot,
    look,
  };
}

/** The frame's state: the computers, plus which one did not answer and its words. */
function getFrameState() {
  const cover = failedLoads.has(activeHostId) ? { hostId: activeHostId } : null;
  // {{name}} stays for frame.js, which fills in the computer it is about.
  const t = (key) => tr(currentLanguage, key, { name: '{{name}}' });
  return {
    ...getState(),
    cover,
    text: {
      coverTitle: t('frame.coverTitle'), coverBody: t('frame.coverBody'), coverRetry: t('frame.coverRetry'), coverOthers: t('frame.coverOthers'),
      renameTitle: t('frame.renameTitle'), renameBody: t('frame.renameBody'), renameCancel: t('frame.renameCancel'), renameSave: t('frame.renameSave'),
    },
  };
}

function pushState() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('naru:state', getFrameState());
  }
  // naru (2026-11-27): the computer pages draw the computer button from the same state.
  const state = getState();
  for (const view of views.values()) {
    if (!view.webContents.isDestroyed()) view.webContents.send('naru-computers:state', state);
  }
}

/** This computer's JWT for a host: stored and still valid, else a fresh Tailscale identity exchange. */
async function getToken(host) {
  if (!host?.url) return null;
  const stored = tokens.get(host.id);
  const checkedAt = tokenCheckedAt.get(host.id) || 0;
  if (stored && Date.now() - checkedAt < TOKEN_RECHECK_MS) return stored;
  if (stored && (await isTokenValid(host.url, stored))) {
    tokenCheckedAt.set(host.id, Date.now());
    return stored;
  }
  const fresh = await exchangeTailscaleIdentity(host.url);
  if (fresh) {
    await tokens.set(host.id, fresh);
    tokenCheckedAt.set(host.id, Date.now());
    return fresh;
  }
  return null;
}

/** An HSL triplet as a colour Electron takes ("220, 50%, 97%" form), or null. */
const hslColor = (triplet) => (typeof triplet === 'string' && TRIPLET.test(triplet) ? `hsl(${triplet.split(' ').join(', ')})` : null);
const lookBackground = () => hslColor(look.colors?.background);
const lookFile = () => path.join(userData, 'look.json');

async function loadLook() {
  try {
    const saved = JSON.parse(await fs.readFile(lookFile(), 'utf8'));
    if (saved && typeof saved === 'object' && hslColor(saved.colors?.background)) look = { dark: saved.dark === true, colors: saved.colors };
  } catch { /* first run: frame.css's own colours */ }
}

function applyLook(seen) {
  if (!seen || typeof seen !== 'object') return;
  const themeId = String(seen.themeId || '');
  // The first sighting asks too: in local mode the page brings this computer's token only once it has loaded.
  if (themeId && themeId !== lastThemeId) {
    lastThemeId = themeId;
    void appIcon?.refresh();
  }
  const colors = {};
  for (const [key, value] of Object.entries(seen.colors || {})) if (TRIPLET.test(String(value))) colors[key] = String(value);
  if (!colors.background) return;
  const next = { dark: seen.dark === true, colors };
  if (JSON.stringify(next) === JSON.stringify(look)) return;
  look = next;
  const background = lookBackground();
  mainWindow?.setBackgroundColor(background);
  for (const other of views.values()) other.setBackgroundColor(background);
  void fs.writeFile(lookFile(), `${JSON.stringify(look)}\n`).catch(() => undefined);
  pushState();
}

/**
 * The frame is a separate local page, so it cannot see the app's look. Ask the
 * open computer's page on load/switch/focus (and older servers); modern pages also
 * push changes immediately through `naru:look`, replacing the old 1.5 s polling loop.
 */
async function syncLook() {
  const view = views.get(activeHostId);
  if (!view || view.webContents.isDestroyed() || !mainWindow?.isVisible() || failedLoads.has(activeHostId)) return;
  const seen = await view.webContents.executeJavaScript(LOOK_PROBE).catch(() => null);
  applyLook(seen);
}

// ── views ────────────────────────────────────────────────────────────────
function layout() {
  if (!mainWindow) return;
  const [width, height] = mainWindow.getContentSize();
  for (const [hostId, view] of views) {
    // A page that could not load steps aside for the frame's cover (frame.js).
    const visible = hostId === activeHostId && !panelOpen && !failedLoads.has(hostId);
    view.setVisible(visible);
    view.setBounds({ x: 0, y: 0, width, height });
  }
  panes?.layout();
}

function allowedOrigins() {
  const localUrl = new URL(LOCAL_HTTP_URL);
  const localPort = localUrl.port ? `:${localUrl.port}` : '';
  const origins = new Set([LOCAL_HTTP_URL, `${localUrl.protocol}//127.0.0.1${localPort}`, `${localUrl.protocol}//localhost${localPort}`]);
  for (const host of hosts()) {
    if (host.url) origins.add(new URL(host.url).origin);
  }
  return origins;
}

/** In local mode the tab is on localhost: hand it this computer's JWT, or keep the one the user signs in with. */
async function syncLocalToken(host, view) {
  if (!host.localMode) return;
  const contents = view.webContents;
  const current = await contents.executeJavaScript("localStorage.getItem('auth-token')").catch(() => null);
  if (current) {
    if (current !== tokens.get(host.id)) await tokens.set(host.id, current);
    return;
  }
  const token = tokens.get(host.id);
  if (token && !view.__naruInjected) {
    view.__naruInjected = true;
    await contents.executeJavaScript(`localStorage.setItem('auth-token', ${JSON.stringify(token)})`).catch(() => null);
    contents.reload();
  }
}

/** The scheme of a URL the page asked to open, or '' when it cannot be parsed. */
function urlScheme(url) {
  try {
    return new URL(url).protocol;
  } catch {
    return '';
  }
}

function getOrCreateView(host) {
  let view = views.get(host.id);
  if (view) return view;
  view = new WebContentsView({
    // M17 §15: the page may place a real browser pane beside its conversation (nothing else).
    webPreferences: { preload: path.join(__dirname, 'host-preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  // Until its first paint a new page shows this: the theme's ground, not white.
  const background = lookBackground();
  if (background) view.setBackgroundColor(background);
  view.webContents.setWindowOpenHandler(({ url }) => {
    // Only a real web address goes to the system browser. A blob: URL has no
    // handler on Windows, which answers with "find an app in the Store", so
    // the page opens it in a plain window of our own instead.
    const scheme = urlScheme(url);
    if (/^https?:$/.test(scheme)) {
      void shell.openExternal(url);
      return { action: 'deny' };
    }
    // security-hardening B6: a window of our own only for what the page itself
    // made — blob: (PDF and media previews, a shared file opened in a tab) and
    // the empty window the HTML preview fills in (`window.open('')`, which
    // arrives here as about:blank). data:, file:, javascript: and app schemes
    // from a link in outside text open nothing.
    if (scheme === 'blob:' || url === 'about:blank' || url === '') {
      return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false } } };
    }
    // A mail link goes to the mail program, as in the side browser.
    if (scheme === 'mailto:') void shell.openExternal(url);
    return { action: 'deny' };
  });
  // A file dropped outside a drop zone makes Chromium open it in place, which
  // would replace the naru tab with the file. The page never links to file:.
  view.webContents.on('will-navigate', (event, url) => {
    if (urlScheme(url) === 'file:') event.preventDefault();
  });
  view.webContents.on('did-finish-load', () => {
    void syncLocalToken(hostsStore.get(host.id) || host, view);
    if (host.id === activeHostId) void syncLook();
  });
  // A reloading page drops its browser pane's place; it attaches again once loaded.
  view.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) panes?.forgetHost(host.id);
  });
  // history-loading §11 L3: a page that could not load (the computer was off,
  // restarting, or Tailscale was not up yet when the app started) is reloaded
  // once the status poll sees that computer answer, instead of staying an
  // error page until Ctrl+R.
  // Chromium also reports `did-finish-load` for the error page it shows, a
  // moment after `did-fail-load`, so each load remembers whether it failed.
  let loadFailed = false;
  view.webContents.on('did-start-loading', () => { loadFailed = false; });
  view.webContents.on('did-fail-load', (_event, errorCode, _description, url, isMainFrame) => {
    globalThis.__naruEvents?.push({ type: 'did-fail-load', hostId: host.id, errorCode, at: Date.now() });
    if (isMainFrame && errorCode !== -3) { // -3: aborted by a newer load
      loadFailed = true;
      failedLoads.set(host.id, url || `${host.url}/`);
      // 2026-12-06: the frame's cover in place of Chromium's error page (try again · another computer).
      layout();
      pushState();
    }
  });
  view.webContents.on('did-finish-load', () => {
    globalThis.__naruEvents?.push({ type: 'did-finish-load', hostId: host.id, failed: loadFailed, at: Date.now() });
    if (!loadFailed && failedLoads.delete(host.id)) {
      layout();
      pushState();
    }
  });
  mainWindow.contentView.addChildView(view);
  panes?.raise();
  view.webContents.on('before-input-event', (event, input) => {
    if (matchRemoteShortcut(input) === 'return-naru' && remoteScreens?.list().length) {
      event.preventDefault();
      remoteScreens.focusLast();
    }
  });
  views.set(host.id, view);
  void view.webContents.loadURL(`${host.url}/`).catch(() => undefined);
  return view;
}

/** hostId -> the URL its page failed to load (§11 L3). */
const failedLoads = new Map();

/** The cover's [Try again]: load the open computer's page again now. */
function retryActive() {
  const view = views.get(activeHostId);
  const host = hostsStore.get(activeHostId);
  if (!view || !host?.url) return;
  void view.webContents.loadURL(failedLoads.get(activeHostId) || `${host.url}/`).catch(() => undefined);
}

/** Reloads the pages that failed to load on computers that now answer. */
function reloadRecoveredViews(snapshot) {
  for (const [hostId, url] of failedLoads) {
    const view = views.get(hostId);
    if (!view) {
      failedLoads.delete(hostId);
      continue;
    }
    if (snapshot[hostId]?.online && !view.webContents.isLoading()) {
      failedLoads.delete(hostId); // set again if this load fails too
      void view.webContents.loadURL(url).catch(() => undefined);
    }
  }
}

const OPEN_IN_PLACE_MS = 1500;

/**
 * M15 (deck.md §6.5): switch an already open naru page to a session without reloading it
 * (about 1 s → 0.05 s on a Windows desktop). False when the page cannot: still loading, another origin,
 * signed out or an older server without the hook — the caller then loads the URL.
 */
async function openInPlace(view, host, sessionId) {
  const contents = view.webContents;
  if (contents.isLoading()) return false;
  let origin = '';
  try { origin = new URL(contents.getURL()).origin; } catch { return false; }
  if (origin !== new URL(host.url).origin) return false;
  const script = `typeof window.__naruOpenSession === 'function' && window.__naruOpenSession(${JSON.stringify(sessionId)}) === true`;
  const timeout = new Promise((resolve) => setTimeout(() => resolve(false), OPEN_IN_PLACE_MS));
  return (await Promise.race([contents.executeJavaScript(script, true).catch(() => false), timeout])) === true;
}

async function selectHost(hostId, { sessionId = null } = {}) {
  const host = hostsStore.get(hostId);
  if (!host || !host.url) return;
  activeHostId = hostId;
  const existing = views.get(hostId);
  const view = getOrCreateView(host);
  layout();
  pushState();
  void syncLook();
  if (sessionId) {
    if (!existing || !(await openInPlace(view, host, sessionId))) {
      void view.webContents.loadURL(`${host.url}/session/${encodeURIComponent(sessionId)}`).catch(() => undefined);
    }
  } else if (existing && view.webContents.getURL() === '') {
    void view.webContents.loadURL(`${host.url}/`).catch(() => undefined);
  }
}

function destroyView(hostId) {
  const view = views.get(hostId);
  if (!view) return;
  panes?.forgetHost(hostId);
  mainWindow?.contentView.removeChildView(view);
  view.webContents.close();
  views.delete(hostId);
}

// ── local mode → ts.net (§11-1) ──────────────────────────────────────────
// Never switch origins mid-session by itself: only offer the button once ts.net answers.
function startTsRecheck() {
  clearInterval(tsRecheck);
  tsRecheck = setInterval(async () => {
    const local = hostsStore.get(LOCAL_ID);
    if (!local?.localMode || !local.tsUrl) return;
    const reachable = await isServerUp(local.tsUrl, 2000);
    if (reachable !== Boolean(local.tsReachable)) {
      await hostsStore.update(LOCAL_ID, { tsReachable: reachable });
      pushState();
    }
  }, TS_RECHECK_MS);
}

async function reconnectTsNet() {
  const local = hostsStore.get(LOCAL_ID);
  if (!local?.localMode || !local.tsUrl || !(await isServerUp(local.tsUrl, 2000))) return { ok: false };
  await hostsStore.update(LOCAL_ID, { url: local.tsUrl, localMode: false, tsReachable: false });
  await getToken(hostsStore.get(LOCAL_ID));
  destroyView(LOCAL_ID);
  notifications?.sync(hosts());
  if (activeHostId === LOCAL_ID) await selectHost(LOCAL_ID);
  pushState();
  return { ok: true };
}

// ── adding computers ─────────────────────────────────────────────────────
/**
 * Puts a computer the page's naru just added (Settings, the computer button's add window,
 * the AI) into this app's list by its ts.net name, without switching to it (2026-12-01).
 * Already listed counts as done. Only for an app whose hub is older than one-list; a newer
 * page asks for syncComputersFromHub instead.
 */
async function addComputer(input) {
  const url = normalizeHostUrl(input);
  if (!url) return { ok: false, error: 'Enter a ts.net name.' };
  if (!(await isServerUp(url, 4000))) return { ok: false, error: `No naru server answers at ${url}.` };
  const info = await fetchJson(`${url}/api/computer`, { timeoutMs: 4000 });
  if (!info?.id) return { ok: false, error: 'That server does not report a naru computer id.' };
  const local = hostsStore.get(LOCAL_ID);
  if (local?.computerId && local.computerId === info.id) return { ok: false, error: 'That is this computer.' };
  if (hostsStore.get(info.id)) return { ok: true, already: true };
  await hostsStore.add({ id: info.id, name: info.name || new URL(url).hostname.split('.')[0], url, icon: info.icon || null });
  await hostsStore.update(info.id, { hub: Boolean(info.hub) });
  buildMenu(); // Ctrl/Cmd+N follows the list order
  const host = hostsStore.get(info.id);
  if (!(await getToken(host))) {
    return { ok: true, warning: 'Added, but signing in by Tailscale identity failed; you will see the password form.' };
  }
  notifications.sync(hosts());
  await poller.pollAll();
  pushState();
  return { ok: true };
}

// ── renaming a computer's one-character name ─────────────────────────────
// One list on the hub, so every app and the hub's flow map show the same syllable.
const hubHost = () => hosts().find((host) => host.hub && host.url) || hostsStore.get(LOCAL_ID);

async function refreshSeals() {
  const hub = hubHost();
  if (!hub?.url) return;
  const info = await fetchJson(`${hub.url}/api/computer`, { timeoutMs: 4000 });
  if (info?.seals && await hostsStore.setSeals(info.seals)) pushState();
}

// ── one list: the hub's computers (one-list, 2026-12-01) ─────────────────
/** The hub this app follows, only when one is known (hubHost() falls back to this computer). */
const knownHub = () => hosts().find((host) => host.hub && host.url) || null;
let mirroring = null;

/**
 * Makes this app's computer list the hub's: this computer, the hub and the hub's working
 * computers. Runs at start, with the seals, and when a page hears hub_computers_changed.
 * The hub off or a sign-in failing changes nothing (the last list stays).
 */
function syncComputersFromHub() {
  mirroring ??= (async () => {
    const hub = knownHub();
    if (!hub) return;
    const token = await getToken(hub);
    if (!token) return;
    const answer = await fetchJson(`${hub.url}/api/hub/computers`, { timeoutMs: 5000, headers: { Authorization: `Bearer ${token}` } });
    const plan = planHubMirror(hosts(), answer, { hubHostId: hub.id });
    if (!plan) return;
    for (const id of plan.remove) {
      destroyView(id);
      await tokens.clear(id);
    }
    if (!(await hostsStore.applyMirror(plan))) return;
    if (!hostsStore.get(activeHostId)) await selectHost(LOCAL_ID);
    notifications.sync(hosts());
    buildMenu();
    pushState();
  })().catch((error) => console.warn('[naru] computers from the hub:', error?.message || error)).finally(() => { mirroring = null; });
  return mirroring;
}

/** Remove (right-click) takes the computer off the hub's list too, or the next sync would bring it back. */
async function removeOnHub(hostId) {
  const hub = knownHub();
  if (!hub || hub.id === hostId) return true;
  const token = await getToken(hub);
  if (!token) return false;
  const answer = await fetchJson(`${hub.url}/api/hub/computers/${encodeURIComponent(hostId)}`, {
    timeoutMs: 5000,
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });
  return Boolean(answer?.ok);
}

async function renameSeal(hostId, input) {
  const host = hostsStore.get(hostId);
  if (!host) return { ok: false, error: tr(currentLanguage, 'frame.renameGone') };
  const value = parseSeal(input);
  if (value === null) return { ok: false, error: tr(currentLanguage, 'frame.renameOne') };
  const hub = hubHost();
  const hubName = hub?.name ?? tr(currentLanguage, 'host.hubDefault');
  const token = await getToken(hub);
  if (!token) return { ok: false, error: tr(currentLanguage, 'frame.renameHubOff', { hub: hubName }) };
  const info = await fetchJson(`${hub.url}/api/computer`, {
    timeoutMs: 4000,
    method: 'PATCH',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ seal: { computer: host.name, value } }),
  });
  // A hub not yet updated answers without `seals` and saves nothing.
  if (!info?.seals) return { ok: false, error: tr(currentLanguage, 'frame.renameNotSaved', { hub: hubName }) };
  await hostsStore.setSeals(info.seals);
  pushState();
  return { ok: true };
}

// ── quick ask (Alt+Space / Alt+Shift+Space) ──────────────────────────────
let quickAskRegistered = false;
let quickVoiceRegistered = false;
let quickSnapshotRegistered = false;
let snapshotInFlight = false;
let lastSnapshotAt = 0;
let currentLanguage = 'en';

function applyLanguage(next) {
  const normalized = normalizeLanguage(next);
  if (normalized === currentLanguage) return;
  currentLanguage = normalized;
  void saveLanguage(userData, normalized).catch(() => undefined);
  buildMenu();
  deck?.setLanguage?.(normalized);
  remoteScreens?.setLanguage?.(normalized);
}
let lastQuickAskAt = 0;
// Holding the keys repeats the hotkey on Windows; the box must not flicker open/closed.
const QUICK_ASK_REPEAT_MS = 400;

/** Show the window and open the active computer's palette in quick-ask mode. */
/** Puts the window in front from any app (Windows refuses a plain focus() from the background). */
function bringToFront() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  if (process.platform === 'darwin') {
    app.focus({ steal: true });
  } else if (process.platform === 'win32') {
    mainWindow.setAlwaysOnTop(true);
    mainWindow.moveTop();
    mainWindow.setAlwaysOnTop(false);
  }
  mainWindow.focus();
}

/** M15 (deck.md §6.5): the deck's second press — same as a notification click, then the cursor in the composer. */
function openFromDeck(hostId, sessionId) {
  bringToFront();
  void selectHost(hostId, { sessionId }).then(() => {
    const view = views.get(hostId);
    if (!view || view.webContents.isDestroyed()) return;
    const focusComposer = () => {
      if (view.webContents.isDestroyed()) return;
      void view.webContents.executeJavaScript(
        "setTimeout(() => document.querySelector('textarea')?.focus(), 400)", true,
      ).catch(() => undefined);
    };
    view.webContents.focus();
    // Opened in place: no load follows, so do not leave a listener for some later reload.
    if (view.webContents.isLoading()) view.webContents.once('did-finish-load', focusComposer);
    else focusComposer();
  });
}

/**
 * M15: the deck's right knobs browse naru like the mouse shortcuts — the rightmost one as
 * Ctrl + wheel (each project's top session), the next one as Alt + wheel (recently finished
 * sessions). The page's own handlers do the moving (useCtrlWheelProjectSwitch / useAltWheelFinishedSwitch).
 */
function navFromDeck(mode, step) {
  const view = views.get(activeHostId);
  if (!view || view.webContents.isDestroyed()) return;
  if (!mainWindow?.isFocused()) bringToFront();
  const dir = step > 0 ? 1 : -1;
  const script = mode === 'project'
    ? `(() => { const k = (type) => window.dispatchEvent(new KeyboardEvent(type, { key: 'Control', ctrlKey: type === 'keydown', bubbles: true }));
        k('keydown'); window.dispatchEvent(new WheelEvent('wheel', { deltaY: ${dir * 100}, ctrlKey: true, bubbles: true, cancelable: true })); k('keyup'); })()`
    : `window.dispatchEvent(new WheelEvent('wheel', { deltaY: ${dir * 100}, altKey: true, bubbles: true, cancelable: true }))`;
  void view.webContents.executeJavaScript(script, true).catch(() => undefined);
}

function quickAsk({ voice = false } = {}) {
  const now = Date.now();
  const repeated = now - lastQuickAskAt < QUICK_ASK_REPEAT_MS;
  lastQuickAskAt = now;
  if (repeated) return;
  if (!mainWindow || mainWindow.isDestroyed()) return;
  // Only a press while naru is already in front may close the box; from any
  // other app the press always opens it.
  const inFront = mainWindow.isFocused() && !mainWindow.isMinimized() && mainWindow.isVisible();
  if (!inFront) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    if (process.platform === 'darwin') {
      app.focus({ steal: true });
    } else if (process.platform === 'win32') {
      // Windows may refuse a plain focus() from the background; topmost for a
      // moment puts the window in front, then it goes back to normal.
      mainWindow.setAlwaysOnTop(true);
      mainWindow.moveTop();
      mainWindow.setAlwaysOnTop(false);
    }
    mainWindow.focus();
  }
  // The quick box always opens on the hub (the Mac), where the target project
  // in Settings > Work lives; without a hub, on the computer being shown.
  const hub = hosts().find((host) => host.hub && host.url);
  const target = hub || hostsStore.get(activeHostId);
  if (!target?.url) return;
  if (panelOpen) {
    panelOpen = false;
    layout();
  }
  const sameFrontHost = inFront && target.id === activeHostId;
  const toggle = !voice && sameFrontHost;
  const wasShown = views.has(target.id);
  if (target.id !== activeHostId) void selectHost(target.id);
  const view = getOrCreateView(target);
  view.webContents.focus();
  // Left on the page as well as dispatched: a view that is still loading (or
  // still loading its projects) has no palette listening yet, and the palette
  // picks this up when it mounts.
  const detail = JSON.stringify({ toggle, voice, toggleVoice: voice && sameFrontHost, at: now });
  const script = `window.__naruQuickAsk = ${detail}; window.dispatchEvent(new CustomEvent('naru:quick-ask', { detail: window.__naruQuickAsk }))`;
  const send = () => void view.webContents.executeJavaScript(script).catch(() => null);
  if (wasShown && !view.webContents.isLoading()) send();
  else view.webContents.once('did-finish-load', send);
  globalThis.__naruEvents?.push({ type: voice ? 'quick-voice-ask' : 'quick-ask', hostId: target.id, toggle, voice, at: now });
}

function showDesktopNotice(body) {
  if (!body || !Notification.isSupported()) return;
  new Notification({ title: 'naru', body }).show();
}

/**
 * naru (T1 SnapShots): captures the active external app window BEFORE bringing
 * naru to the front, then hands the image to the currently viewed computer's
 * chat composer (never auto-sends).
 */
async function quickSnapshot() {
  const now = Date.now();
  if (snapshotInFlight || now - lastSnapshotAt < QUICK_ASK_REPEAT_MS) return;
  lastSnapshotAt = now;
  if (!mainWindow || mainWindow.isDestroyed()) return;

  const inFront = mainWindow.isFocused() && !mainWindow.isMinimized() && mainWindow.isVisible();
  if (inFront) {
    showDesktopNotice(tr(currentLanguage, 'notify.snapshotNeedOtherApp', { accelerator: QUICK_SNAPSHOT_ACCELERATOR }));
    return;
  }

  snapshotInFlight = true;
  let captured;
  try {
    captured = await captureForegroundWindow({
      desktopCapturer,
      systemPreferences,
      platform: process.platform,
    });
  } catch (error) {
    console.warn('[naru] quick snapshot failed:', error);
    captured = { ok: false, reason: 'error' };
  } finally {
    snapshotInFlight = false;
  }

  if (!captured?.ok) {
    if (captured?.reason === 'permission_denied') {
      showDesktopNotice(tr(currentLanguage, 'notify.snapshotPermissionDenied'));
    } else if (captured?.reason === 'sensitive_app') {
      showDesktopNotice(tr(currentLanguage, 'notify.snapshotSensitiveBlocked', { app: captured.appName || 'app' }));
    } else {
      showDesktopNotice(tr(currentLanguage, 'notify.snapshotFailed'));
    }
    return;
  }

  bringToFront();
  if (panelOpen) {
    panelOpen = false;
    layout();
  }
  const activeHost = hostsStore.get(activeHostId);
  const target = (activeHost?.url && !failedLoads.has(activeHost.id))
    ? activeHost
    : hosts().find((host) => host.url && !failedLoads.has(host.id)) || hostsStore.get(LOCAL_ID);
  if (!target?.url) {
    showDesktopNotice(tr(currentLanguage, 'notify.snapshotFailed'));
    return;
  }
  const wasShown = views.has(target.id);
  if (target.id !== activeHostId) void selectHost(target.id);
  const view = getOrCreateView(target);
  view.webContents.focus();

  const detail = JSON.stringify({
    dataUrl: captured.dataUrl,
    mimeType: captured.mimeType,
    appName: captured.appName,
    windowTitle: captured.windowTitle,
    capturedAt: captured.capturedAt,
  });
  const script = `window.__naruWindowSnapshot = ${detail}; window.dispatchEvent(new CustomEvent('naru:window-snapshot', { detail: window.__naruWindowSnapshot }))`;
  const send = () => void view.webContents.executeJavaScript(script).catch(() => null);
  if (wasShown && !view.webContents.isLoading()) send();
  else view.webContents.once('did-finish-load', send);
  globalThis.__naruEvents?.push({ type: 'window-snapshot', hostId: target.id, appName: captured.appName, at: now });
}

/** Learn which computer is the hub (older hosts.json entries never stored it). */
async function refreshHubFlags() {
  for (const host of hosts()) {
    if (!host.url || host.id === LOCAL_ID) continue;
    const info = await fetchJson(`${host.url}/api/computer`, { timeoutMs: 4000 });
    if (info && Boolean(info.hub) !== Boolean(host.hub)) await hostsStore.update(host.id, { hub: Boolean(info.hub) });
  }
}

function registerQuickAsk({ silent = false } = {}) {
  if (QUICK_ASK_ACCELERATOR) {
    try {
      quickAskRegistered = globalShortcut.register(QUICK_ASK_ACCELERATOR, () => quickAsk());
    } catch (error) {
      console.warn('[naru] quick-ask shortcut rejected', error);
      quickAskRegistered = false;
    }
    if (!quickAskRegistered && !silent) {
      // Another app (ChatGPT's own Alt+Space, PowerToys Run…) holds the key.
      console.warn(`[naru] ${QUICK_ASK_ACCELERATOR} is taken by another app; quick ask is off`);
      if (Notification.isSupported()) {
        new Notification({
          title: 'naru',
          body: tr(currentLanguage, 'notify.quickAskTaken', { accelerator: QUICK_ASK_ACCELERATOR }),
        }).show();
      }
    }
  }
  if (QUICK_VOICE_ACCELERATOR) {
    try {
      quickVoiceRegistered = globalShortcut.register(QUICK_VOICE_ACCELERATOR, () => quickAsk({ voice: true }));
    } catch (error) {
      console.warn('[naru] quick-voice shortcut rejected', error);
      quickVoiceRegistered = false;
    }
    if (!quickVoiceRegistered && !silent) {
      console.warn(`[naru] ${QUICK_VOICE_ACCELERATOR} is taken by another app; quick voice ask is off`);
    }
  }
  if (QUICK_SNAPSHOT_ACCELERATOR) {
    try {
      quickSnapshotRegistered = globalShortcut.register(QUICK_SNAPSHOT_ACCELERATOR, () => {
        void quickSnapshot();
      });
    } catch (error) {
      console.warn('[naru] quick-snapshot shortcut rejected', error);
      quickSnapshotRegistered = false;
    }
    if (!quickSnapshotRegistered && !silent) {
      console.warn(`[naru] ${QUICK_SNAPSHOT_ACCELERATOR} is taken by another app; window capture is off`);
      showDesktopNotice(tr(currentLanguage, 'notify.quickSnapshotTaken', { accelerator: QUICK_SNAPSHOT_ACCELERATOR }));
    }
  }
}

/**
 * naru (computer-screen.md §14): while a remote screen window is focused with Key Lock ON,
 * temporarily release naru's global shortcuts and clear app-menu accelerators so keys like
 * Alt+Space, Cmd/Ctrl+W, and Cmd/Ctrl+R go straight to the remote computer. Restored immediately
 * when focus leaves or Key Lock turns off.
 */
function syncRemoteCaptureState(active) {
  const next = Boolean(active);
  if (next === remoteCaptureSuspended) return;
  remoteCaptureSuspended = next;
  if (next) {
    for (const acc of [QUICK_ASK_ACCELERATOR, QUICK_VOICE_ACCELERATOR, QUICK_SNAPSHOT_ACCELERATOR]) {
      if (acc) {
        try { globalShortcut.unregister(acc); } catch { /* ignore */ }
      }
    }
  } else {
    registerQuickAsk({ silent: true });
  }
  buildMenu();
}

function toggleRemoteFocus() {
  if (remoteScreens?.isFocused()) {
    bringToFront();
  } else if (remoteScreens?.list().length) {
    remoteScreens.focusLast();
  }
}

// ── menu ─────────────────────────────────────────────────────────────────
function buildMenu() {
  if (remoteCaptureSuspended) {
    const empty = process.platform === 'darwin' ? [{ label: app.name, submenu: [] }] : [];
    Menu.setApplicationMenu(Menu.buildFromTemplate(empty));
    return;
  }
  const computerItems = hosts().slice(0, 9).map((host, index) => ({
    label: `${host.name}`,
    accelerator: `CommandOrControl+${index + 1}`,
    click: () => { if (!remoteScreens?.isFocused()) void selectHost(host.id); },
  }));
  const template = [
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    { role: 'editMenu' },
    {
      label: tr(currentLanguage, 'menu.view'),
      submenu: [
        { label: tr(currentLanguage, 'menu.reload'), accelerator: 'CommandOrControl+R', click: () => { if (!remoteScreens?.isFocused()) views.get(activeHostId)?.webContents.reload(); } },
        { label: tr(currentLanguage, 'menu.devTools'), accelerator: 'Alt+CommandOrControl+I', click: () => views.get(activeHostId)?.webContents.openDevTools({ mode: 'detach' }) },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { label: tr(currentLanguage, 'menu.toggleRemote'), accelerator: 'Control+Alt+N', registerAccelerator: false, click: () => toggleRemoteFocus() },
        ...(QUICK_ASK_ACCELERATOR || QUICK_VOICE_ACCELERATOR ? [{ type: 'separator' }] : []),
        ...(QUICK_ASK_ACCELERATOR ? [
          {
            label: tr(currentLanguage, quickAskRegistered ? 'menu.quickAsk' : 'menu.quickAskTaken'),
            accelerator: QUICK_ASK_ACCELERATOR,
            registerAccelerator: false, // the global shortcut already handles it
            click: () => quickAsk(),
          },
        ] : []),
        ...(QUICK_VOICE_ACCELERATOR ? [
          {
            label: tr(currentLanguage, quickVoiceRegistered ? 'menu.quickVoiceAsk' : 'menu.quickVoiceAskTaken'),
            accelerator: QUICK_VOICE_ACCELERATOR,
            registerAccelerator: false,
            click: () => quickAsk({ voice: true }),
          },
        ] : []),
        ...(QUICK_SNAPSHOT_ACCELERATOR ? [
          {
            label: tr(currentLanguage, quickSnapshotRegistered ? 'menu.quickSnapshot' : 'menu.quickSnapshotTaken'),
            accelerator: QUICK_SNAPSHOT_ACCELERATOR,
            registerAccelerator: false,
            click: () => void quickSnapshot(),
          },
        ] : []),
      ],
    },
    { label: tr(currentLanguage, 'menu.computers'), submenu: computerItems },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function showHostMenu(hostId) {
  const host = hostsStore.get(hostId);
  if (!host) return;
  const menu = Menu.buildFromTemplate([
    { label: host.name, enabled: false },
    { type: 'separator' },
    {
      label: tr(currentLanguage, 'host.rename'),
      click: () => mainWindow?.webContents.send('naru:rename-start', {
        hostId,
        name: host.name,
        seal: hostsStore.seals[host.name] ?? computerLabelFor(host.name).seal ?? '',
      }),
    },
    { label: tr(currentLanguage, 'host.moveUp'), click: async () => { await hostsStore.move(hostId, -1); buildMenu(); pushState(); } },
    { label: tr(currentLanguage, 'host.moveDown'), click: async () => { await hostsStore.move(hostId, 1); buildMenu(); pushState(); } },
    { label: tr(currentLanguage, 'host.reload'), click: () => views.get(hostId)?.webContents.reload() },
    // Local mode (§11-1): this computer opened on localhost; once its ts.net address answers again, offer it.
    ...(hostId === LOCAL_ID && host.localMode && host.tsReachable ? [{ label: tr(currentLanguage, 'host.reconnectTsNet'), click: () => void reconnectTsNet() }] : []),
    // The hub itself is always on the list (one-list); this computer too.
    ...(hostId === LOCAL_ID || host.hub ? [] : [{
      label: tr(currentLanguage, 'host.remove'),
      click: async () => {
        if (!(await removeOnHub(hostId))) {
          dialog.showMessageBox(mainWindow, {
            type: 'warning',
            message: tr(currentLanguage, 'host.removeHubUnreachable', { hub: knownHub()?.name ?? tr(currentLanguage, 'host.hubDefault') }),
          });
          return;
        }
        destroyView(hostId);
        await tokens.clear(hostId);
        await hostsStore.remove(hostId);
        notifications.sync(hosts());
        if (activeHostId === hostId) await selectHost(LOCAL_ID);
        buildMenu();
        pushState();
      },
    }]),
  ]);
  menu.popup({ window: mainWindow });
}

// ── startup ──────────────────────────────────────────────────────────────
async function readDeviceId() {
  const file = path.join(userData, 'device-id');
  try {
    const value = (await fs.readFile(file, 'utf8')).trim();
    if (value) return value;
  } catch { /* first run */ }
  const id = `naru-desktop-${crypto.randomUUID()}`;
  await fs.mkdir(userData, { recursive: true });
  await fs.writeFile(file, id);
  return id;
}

function registerIpc() {
  // The frame's calls (frame-preload.cjs); only the frame page itself may make them.
  const frameHandle = (channel, run) => ipcMain.handle(channel, (event, ...args) => {
    if (event.sender !== mainWindow?.webContents) throw new Error('not allowed');
    return run(...args);
  });
  frameHandle('naru:get-state', () => getFrameState());
  frameHandle('naru:select', (hostId) => selectHost(String(hostId)));
  frameHandle('naru:retry', () => retryActive());
  frameHandle('naru:panel', (show) => { panelOpen = Boolean(show); layout(); });
  frameHandle('naru:rename-seal', (hostId, value) => renameSeal(String(hostId), value));
  ipcMain.on('naru:language', (event, lang) => {
    if (!paneCaller(event)) return;
    applyLanguage(lang);
  });
  ipcMain.on('naru:look', (event, seen) => {
    if (paneCaller(event) !== activeHostId) return;
    applyLook(seen);
  });
  registerBrowserPaneIpc();
  registerRemoteScreenIpc();
  registerComputerIpc();
}

/** naru (2026-11-27): the sidebar's computer button. Only a computer view on its own origin may call. */
function registerComputerIpc() {
  const handle = (channel, run) => ipcMain.handle(channel, (event, ...args) => {
    if (!paneCaller(event)) throw new Error('not allowed');
    return run(...args);
  });
  handle('naru-computers:get', () => getState());
  handle('naru-computers:select', (hostId) => selectHost(String(hostId)));
  handle('naru-computers:menu', (hostId) => showHostMenu(String(hostId)));
  // 2026-12-01: a computer the page's naru just added (it answers at its ts.net name), into this list too.
  handle('naru-computers:add-address', (address) => addComputer(String(address ?? '')));
  // 3 (one-list): the hub's list changed (added, removed, renamed, role) — follow it now.
  handle('naru-computers:refresh', () => syncComputersFromHub());
}

/** M17 §15: the computer view (and origin) a browser-pane call came from, or null. */
function paneCaller(event) {
  for (const [hostId, view] of views) {
    if (view.webContents !== event.sender) continue;
    const host = hostsStore.get(hostId);
    try {
      const origin = new URL(event.senderFrame?.url || event.sender.getURL()).origin;
      if (host?.url && origin === new URL(host.url).origin) return hostId;
    } catch { /* not a URL */ }
  }
  return null;
}

/**
 * naru (computer-screen.md §12, §14): a computer's whole screen in a window of its own — not
 * a tab of the side browser. The outer window renders naru's thin top bar, 2px border, and
 * optional help side panel; the viewer runs in an isolated WebContentsView with no preload.
 */
function pushRemoteScreenState(open) {
  for (const view of views.values()) {
    if (!view.webContents.isDestroyed()) {
      view.webContents.send('naru-remote-screen:state', open);
    }
  }
}

function registerRemoteScreenIpc() {
  remoteBoundsStore = createBoundsStore(path.join(userData, 'remote-screen-bounds.json'));
  void remoteBoundsStore.preload().catch(() => undefined);
  remotePrefsStore = createRemotePrefsStore(path.join(userData, 'remote-screen-prefs.json'));
  void remotePrefsStore.preload().catch(() => undefined);
  remoteScreens = new RemoteScreens({
    createWindow: remoteScreenWindowMaker({
      BrowserWindow,
      WebContentsView,
      session,
      ipcMain,
      preloadPath: path.join(__dirname, 'remote-screen-preload.cjs'),
      frameHtmlPath: path.join(__dirname, 'remote-screen-frame.html'),
      getLanguage: () => currentLanguage,
      localPlatform: process.platform,
      savedPrefs: (key) => remotePrefsStore?.getSync(key) ?? null,
      onPrefsChange: (key, patch) => { void remotePrefsStore?.save(key, patch); },
      onReturnToNaru: () => bringToFront(),
      onStateChange: () => remoteScreens?.notify(),
      onBoundsChange: (key, bounds) => { void remoteBoundsStore?.save(key, bounds); },
    }),
    workArea: () => (mainWindow && !mainWindow.isDestroyed() ? screen.getDisplayMatching(mainWindow.getBounds()) : screen.getPrimaryDisplay()).workAreaSize,
    workAreas: () => screen.getAllDisplays().map((display) => display.workArea),
    savedBounds: (key) => remoteBoundsStore?.getSync(key) ?? null,
    onChange: ({ open, captureActive }) => {
      syncRemoteCaptureState(captureActive);
      pushRemoteScreenState(open);
    },
  });
  globalThis.__naruRemoteScreens = process.env.NARU_DESKTOP_TEST === '1' ? remoteScreens : undefined;
  ipcMain.handle('naru-remote-screen:open', (event, options) => {
    // Only one of this app's computer pages may ask (the same check as the side browser).
    if (!paneCaller(event)) throw new Error('not allowed');
    return remoteScreens.open({
      key: options?.key,
      url: options?.url,
      title: options?.title,
      name: options?.name,
      platform: options?.platform,
    });
  });
  ipcMain.handle('naru-remote-screen:close', (event, key) => {
    if (!paneCaller(event)) throw new Error('not allowed');
    return remoteScreens.close(key);
  });
  ipcMain.handle('naru-remote-screen:list', (event) => {
    if (!paneCaller(event)) throw new Error('not allowed');
    return remoteScreens.list();
  });
  ipcMain.handle('naru-remote-screen:focus-last', (event) => {
    if (!paneCaller(event)) throw new Error('not allowed');
    return remoteScreens.focusLast();
  });
}

function registerBrowserPaneIpc() {
  const handle = (channel, run) => ipcMain.handle(channel, (event, ...args) => {
    const hostId = paneCaller(event);
    if (!hostId || !panes) throw new Error('not allowed');
    return run(hostId, event, ...args);
  });
  handle('naru-browser:ensure', (hostId, event, options) => panes.ensure(hostId, event.sender, options || {}));
  handle('naru-browser:attach', (hostId, event, options) => panes.attach(hostId, event.sender, options || {}));
  handle('naru-browser:detach', (hostId, _event, sessionId) => panes.detach(hostId, String(sessionId)));
  handle('naru-browser:open', (hostId, _event, sessionId, url, options) => panes.open(hostId, String(sessionId), String(url || ''), options || {}));
  // 2026-12-05: a terminal's link (a CLI sign-in) opened as if on the page's own computer.
  handle('naru-browser:open-link', (hostId, _event, options) => panes.openLink(hostId, options || {}));
  handle('naru-browser:nav', (hostId, _event, sessionId, tabId, action, url) => panes.nav(hostId, String(sessionId), tabId ? String(tabId) : null, String(action), url));
  handle('naru-browser:select', (hostId, _event, sessionId, tabId) => panes.select(hostId, String(sessionId), String(tabId)));
  handle('naru-browser:close', (hostId, _event, sessionId, tabId) => panes.close(hostId, String(sessionId), String(tabId)));
  handle('naru-browser:zoom', (hostId, _event, sessionId, step) => panes.zoom(hostId, String(sessionId), Number(step) || 0));
  handle('naru-browser:viewport', (hostId, _event, sessionId, mode) => panes.setViewport(hostId, String(sessionId), String(mode)));
  handle('naru-browser:devtools', (hostId, _event, sessionId) => panes.devtools(hostId, String(sessionId)));
  handle('naru-browser:annotate', (hostId, _event, sessionId, onOrMode) => panes.annotate(hostId, String(sessionId), onOrMode));
  handle('naru-browser:restore-pins', (hostId, _event, sessionId, pins) => panes.restorePins(hostId, String(sessionId), pins));
  handle('naru-browser:clear-memos', (hostId, _event, sessionId) => panes.clearMemos(hostId, String(sessionId)));
  handle('naru-browser:remove-memo', (hostId, _event, sessionId, number) => panes.removeMemo(hostId, String(sessionId), Number(number) || 0));
  handle('naru-browser:focus', (hostId, _event, sessionId) => panes.focus(hostId, String(sessionId)));
  handle('naru-browser:capture', (hostId, _event, sessionId) => panes.capture(hostId, String(sessionId)));
  ipcMain.on('naru-browser:rect', (event, sessionId, rect) => {
    const hostId = paneCaller(event);
    if (!hostId || !panes) return;
    const valid = rect && ['x', 'y', 'width', 'height'].every((key) => Number.isFinite(rect[key]));
    panes.setRect(hostId, String(sessionId), valid ? rect : null);
  });
}

function setupPermissions() {
  const allow = (url) => {
    try { return allowedOrigins().has(new URL(url).origin); } catch { return false; }
  };
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback, details) => {
    callback(ALLOWED_PERMISSIONS.has(permission) && allow(details.requestingUrl || ''));
  });
  session.defaultSession.setPermissionCheckHandler((_contents, permission, requestingOrigin) =>
    ALLOWED_PERMISSIONS.has(permission) && allow(requestingOrigin || ''));
}

async function bootstrap() {
  await tokens.load();
  await hostsStore.load();

  // The local computer: its own ts.net origin when reachable, else localhost (§11-1).
  // NARU_DESKTOP_FORCE_LOCAL is only for scripts/e2e/desktop-reconnect.mjs.
  const local = await resolveLocalUrl({ forceLocal: process.env.NARU_DESKTOP_FORCE_LOCAL === '1' });
  await hostsStore.update(LOCAL_ID, {
    url: local.url,
    localMode: local.localMode,
    tsUrl: local.info?.tsHost ? `https://${local.info.tsHost}` : null,
    tsReachable: false,
    computerId: local.info?.id || null,
    hub: Boolean(local.info?.hub),
    name: local.info?.name || hostsStore.get(LOCAL_ID).name,
    icon: local.info?.icon || null,
  });
  if (!local.localMode) await getToken(hostsStore.get(LOCAL_ID));

  currentLanguage = await loadSavedLanguage(userData, app.getPreferredSystemLanguages?.() ?? []);
  setupPermissions();
  // Before any computer's page loads, so its first settings read already carries the stamp.
  installPrefsIdentity(session.defaultSession, {
    appId: await readDeviceId(),
    appName: () => hostsStore.get(LOCAL_ID)?.name,
    allowedOrigins,
  });
  registerIpc();
  registerQuickAsk();
  buildMenu();
  await loadLook();
  const defaultIcons = {
    mac: [...(app.isPackaged ? [path.join(process.resourcesPath, 'icon.icns')] : []), path.join(__dirname, '..', 'assets', 'logo-macos.png')],
    win: path.join(__dirname, '..', 'assets', 'logo-windows.ico'),
    linux: path.join(__dirname, '..', 'assets', 'logo-macos.png'),
  };
  appIcon = new AppIconSync({
    app,
    nativeImage,
    shell,
    BrowserWindow,
    fetch: (url, options) => net.fetch(url, options),
    userData,
    execPath: process.execPath,
    // Always this computer's own server, whichever computer is on screen.
    localHost: () => hostsStore.get(LOCAL_ID),
    getToken,
    defaultIcons,
  });
  // The theme's icon kept from last time, so the window does not open with naru's own and change a moment later.
  const startIcon = await appIcon.cachedFile();

  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 720,
    minHeight: 480,
    title: 'naru',
    backgroundColor: lookBackground() || '#f6f5f1',
    // The taskbar and Alt+Tab take the window's icon. Set it from the app files, not the exe's
    // own icon: on a computer where Bitdefender holds naru.exe in place, only app.asar can be updated.
    ...(process.platform === 'win32' ? { icon: startIcon || defaultIcons.win } : {}),
    webPreferences: { preload: path.join(__dirname, 'frame-preload.cjs'), contextIsolation: true, sandbox: true },
  });
  await appIcon.wearCached();
  // Windows draws the app menu as a strip inside the window. Hide the strip but
  // keep the menu set, so Ctrl+1..9 / Ctrl+R still work (removeMenu() would drop them).
  mainWindow.setMenuBarVisibility(false);
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (matchRemoteShortcut(input) === 'return-naru' && remoteScreens?.list().length) {
      event.preventDefault();
      remoteScreens.focusLast();
    }
  });
  mainWindow.on('resize', layout);
  // The screens opened from this window go with it: the app is its main window.
  mainWindow.on('closed', () => { mainWindow = null; views.clear(); panes?.destroy(); panes = null; remoteScreens?.closeAll(); });
  panes = new BrowserPanes({
    window: () => mainWindow,
    hostView: (hostId) => views.get(hostId),
    host: (hostId) => hostsStore.get(hostId),
    getToken,
    localComputerId: () => hostsStore.get(LOCAL_ID)?.computerId || null,
    hostComputerId: (hostId) => (hostId === LOCAL_ID ? hostsStore.get(LOCAL_ID)?.computerId || null : hostId),
    shownHost: () => ({ activeHostId, covered: panelOpen || failedLoads.has(activeHostId) }),
    computerName: () => hostsStore.get(LOCAL_ID)?.name || '',
    language: () => currentLanguage,
  });
  globalThis.__naruPanes = process.env.NARU_DESKTOP_TEST === '1' ? panes : undefined;
  await mainWindow.loadFile(path.join(__dirname, 'frame.html'));
  // The frame never navigates; a file dropped on it must not replace it.
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault());

  const deviceId = await readDeviceId();
  // Only for scripts/e2e/desktop*.mjs: what the main process saw, readable from the test driver.
  if (process.env.NARU_DESKTOP_TEST === '1') {
    globalThis.__naruEvents = [];
    // scripts/e2e/desktop-lib.mjs: what the computer button would do, without a page to click.
    globalThis.__naruTest = {
      state: () => getFrameState(),
      select: (hostId, options) => selectHost(String(hostId), options),
      addAddress: (address) => addComputer(String(address)),
      menu: (hostId) => showHostMenu(String(hostId)),
      look: () => look,
    };
  }
  notifications = new DesktopNotifications({
    deviceId,
    appVersion: app.getVersion(),
    getToken,
    onEvent: (event) => globalThis.__naruEvents?.push({ ...event, at: Date.now() }),
    onOpenSession: (hostId, sessionId) => {
      if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.focus(); }
      void selectHost(hostId, { sessionId });
    },
  });
  notifications.sync(hosts());

  poller = new ComputerStatusPoller({
    getHosts: hosts,
    getToken,
    fetchJson,
    isQuiet: () => !mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible() || mainWindow.isMinimized(),
    shouldAlwaysNotify: () => failedLoads.size > 0,
    onUpdate: (snapshot) => { statusSnapshot = snapshot; globalThis.__naruStatus = snapshot; reloadRecoveredViews(snapshot); pushState(); },
  });
  poller.start();
  // M15 (deck.md §4): the Mirabox deck plugin connects here on 127.0.0.1.
  deck = new DeckLink({
    userData,
    hosts,
    hubHost,
    localHost: () => hostsStore.get(LOCAL_ID),
    getToken,
    fetchJson,
    sealFor: (name) => computerLabelFor(name, hostsStore.seals).seal,
    onOpen: openFromDeck,
    onNav: navFromDeck,
    language: () => currentLanguage,
  });
  deck.start().catch((error) => console.warn('[naru] deck link did not start', error?.message || error));
  appIcon.start();
  // The window coming to the front asks too (a theme applied on another computer shows at once).
  app.on('browser-window-focus', () => {
    void appIcon?.refresh();
    void syncLook();
    void poller?.pollAll();
  });
  startTsRecheck();
  void refreshHubFlags().then(refreshSeals).then(syncComputersFromHub);
  sealsSyncTimer = setInterval(() => { void refreshSeals(); void syncComputersFromHub(); }, SEALS_SYNC_MS);

  await selectHost(LOCAL_ID);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.focus(); }
  });
  app.whenReady().then(bootstrap).catch((error) => {
    console.error('[naru] desktop failed to start', error);
    app.quit();
  });
  // Closing the app leaves every server and running turn alone (they belong to the OS).
  app.on('will-quit', () => globalShortcut.unregisterAll());
  app.on('window-all-closed', () => {
    deck?.stop();
    poller?.stop();
    appIcon?.stop();
    clearInterval(tsRecheck);
    if (sealsSyncTimer) clearInterval(sealsSyncTimer);
    notifications?.closeAll();
    app.quit();
  });
}
