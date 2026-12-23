import { createRequire } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// cross-spawn: drop-in spawn with Windows .cmd/PATHEXT resolution.
import spawn from 'cross-spawn';

import { appConfigDb } from '@/modules/database/index.js';
import { resolveOwnerLanguage } from '@/modules/user/user-language.js';
import { tr } from '@/shared/i18n/index.js';
import { findApplicationRoot, getModuleDirectory } from '@/shared/utils.js';

import { getBrowserUseRuntime } from './browser-use-runtime.js';
import { highlightInPage, type HighlightInput } from './browser-highlight.js';
import { BROWSER_TEXT, findChromeExecutable, NARU_CHROME_VIEWPORT, NaruChromeRuntime, PANE_KEY_PREFIX } from './naru-chrome.runtime.js';
import { onPaneLinkChange, paneLinkFor, waitForPaneIdle, type PaneLink } from '@/modules/side-view/side-view.pane-link.js';

/**
 * Browser for agents. naru (M13, docs/specs/browser-login.md §6.3) changes the
 * upstream design in these ways:
 *  - the browser is "naru Chrome": the installed Chrome, headed, on one persistent
 *    profile of naru's own (naru-chrome.runtime.ts). A "session" is a set of tabs
 *    in that one context, not a browser of its own, so logins carry over;
 *  - sessions belong to the naru conversation that made them (upstream: the
 *    constant 'agent'), so the three-session limit and the list are per conversation;
 *  - the tools are not registered as a user-scope MCP server in ~/.claude.json
 *    (that put them into terminal sessions too): the naru SDK MCP
 *    server carries them (browser-use.tools.ts). An old `naru-browser` entry is
 *    removed at startup;
 *  - every page action, the agent's and the person's (panel input, the live view),
 *    runs under the same per-session lock (#1571), and a person's input also
 *    keeps the session from expiring;
 *  - naru-kit §4: Playwright is `playwright-core`, a dependency (upstream installed
 *    `playwright` with `npm install --no-save` on first use, and `npm ci` during an
 *    update removed it again). The install button only fetches Chromium now, or
 *    playwright-core itself when an install lost it. The setting defaults to on
 *    when a browser is found; a stored value is kept as it is.
 */

const require = createRequire(import.meta.url);
const MAX_SESSIONS_PER_OWNER = Number.parseInt(process.env.CLOUDCLI_BROWSER_USE_MAX_SESSIONS_PER_OWNER || '3', 10);
const SESSION_TTL_MS = Number.parseInt(process.env.CLOUDCLI_BROWSER_USE_SESSION_TTL_MS || String(30 * 60 * 1000), 10);
const BROWSER_USE_SETTINGS_KEY = 'browser_use_settings';
const BROWSER_USE_MCP_TOKEN_KEY = 'browser_use_mcp_token';
const SWEEP_INTERVAL_MS = 60_000;

type BrowserUseRuntime = ReturnType<typeof getBrowserUseRuntime>;
type BrowserUseSessionStatus = 'ready' | 'stopped' | 'unavailable';

type BrowserUseSession = {
  id: string;
  ownerId: string;
  createdBy: 'agent';
  runtime: BrowserUseRuntime;
  status: BrowserUseSessionStatus;
  url: string | null;
  title: string | null;
  screenshotDataUrl: string | null;
  createdAt: string;
  updatedAt: string;
  lastAction: string | null;
  message: string | null;
  profileName: string | null;
  viewport: {
    width: number;
    height: number;
  } | null;
  cursor: {
    x: number;
    y: number;
    actor: 'agent';
  } | null;
  /** naru: the active tab's id — what the live view and request_browser_login name. */
  tabId: string | null;
};

type PublicBrowserUseSession = Omit<BrowserUseSession, 'ownerId'>;

type RuntimeHandle = {
  profileKey: string;
  /** The tab the agent's next action goes to. */
  page: any;
  /** Every tab this session opened (popups included), in order. */
  tabIds: string[];
  /** naru (M17 §15.6): the desktop app's browser pane — the person's tabs, never closed by Claude. */
  pane?: boolean;
};

type BrowserUseSettings = {
  enabled: boolean;
};

type RuntimeReadiness = {
  playwright: any | null;
  playwrightInstalled: boolean;
  chromiumInstalled: boolean;
  chromiumExecutablePath: string | null;
  browserKind: 'chrome' | 'edge' | 'chromium' | null;
  installInProgress: boolean;
  installMessage: string | null;
};

type RuntimeProbe = Omit<RuntimeReadiness, 'installInProgress' | 'installMessage'>;

const sessions = new Map<string, BrowserUseSession>();
const handles = new Map<string, RuntimeHandle>();

const sessionLocks = new Map<string, Promise<unknown>>();

/**
 * Runs page actions for one session one at a time. Agent and panel actions share the same
 * page, so without this a Tab from the agent could move focus while the user's text is
 * being typed, and an older screenshot could overwrite a newer one.
 */
function withSessionLock<T>(sessionId: string, action: () => Promise<T>): Promise<T> {
  const previous = sessionLocks.get(sessionId) ?? Promise.resolve();
  // A desktop pane session first lets the person finish what they are doing in it (§15.4).
  const prelude = async () => {
    if (handles.get(sessionId)?.pane) await panePrelude(sessionId);
    return action();
  };
  const run = previous.then(prelude, prelude);
  const tail = run.catch(() => undefined);
  sessionLocks.set(sessionId, tail);
  void tail.then(() => {
    if (sessionLocks.get(sessionId) === tail) sessionLocks.delete(sessionId);
  });
  return run;
}
let installPromise: Promise<{ success: boolean; message: string }> | null = null;
let lastInstallMessage: string | null = null;
let runtimeProbeCache: { value: RuntimeProbe; updatedAt: number } | null = null;
let sweepTimer: NodeJS.Timeout | null = null;

/** Sessions made before the conversation had an id (the first turn); the next call from a conversation adopts them. */
const AGENT_OWNER_ID = 'agent';
/** naru's old user-scope registration (removed on startup, never written again). */
const LEGACY_MCP_SERVER_NAME = 'naru-browser';
const RUNTIME_READINESS_CACHE_TTL_MS = 30_000;
const APP_ROOT = findApplicationRoot(getModuleDirectory(import.meta.url));
/** The playwright-core version naru depends on (package.json), for the repair install. */
const PLAYWRIGHT_CORE_RANGE = (() => {
  try {
    return String(require(path.join(APP_ROOT, 'package.json')).dependencies?.['playwright-core'] || '1');
  } catch {
    return '1';
  }
})();

/** playwright-core (the dependency); `playwright` only where an older install left it alone. */
function getPlaywright(): any | null {
  for (const name of ['playwright-core', 'playwright']) {
    try {
      return require(name);
    } catch {
      /* next */
    }
  }
  return null;
}

/** playwright-core's own CLI (`install chromium`), run with this Node. */
function playwrightCli(): string | null {
  try {
    return require.resolve('playwright-core/cli.js');
  } catch {
    return null;
  }
}

const chrome = new NaruChromeRuntime({ loadPlaywright: getPlaywright });

// Chrome went away (the user closed its window, or it crashed): its sessions end.
chrome.onContextClosed((profileKey) => {
  for (const [sessionId, handle] of handles) {
    if (handle.profileKey !== profileKey) continue;
    handles.delete(sessionId);
    const session = sessions.get(sessionId);
    if (session && session.status === 'ready') {
      session.status = 'stopped';
      session.updatedAt = new Date().toISOString();
      session.lastAction = 'browser_closed';
      session.message = tr(resolveOwnerLanguage(), 'browser.windowClosed');
    }
  }
  if (!chrome.running) stopSweep();
});

/**
 * The setting from its stored JSON. A stored value is kept as it is (the owner's computers
 * all have one); only a new install without one gets the default (on when a browser is found).
 */
export function settingsFromStored(raw: string | null | undefined, browserFound: () => boolean): BrowserUseSettings {
  if (!raw) return { enabled: browserFound() };
  try {
    const parsed = JSON.parse(raw) as Partial<BrowserUseSettings>;
    return { enabled: parsed.enabled === true };
  } catch (error: any) {
    console.warn('[Browser] Failed to read settings:', error?.message || error);
    return { enabled: browserFound() };
  }
}

function readSettings(): BrowserUseSettings {
  const browserFound = () => getRuntimeReadiness().chromiumInstalled;
  try {
    return settingsFromStored(appConfigDb.get(BROWSER_USE_SETTINGS_KEY), browserFound);
  } catch (error: any) {
    console.warn('[Browser] Failed to read settings:', error?.message || error);
    return { enabled: browserFound() };
  }
}

function writeSettings(settings: BrowserUseSettings): BrowserUseSettings {
  const normalized = {
    enabled: settings.enabled === true,
  };

  appConfigDb.set(BROWSER_USE_SETTINGS_KEY, JSON.stringify(normalized));
  return normalized;
}

function getOrCreateMcpToken(): string {
  const existing = appConfigDb.get(BROWSER_USE_MCP_TOKEN_KEY);
  if (existing) {
    return existing;
  }
  const token = randomBytes(32).toString('hex');
  appConfigDb.set(BROWSER_USE_MCP_TOKEN_KEY, token);
  return token;
}

function getSetupMessage(settings: BrowserUseSettings, readiness: RuntimeReadiness): string {
  if (!settings.enabled) {
    return BROWSER_TEXT.disabled;
  }

  if (!readiness.playwrightInstalled) {
    return BROWSER_TEXT.playwrightMissing;
  }

  if (!readiness.chromiumInstalled) {
    return BROWSER_TEXT.browserMissing;
  }

  return readiness.installMessage || tr(resolveOwnerLanguage(), 'browser.notReady');
}

function probeRuntime(): RuntimeProbe {
  const playwright = getPlaywright();
  const executable = findChromeExecutable(playwright);
  return {
    playwright,
    playwrightInstalled: Boolean(playwright),
    chromiumInstalled: Boolean(executable),
    chromiumExecutablePath: executable?.path ?? null,
    browserKind: executable?.kind ?? null,
  };
}

function getRuntimeReadiness(options: { force?: boolean } = {}): RuntimeReadiness {
  const now = Date.now();
  const cachedProbe = runtimeProbeCache;
  const canUseCache = !options.force
    && !installPromise
    && cachedProbe
    && now - cachedProbe.updatedAt < RUNTIME_READINESS_CACHE_TTL_MS;
  const probe = canUseCache ? cachedProbe.value : probeRuntime();

  if (!canUseCache && !installPromise) {
    runtimeProbeCache = { value: probe, updatedAt: now };
  }

  return {
    ...probe,
    installInProgress: Boolean(installPromise),
    installMessage: lastInstallMessage,
  };
}

const INSTALL_COMMAND_TIMEOUT_MS = Number.parseInt(
  process.env.CLOUDCLI_BROWSER_USE_INSTALL_TIMEOUT_MS || String(10 * 60 * 1000),
  10,
);

function runCommand(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      // naru: the app folder, where playwright-core is a dependency (upstream: the server's cwd).
      cwd: APP_ROOT,
      env: process.env,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const output: string[] = [];
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      fn();
    };

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(() => reject(new Error(
        `${command} ${args.join(' ')} timed out after ${INSTALL_COMMAND_TIMEOUT_MS}ms.`,
      )));
    }, INSTALL_COMMAND_TIMEOUT_MS);
    timer.unref?.();

    // stdio config above guarantees the pipes exist; cross-spawn's types
    // just don't narrow them the way node's spawn overloads do.
    child.stdout?.on('data', (chunk) => output.push(String(chunk)));
    child.stderr?.on('data', (chunk) => output.push(String(chunk)));
    child.on('error', (error) => finish(() => reject(error)));
    child.on('close', (code) => finish(() => {
      if (code === 0) {
        resolve();
        return;
      }

      reject(new Error(output.join('').trim() || `${command} ${args.join(' ')} exited with code ${code}`));
    }));
  });
}

function formatInstallError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes('sudo') && message.includes('password')) {
    return tr(resolveOwnerLanguage(), 'browser.installAdminNeeded');
  }
  return message || tr(resolveOwnerLanguage(), 'browser.installFailed');
}

async function installRuntime(): Promise<{ success: boolean; message: string }> {
  if (installPromise) {
    return installPromise;
  }

  const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  runtimeProbeCache = null;
  installPromise = (async () => {
    try {
      // playwright-core ships with naru; only an install that lost it gets it again here.
      if (!getPlaywright()) {
        lastInstallMessage = tr(resolveOwnerLanguage(), 'browser.installingPlaywright');
        await runCommand(npmCommand, ['install', '--no-save', '--no-package-lock', `playwright-core@${PLAYWRIGHT_CORE_RANGE}`]);
      }

      // naru: the installed Chrome or Edge is the browser; Chromium is only the fallback.
      if (findChromeExecutable(null)) {
        lastInstallMessage = tr(resolveOwnerLanguage(), 'browser.installReadyNative');
        return { success: true, message: lastInstallMessage };
      }

      const cli = playwrightCli();
      if (!cli) throw new Error(BROWSER_TEXT.playwrightMissing);
      if (process.platform === 'linux') {
        lastInstallMessage = tr(resolveOwnerLanguage(), 'browser.installingDeps');
        await runCommand(process.execPath, [cli, 'install-deps', 'chromium']);
      }

      lastInstallMessage = tr(resolveOwnerLanguage(), 'browser.installingChromium');
      await runCommand(process.execPath, [cli, 'install', 'chromium']);

      lastInstallMessage = tr(resolveOwnerLanguage(), 'browser.installReady');
      return { success: true, message: lastInstallMessage };
    } catch (error) {
      lastInstallMessage = formatInstallError(error);
      return { success: false, message: lastInstallMessage };
    }
  })();

  try {
    return await installPromise;
  } finally {
    installPromise = null;
    runtimeProbeCache = null;
  }
}

function normalizeUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error('URL is required.');
  }

  const withProtocol = /^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;
  const parsed = new URL(withProtocol);
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Only http and https URLs are supported.');
  }

  return parsed.toString();
}

const MAX_UPLOAD_FILES = 10;
const MAX_UPLOAD_FILE_BYTES = 25 * 1024 * 1024;

/**
 * Validates file paths an agent wants to attach to a page's file input.
 * Only absolute paths to existing regular files within the size cap are accepted, and symlinks are
 * resolved so the size/type checks apply to the real target.
 */
function resolveUploadFiles(rawPaths: string[]): string[] {
  if (rawPaths.length === 0) {
    throw new Error('Provide at least one file path.');
  }
  if (rawPaths.length > MAX_UPLOAD_FILES) {
    throw new Error(`At most ${MAX_UPLOAD_FILES} files can be uploaded at once.`);
  }
  return rawPaths.map((rawPath) => {
    if (!path.isAbsolute(rawPath)) {
      throw new Error(`File path must be absolute: ${rawPath}`);
    }
    let realPath: string;
    let stat: fs.Stats;
    try {
      realPath = fs.realpathSync(rawPath);
      stat = fs.statSync(realPath);
    } catch {
      throw new Error(`File not found: ${rawPath}`);
    }
    if (!stat.isFile()) {
      throw new Error(`Not a regular file: ${rawPath}`);
    }
    if (stat.size > MAX_UPLOAD_FILE_BYTES) {
      throw new Error(`File is larger than ${MAX_UPLOAD_FILE_BYTES / (1024 * 1024)} MB: ${rawPath}`);
    }
    return realPath;
  });
}

function publicSession(session: BrowserUseSession): PublicBrowserUseSession {
  const { ownerId: _ownerId, ...publicFields } = session;
  return publicFields;
}

function ownerSessions(ownerId: string): BrowserUseSession[] {
  return [...sessions.values()].filter((session) => session.ownerId === ownerId);
}

/** Whether a conversation may use a session; a session from before it had an id becomes its own. */
export function claimSession(session: { ownerId: string }, owner: string | null | undefined): boolean {
  if (!owner || owner === AGENT_OWNER_ID) return true;
  if (session.ownerId === owner) return true;
  if (session.ownerId === AGENT_OWNER_ID) {
    session.ownerId = owner;
    return true;
  }
  return false;
}

/** Remembers a tab this session opened, and the popups it opens in turn (OAuth windows). */
function trackPage(sessionId: string, handle: RuntimeHandle, page: any): string {
  const id = chrome.idOf(page, handle.profileKey);
  if (handle.tabIds.includes(id)) return id;
  handle.tabIds.push(id);
  page.on?.('popup', (popup: any) => {
    if (handles.get(sessionId) === handle) trackPage(sessionId, handle, popup);
  });
  return id;
}

function livePages(handle: RuntimeHandle): any[] {
  return handle.tabIds.map((id) => chrome.page(id)).filter(Boolean);
}

async function closeHandle(sessionId: string): Promise<void> {
  const handle = handles.get(sessionId);
  handles.delete(sessionId);
  if (!handle) return;
  // The pane's tabs are the person's: Claude being done with them does not close them.
  if (handle.pane) return;
  await Promise.all(livePages(handle).map((page) => page.close().catch(() => undefined)));
}

/** No session left and nobody watching: quit Chrome (the profile keeps the logins). */
async function closeChromeIfIdle(): Promise<void> {
  if (!chrome.running || chrome.held) return;
  if ([...sessions.values()].some((session) => session.status === 'ready')) return;
  await chrome.close();
  stopSweep();
}

function startSweep(): void {
  if (sweepTimer) return;
  sweepTimer = setInterval(() => {
    void expireStaleSessions().catch(() => undefined);
  }, SWEEP_INTERVAL_MS);
  sweepTimer.unref?.();
}

function stopSweep(): void {
  if (sweepTimer) clearInterval(sweepTimer);
  sweepTimer = null;
}

async function expireStaleSessions(now = Date.now()): Promise<void> {
  let expired = false;
  await Promise.all([...sessions.values()].map(async (session) => {
    if (session.status !== 'ready') {
      return;
    }

    const updatedAt = Date.parse(session.updatedAt);
    if (!Number.isFinite(updatedAt) || now - updatedAt <= SESSION_TTL_MS) {
      return;
    }

    await closeHandle(session.id);
    expired = true;
    session.status = 'stopped';
    session.updatedAt = new Date(now).toISOString();
    session.lastAction = 'expire';
    session.message = tr(resolveOwnerLanguage(), 'browser.idleClosed');
  }));
  if (expired) await closeChromeIfIdle();
}

/** Caller must hold the session lock for `session.id`. */
async function navigateLocked(session: BrowserUseSession, handle: RuntimeHandle, rawUrl: string): Promise<void> {
  const url = normalizeUrl(rawUrl);
  await handle.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  session.lastAction = `navigate:${url}`;
  session.cursor = null;
}

async function captureSession(session: BrowserUseSession, page: any): Promise<void> {
  const screenshot = await page.screenshot({ type: 'jpeg', quality: 72, fullPage: false });
  session.screenshotDataUrl = `data:image/jpeg;base64,${Buffer.from(screenshot).toString('base64')}`;
  session.title = await page.title().catch(() => null);
  session.url = page.url() || session.url;
  session.viewport = page.viewportSize?.() || session.viewport;
  session.updatedAt = new Date().toISOString();
  session.tabId = chrome.idOf(page);
  chrome.markActive(session.tabId);
}

async function getActionPoint(page: any, input: { selector?: string; text?: string; x?: number; y?: number }) {
  if (typeof input.x === 'number' && typeof input.y === 'number') {
    return { x: input.x, y: input.y };
  }

  const locator = input.selector
    ? page.locator(input.selector).first()
    : input.text
      ? page.getByText(input.text, { exact: false }).first()
      : null;

  if (!locator) {
    return null;
  }

  const box = await locator.boundingBox().catch(() => null);
  if (!box) {
    return null;
  }

  return {
    x: Math.round(box.x + box.width / 2),
    y: Math.round(box.y + box.height / 2),
  };
}

/** The session that opened a tab, if any (its lock and its expiry clock cover the tab). */
function sessionOfTab(tabId: string): BrowserUseSession | null {
  for (const [sessionId, handle] of handles) {
    if (handle.tabIds.includes(tabId)) return sessions.get(sessionId) ?? null;
  }
  return null;
}

// --- naru (M17 §15.6): the desktop app's browser pane as a session ---------------------

type PaneConnection = { link: PaneLink; key: string; browser: any; context: any };
const paneConnections = new Map<string, Promise<PaneConnection>>();
const paneTargets = new WeakMap<object, string>();
/** ownerId → the pane session's id, kept across the app reconnecting (Claude keeps using the same id). */
const paneSessionOf = new Map<string, string>();

/**
 * Playwright's own consistency check about the desktop pane's CDP stream ("Duplicate target …"
 * from an app that announced a tab twice). It throws from Playwright's event loop, where no
 * caller can catch it, and would end the whole naru server mid-turn.
 */
export function isPanePlaywrightFault(error: unknown): boolean {
  const stack = String((error as Error | null)?.stack ?? '');
  const message = String((error as Error | null)?.message ?? '');
  return /^Duplicate target\b/.test(message) && /playwright-core/.test(stack);
}

let paneFaultGuard = false;
/**
 * Installed with the first pane connection: on such a fault the pane links are closed (the app
 * reconnects, Claude's call gets an error instead of a dead server). Every other uncaught error
 * still ends the process as Node would without a handler, so the service manager restarts it.
 */
function guardPaneFaults(): void {
  if (paneFaultGuard) return;
  paneFaultGuard = true;
  process.on('uncaughtException', (error) => {
    if (isPanePlaywrightFault(error)) {
      console.warn('[Browser] The side view link broke; reconnecting it:', (error as Error).message);
      for (const ownerId of paneConnections.keys()) paneLinkFor(ownerId)?.close();
      return;
    }
    console.error(error);
    process.exit(1);
  });
}

/** The pane's Playwright context for a conversation, connecting on first use; null without a pane. */
async function paneContext(ownerId: string | null | undefined): Promise<PaneConnection | null> {
  const link = paneLinkFor(ownerId);
  if (!link || !ownerId) return null;
  guardPaneFaults();
  const cached = paneConnections.get(ownerId);
  if (cached) {
    const connection = await cached.catch(() => null);
    if (connection && connection.link === link && connection.browser.isConnected()) return connection;
    if (paneConnections.get(ownerId) === cached) paneConnections.delete(ownerId);
    // The person moved to another computer's app: work goes on there, the old pane is let go.
    void connection?.browser.close().catch(() => undefined);
  }
  const pending = (async () => {
    const playwright = getPlaywright();
    if (!playwright) throw new Error(BROWSER_TEXT.playwrightMissing);
    const browser = await playwright.chromium.connectOverCDP(await link.endpoint(), { timeout: 15_000 });
    const context = browser.contexts()[0];
    if (!context) throw new Error('The side view browser has no window.');
    const key = `${PANE_KEY_PREFIX}${ownerId}`;
    for (const page of context.pages()) chrome.registerPane(page, key);
    context.on('page', (page: any) => chrome.registerPane(page, key));
    return { link, key, browser, context };
  })();
  paneConnections.set(ownerId, pending);
  pending.catch(() => paneConnections.delete(ownerId));
  return pending;
}

/** The page's CDP target id (the app names the tab the person is on by it). */
async function targetIdOf(context: any, page: any): Promise<string | null> {
  const known = paneTargets.get(page);
  if (known) return known;
  try {
    const cdp = await context.newCDPSession(page);
    const { targetInfo } = await cdp.send('Target.getTargetInfo');
    await cdp.detach().catch(() => undefined);
    if (targetInfo?.targetId) paneTargets.set(page, targetInfo.targetId);
    return targetInfo?.targetId ?? null;
  } catch {
    return null;
  }
}

/**
 * Puts the tab in front where the person sees it, not only in Claude's hands (side-view
 * §15.13: "전부 켜기" opens a tab per site, then selects the main one). The desktop app's
 * pane selects a tab on the browser-level Target.activateTarget (apps from before this
 * change too); naru Chrome brings it to front the same way.
 */
async function showTab(context: any, page: any): Promise<void> {
  const targetId = await targetIdOf(context, page);
  const browser = context.browser?.();
  if (targetId && browser?.newBrowserCDPSession) {
    try {
      const cdp = await browser.newBrowserCDPSession();
      await cdp.send('Target.activateTarget', { targetId });
      await cdp.detach().catch(() => undefined);
      return;
    } catch { /* fall back below */ }
  }
  await page.bringToFront?.().catch(() => undefined);
}

async function panePage(connection: PaneConnection): Promise<any> {
  const pages: any[] = connection.context.pages();
  const wanted = connection.link.activeTargetId;
  if (wanted) {
    for (const page of pages) if ((await targetIdOf(connection.context, page)) === wanted) return page;
  }
  return pages[pages.length - 1] ?? await connection.context.newPage();
}

/** Before each of Claude's actions in the pane: the person goes first, and Claude follows the tab they are on. */
async function panePrelude(sessionId: string): Promise<void> {
  const session = sessions.get(sessionId);
  const handle = handles.get(sessionId);
  if (!session || !handle) return;
  const waited = await waitForPaneIdle(session.ownerId);
  if (waited > 200) console.log(`[side-view pane] Claude waited ${waited}ms for the person in ${session.ownerId}`);
  const connection = await paneContext(session.ownerId).catch(() => null);
  if (!connection) {
    handles.delete(sessionId);
    session.status = 'stopped';
    session.message = tr(resolveOwnerLanguage(), 'browser.paneClosed');
    return;
  }
  for (const page of connection.context.pages()) {
    const id = chrome.registerPane(page, connection.key);
    if (!handle.tabIds.includes(id)) handle.tabIds.push(id);
  }
  handle.page = await panePage(connection);
}

/** The pane session of a conversation, made once its desktop pane is linked. */
async function paneSession(ownerId: string): Promise<BrowserUseSession | null> {
  const existing = ownerSessions(ownerId).find((session) => session.status === 'ready' && handles.get(session.id)?.pane);
  if (existing) return existing;
  const connection = await paneContext(ownerId);
  if (!connection) return null;
  const now = new Date().toISOString();
  const earlier = sessions.get(paneSessionOf.get(ownerId) ?? '');
  const session: BrowserUseSession = {
    id: earlier?.ownerId === ownerId ? earlier.id : randomUUID(),
    ownerId,
    createdBy: 'agent',
    runtime: getBrowserUseRuntime(),
    status: 'ready',
    url: null,
    title: null,
    screenshotDataUrl: null,
    createdAt: now,
    updatedAt: now,
    lastAction: 'create',
    message: `The side view browser on ${connection.link.computer || 'the desktop app'}: the same tabs the user sees and uses. localhost there is this computer's.`,
    profileName: null,
    viewport: null,
    cursor: null,
    tabId: null,
  };
  const page = await panePage(connection);
  const handle: RuntimeHandle = { profileKey: connection.key, page, tabIds: [], pane: true };
  for (const each of connection.context.pages()) handle.tabIds.push(chrome.registerPane(each, connection.key));
  sessions.set(session.id, session);
  handles.set(session.id, handle);
  paneSessionOf.set(ownerId, session.id);
  startSweep();
  await captureSession(session, page).catch(() => undefined);
  return session;
}

/** Whether this conversation's browser tools work in the desktop pane (a turn adds the tools for it). */
export function hasPaneLink(ownerId: string | null | undefined): boolean {
  return Boolean(paneLinkFor(ownerId));
}

onPaneLinkChange((ownerId, link) => {
  if (link) return;
  const pending = paneConnections.get(ownerId);
  paneConnections.delete(ownerId);
  void pending?.then((connection) => connection.browser.close().catch(() => undefined)).catch(() => undefined);
  for (const session of ownerSessions(ownerId)) {
    if (!handles.get(session.id)?.pane) continue;
    handles.delete(session.id);
    session.status = 'stopped';
    session.updatedAt = new Date().toISOString();
    session.lastAction = 'pane_closed';
    session.message = tr(resolveOwnerLanguage(), 'browser.paneClosed');
  }
});

export type ChromeTabInfo = { id: string; title: string; url: string; active: boolean };

export const browserUseService = {
  async getSettings() {
    return readSettings();
  },

  /** naru: the setting, read synchronously at turn start (the SDK tools are added only when on). */
  isEnabled() {
    return readSettings().enabled;
  },

  async updateSettings(settings: Partial<BrowserUseSettings>) {
    const current = readSettings();
    const nextSettings = {
      enabled: typeof settings.enabled === 'boolean' ? settings.enabled : current.enabled,
    };

    const next = writeSettings(nextSettings);
    if (!next.enabled && current.enabled) {
      await this.stopAllSessions();
    }
    return next;
  },

  async getStatus() {
    const settings = readSettings();
    const readiness = getRuntimeReadiness();
    const available = settings.enabled && readiness.playwrightInstalled && readiness.chromiumInstalled;

    return {
      enabled: settings.enabled,
      runtime: getBrowserUseRuntime(),
      available,
      playwrightInstalled: readiness.playwrightInstalled,
      chromiumInstalled: readiness.chromiumInstalled,
      browserKind: readiness.browserKind,
      installInProgress: readiness.installInProgress,
      sessionCount: sessions.size,
      message: available
        ? tr(resolveOwnerLanguage(), 'browser.available')
        : getSetupMessage(settings, readiness),
    };
  },

  /**
   * naru: startup cleanup. Earlier naru versions wrote a user-scope `naru-browser`
   * MCP server into every provider's config; only that entry is removed, and a
   * config without it is not rewritten.
   */
  async removeLegacyUserMcp() {
    // Imported here: the Claude runtime provider imports this module for its tools, so a
    // static import back into providers would be a cycle.
    const { providerMcpService } = await import('@/modules/providers/index.js');
    const results = await providerMcpService.removeMcpServerFromAllProviders({
      name: LEGACY_MCP_SERVER_NAME,
      scope: 'user',
    });
    const removed = results.filter((result) => result.removed).map((result) => result.provider);
    if (removed.length) console.log('[Browser] Removed the old user-scope naru-browser MCP entry', { providers: removed });
    return { name: LEGACY_MCP_SERVER_NAME, removed };
  },

  async installRuntime() {
    const result = await installRuntime();
    return {
      ...result,
      status: await this.getStatus(),
    };
  },

  async listSessions() {
    await expireStaleSessions();
    return [...sessions.values()].map(publicSession);
  },

  async createAgentSession(options?: { profileName?: string | null; ownerId?: string | null }) {
    // §15.6: with the desktop pane linked, the "browser" is that pane (one session, the person's tabs).
    if (options?.ownerId && !options.profileName && paneLinkFor(options.ownerId)) {
      const pane = await paneSession(options.ownerId);
      if (pane) return publicSession(pane);
    }
    const settings = readSettings();
    if (!settings.enabled) {
      throw new Error(BROWSER_TEXT.disabled);
    }

    await expireStaleSessions();
    const profileName = String(options?.profileName || '').trim().slice(0, 80) || null;
    const ownerId = options?.ownerId || AGENT_OWNER_ID;

    const now = new Date().toISOString();
    const session: BrowserUseSession = {
      id: randomUUID(),
      ownerId,
      createdBy: 'agent',
      runtime: getBrowserUseRuntime(),
      status: 'unavailable',
      url: null,
      title: null,
      screenshotDataUrl: null,
      createdAt: now,
      updatedAt: now,
      lastAction: 'create',
      message: null,
      profileName,
      viewport: { ...NARU_CHROME_VIEWPORT },
      cursor: null,
      tabId: null,
    };

    const activeOwnerSessions = ownerSessions(ownerId).filter((item) => item.status === 'ready');
    if (activeOwnerSessions.length >= MAX_SESSIONS_PER_OWNER) {
      throw new Error(tr(resolveOwnerLanguage(), 'browser.maxSessions', { max: MAX_SESSIONS_PER_OWNER }));
    }

    const readiness = getRuntimeReadiness();
    if (!readiness.playwrightInstalled || !readiness.chromiumInstalled || !readiness.playwright) {
      session.message = getSetupMessage(settings, readiness);
      sessions.set(session.id, session);
      return publicSession(session);
    }

    const { key: profileKey, context } = await chrome.context(profileName);
    startSweep();
    // The blank tab a fresh Chrome opens with is reused rather than left beside a new one.
    const owned = new Set([...handles.values()].flatMap((handle) => handle.tabIds));
    const spare = context.pages().find((page: any) => !owned.has(chrome.idOf(page, profileKey)) && page.url() === 'about:blank');
    const page = spare ?? await context.newPage();
    const handle: RuntimeHandle = { profileKey, page, tabIds: [] };
    trackPage(session.id, handle, page);
    session.status = 'ready';
    session.message = tr(resolveOwnerLanguage(), 'browser.sessionReady');
    sessions.set(session.id, session);
    handles.set(session.id, handle);
    await captureSession(session, page);
    return publicSession(session);
  },

  async listAgentSessions(ownerId?: string | null) {
    const settings = readSettings();
    // The pane's tabs are there to read even before Claude made a session (the person opened them),
    // and while the pane is lent it is the only browser listed: an older naru Chrome session of the
    // conversation would otherwise be picked up again and work where the person cannot see it.
    if (ownerId && paneLinkFor(ownerId)) {
      const pane = await paneSession(ownerId).catch(() => null);
      if (pane) return [publicSession(pane)];
    }
    if (!settings.enabled) {
      return ownerId ? ownerSessions(ownerId).filter((session) => handles.get(session.id)?.pane).map(publicSession) : [];
    }
    await expireStaleSessions();
    return [...sessions.values()]
      .filter((session) => !ownerId || session.ownerId === ownerId || session.ownerId === AGENT_OWNER_ID)
      .map(publicSession);
  },

  async getAgentSession(sessionId: string) {
    // A pane session the app dropped comes back under the same id once the app links again.
    const dropped = sessions.get(sessionId);
    if (dropped && dropped.status !== 'ready' && paneSessionOf.get(dropped.ownerId) === sessionId && paneLinkFor(dropped.ownerId)) {
      await paneSession(dropped.ownerId).catch(() => null);
    }
    const settings = readSettings();
    if (!settings.enabled && !handles.get(sessionId)?.pane) {
      throw new Error(BROWSER_TEXT.disabled);
    }
    const session = sessions.get(sessionId);
    if (!session) {
      throw new Error(tr(resolveOwnerLanguage(), 'browser.sessionNotFound'));
    }
    return session;
  },

  /** naru: a conversation may only drive its own sessions (the SDK tools check before each call). */
  assertOwner(sessionId: string, ownerId: string | null | undefined) {
    const session = sessions.get(sessionId);
    if (!session || !claimSession(session, ownerId)) {
      throw new Error(tr(resolveOwnerLanguage(), 'browser.sessionNotFound'));
    }
  },

  async agentNavigate(sessionId: string, rawUrl: string) {
    return withSessionLock(sessionId, async () => {
      await this.getAgentSession(sessionId);
      await expireStaleSessions();

      const session = sessions.get(sessionId);
      if (!session) {
        throw new Error(tr(resolveOwnerLanguage(), 'browser.sessionNotFound'));
      }

      if (session.status !== 'ready') {
        throw new Error(session.message || tr(resolveOwnerLanguage(), 'browser.sessionUnavailable'));
      }

      const handle = handles.get(sessionId);
      if (!handle?.page) {
        throw new Error('Browser runtime handle is not available.');
      }

      await navigateLocked(session, handle, rawUrl);
      await captureSession(session, handle.page);
      return publicSession(session);
    });
  },

  async agentSnapshot(sessionId: string) {
    return withSessionLock(sessionId, async () => {
      const session = await this.getAgentSession(sessionId);
      const handle = handles.get(sessionId);
      if (!handle?.page) {
        throw new Error('Browser runtime handle is not available.');
      }
      await captureSession(session, handle.page);
      const text = await handle.page.locator('body').innerText({ timeout: 5_000 }).catch(() => '');
      return {
        session: publicSession(session),
        text: text.slice(0, 30_000),
      };
    });
  },

  async agentClick(sessionId: string, input: { selector?: string; text?: string; x?: number; y?: number }) {
    return withSessionLock(sessionId, async () => {
      const session = await this.getAgentSession(sessionId);
      const handle = handles.get(sessionId);
      if (!handle?.page) {
        throw new Error('Browser runtime handle is not available.');
      }
      const point = await getActionPoint(handle.page, input);

      if (input.selector) {
        await handle.page.locator(input.selector).first().click({ timeout: 10_000 });
      } else if (input.text) {
        await handle.page.getByText(input.text, { exact: false }).first().click({ timeout: 10_000 });
      } else if (typeof input.x === 'number' && typeof input.y === 'number') {
        await handle.page.mouse.click(input.x, input.y);
      } else {
        throw new Error('Provide selector, text, or x/y coordinates.');
      }

      session.lastAction = 'click';
      session.cursor = point ? { ...point, actor: 'agent' } : null;
      await captureSession(session, handle.page);
      return publicSession(session);
    });
  },

  async agentType(sessionId: string, input: { selector?: string; text: string; submit?: boolean }) {
    return withSessionLock(sessionId, async () => {
      const session = await this.getAgentSession(sessionId);
      const handle = handles.get(sessionId);
      if (!handle?.page) {
        throw new Error('Browser runtime handle is not available.');
      }

      if (input.selector) {
        await handle.page.locator(input.selector).first().fill(input.text, { timeout: 10_000 });
        session.cursor = await getActionPoint(handle.page, input).then((point) => (
          point ? { ...point, actor: 'agent' as const } : null
        ));
      } else {
        await handle.page.keyboard.type(input.text);
      }
      if (input.submit) {
        await handle.page.keyboard.press('Enter');
      }

      session.lastAction = 'type';
      await captureSession(session, handle.page);
      return publicSession(session);
    });
  },

  async agentFillForm(sessionId: string, fields: Array<{ selector: string; value: string }>) {
    return withSessionLock(sessionId, async () => {
      const session = await this.getAgentSession(sessionId);
      const handle = handles.get(sessionId);
      if (!handle?.page) {
        throw new Error('Browser runtime handle is not available.');
      }
      for (const field of fields) {
        await handle.page.locator(field.selector).first().fill(field.value, { timeout: 10_000 });
      }
      session.lastAction = 'fill_form';
      if (fields[0]) {
        session.cursor = await getActionPoint(handle.page, { selector: fields[0].selector }).then((point) => (
          point ? { ...point, actor: 'agent' as const } : null
        ));
      }
      await captureSession(session, handle.page);
      return publicSession(session);
    });
  },

  /** naru (M17 §15.4): back, forward or reload, as the browser's own buttons do. */
  async agentHistory(sessionId: string, action: 'back' | 'forward' | 'reload') {
    return withSessionLock(sessionId, async () => {
      const session = await this.getAgentSession(sessionId);
      const handle = handles.get(sessionId);
      if (!handle?.page) {
        throw new Error('Browser runtime handle is not available.');
      }
      const options = { waitUntil: 'domcontentloaded', timeout: 30_000 };
      if (action === 'back') await handle.page.goBack(options);
      else if (action === 'forward') await handle.page.goForward(options);
      else await handle.page.reload(options);
      session.lastAction = `history:${action}`;
      session.cursor = null;
      await captureSession(session, handle.page);
      return publicSession(session);
    });
  },

  /**
   * naru (M17 §15.4): one element in detail — what a side-view memo points at (its selector)
   * and what a fix needs: attributes, the box, the computed styles that matter, the HTML.
   */
  async agentInspect(sessionId: string, input: { selector?: string; text?: string }) {
    return withSessionLock(sessionId, async () => {
      await this.getAgentSession(sessionId);
      const handle = handles.get(sessionId);
      if (!handle?.page) {
        throw new Error('Browser runtime handle is not available.');
      }
      const locator = input.selector
        ? handle.page.locator(input.selector)
        : input.text
          ? handle.page.getByText(input.text, { exact: false })
          : null;
      if (!locator) throw new Error('Give a selector or text.');
      const count = await locator.count();
      if (!count) throw new Error('No element matches.');
      // Runs in the page (the server has no DOM types).
      const detail = await locator.first().evaluate((element: any) => {
        const style = (globalThis as any).getComputedStyle(element);
        const keys = ['display', 'position', 'color', 'background-color', 'font-family', 'font-size', 'font-weight', 'line-height', 'letter-spacing', 'text-align',
          'margin', 'padding', 'border', 'border-radius', 'width', 'height', 'gap', 'opacity', 'box-shadow'];
        const box = element.getBoundingClientRect();
        const secret = element.matches('input[type=password]');
        return {
          tag: element.tagName.toLowerCase(),
          attributes: Object.fromEntries([...element.attributes].map((attr: any) => [attr.name, secret && attr.name === 'value' ? '•••' : attr.value.slice(0, 300)])),
          text: secret ? '' : (element.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 300),
          box: { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) },
          styles: Object.fromEntries(keys.map((key) => [key, style.getPropertyValue(key)])),
          html: secret ? '' : element.outerHTML.slice(0, 2000),
        };
      });
      return { matches: count, ...detail };
    });
  },

  /**
   * naru: visually guides the user on the live side-view / Chrome page with a non-blocking
   * pulsing ring and optional label (or clears existing guide highlights).
   */
  async agentHighlight(sessionId: string, input: HighlightInput) {
    return withSessionLock(sessionId, async () => {
      const session = await this.getAgentSession(sessionId);
      const handle = handles.get(sessionId);
      if (!handle?.page) {
        throw new Error('Browser runtime handle is not available.');
      }
      const result = await highlightInPage(handle.page, input);
      session.lastAction = result.cleared && !result.target ? 'highlight:clear' : 'highlight';
      session.cursor = result.target
        ? {
          x: Math.round(result.target.rect.x + result.target.rect.width / 2),
          y: Math.round(result.target.rect.y + result.target.rect.height / 2),
          actor: 'agent',
        }
        : null;
      await captureSession(session, handle.page);
      return {
        session: publicSession(session),
        ...result,
      };
    });
  },

  async agentPressKey(sessionId: string, key: string) {
    return withSessionLock(sessionId, async () => {
      const session = await this.getAgentSession(sessionId);
      const handle = handles.get(sessionId);
      if (!handle?.page) {
        throw new Error('Browser runtime handle is not available.');
      }
      await handle.page.keyboard.press(key);
      session.lastAction = `press_key:${key}`;
      await captureSession(session, handle.page);
      return publicSession(session);
    });
  },

  async agentSelectOption(sessionId: string, selector: string, values: string[]) {
    return withSessionLock(sessionId, async () => {
      const session = await this.getAgentSession(sessionId);
      const handle = handles.get(sessionId);
      if (!handle?.page) {
        throw new Error('Browser runtime handle is not available.');
      }
      await handle.page.locator(selector).first().selectOption(values, { timeout: 10_000 });
      session.lastAction = 'select_option';
      session.cursor = await getActionPoint(handle.page, { selector }).then((point) => (
        point ? { ...point, actor: 'agent' as const } : null
      ));
      await captureSession(session, handle.page);
      return publicSession(session);
    });
  },

  async agentUploadFiles(sessionId: string, input: { selector?: string; paths: string[] }) {
    // Validate the files first so bad input fails fast, before taking the session lock.
    const files = resolveUploadFiles(input.paths);
    return withSessionLock(sessionId, async () => {
      const session = await this.getAgentSession(sessionId);
      const handle = handles.get(sessionId);
      if (!handle?.page) {
        throw new Error('Browser runtime handle is not available.');
      }
      const selector = input.selector || 'input[type="file"]';
      // setInputFiles works on hidden inputs too, which is how most upload widgets are built.
      await handle.page.locator(selector).first().setInputFiles(files, { timeout: 10_000 });
      session.lastAction = `upload_files:${files.length}`;
      await captureSession(session, handle.page);
      return { session: publicSession(session), uploaded: files.map((file) => path.basename(file)) };
    });
  },

  async agentWaitFor(sessionId: string, input: { text?: string; url?: string; timeoutMs?: number }) {
    return withSessionLock(sessionId, async () => {
      const session = await this.getAgentSession(sessionId);
      const handle = handles.get(sessionId);
      if (!handle?.page) {
        throw new Error('Browser runtime handle is not available.');
      }
      const timeout = Math.max(250, Math.min(input.timeoutMs || 5_000, 30_000));
      if (input.text) {
        await handle.page.getByText(input.text, { exact: false }).first().waitFor({ timeout });
      } else if (input.url) {
        await handle.page.waitForURL(input.url, { timeout });
      } else {
        await handle.page.waitForTimeout(timeout);
      }
      session.lastAction = 'wait_for';
      await captureSession(session, handle.page);
      return publicSession(session);
    });
  },

  /** naru: the tabs are this session's own (one Chrome is shared, so other conversations' tabs are not listed). */
  async agentTabs(sessionId: string, input: { action?: 'list' | 'new' | 'select' | 'close'; index?: number; url?: string }) {
    return withSessionLock(sessionId, async () => {
      const session = await this.getAgentSession(sessionId);
      const handle = handles.get(sessionId);
      if (!handle?.page) {
        throw new Error('Browser runtime handle is not available.');
      }
      const context = handle.pane ? (await paneContext(session.ownerId))?.context : (await chrome.context(session.profileName)).context;
      if (!context) throw new Error('The side view browser is gone.');
      const action = input.action || 'list';
      if (action === 'new') {
        const page = await context.newPage();
        trackPage(sessionId, handle, page);
        handle.page = page;
        if (input.url) {
          // Not agentNavigate: it would wait on the session lock this call already holds.
          await navigateLocked(session, handle, input.url);
        }
      } else if (action === 'select') {
        const page = livePages(handle)[input.index || 0];
        if (!page) {
          throw new Error('Tab not found.');
        }
        handle.page = page;
        await showTab(context, page);
      } else if (action === 'close') {
        const pages = livePages(handle);
        const page = pages[input.index ?? pages.indexOf(handle.page)];
        if (!page) {
          throw new Error('Tab not found.');
        }
        await page.close();
        handle.page = livePages(handle)[0] || await context.newPage();
        trackPage(sessionId, handle, handle.page);
      }
      await captureSession(session, handle.page);
      return {
        session: publicSession(session),
        tabs: livePages(handle).map((page: any, index: number) => ({
          index,
          id: chrome.idOf(page),
          url: page.url(),
          active: page === handle.page,
        })),
      };
    });
  },

  /** Lets the signed-in user drive an agent-owned session (e.g. to complete a login the agent must not handle). */
  async userInput(
    sessionId: string,
    input: { type: 'click'; x: number; y: number } | { type: 'text'; text: string } | { type: 'key'; key: string },
  ) {
    return withSessionLock(sessionId, async () => {
      const session = sessions.get(sessionId);
      if (!session) {
        throw new Error(tr(resolveOwnerLanguage(), 'browser.sessionNotFound'));
      }
      if (session.status !== 'ready') {
        throw new Error(session.message || tr(resolveOwnerLanguage(), 'browser.sessionUnavailable'));
      }
      const handle = handles.get(sessionId);
      if (!handle?.page) {
        throw new Error('Browser runtime handle is not available.');
      }

      if (input.type === 'click') {
        await handle.page.mouse.click(input.x, input.y);
      } else if (input.type === 'text') {
        await handle.page.keyboard.type(input.text);
      } else {
        await handle.page.keyboard.press(input.key);
      }

      session.lastAction = `user_${input.type}`;
      session.cursor = null;
      await captureSession(session, handle.page);
      return publicSession(session);
    });
  },

  // --- naru Chrome for the live view (server/modules/browser-live/chrome.adapter.ts) ---

  /** Whether naru Chrome is open on this computer right now. */
  isChromeRunning() {
    return chrome.running;
  },

  /** Every open naru Chrome tab; `active` is the one Claude used last. */
  async chromeTabs(): Promise<ChromeTabInfo[]> {
    const active = chrome.activeTabId;
    const tabs = chrome.tabs();
    const list = await Promise.all(tabs.map(async (tab) => ({
      id: tab.id,
      title: await tab.page.title().catch(() => ''),
      url: tab.page.url(),
      active: tab.id === active,
    })));
    if (!list.some((tab) => tab.active) && list.length) list[list.length - 1].active = true;
    return list;
  },

  chromePage(tabId: string): any | null {
    return chrome.page(tabId);
  },

  /**
   * Runs a person's input on a tab under the lock of the session that owns it (so it
   * never interleaves with Claude's actions there), and keeps that session alive.
   */
  async withChromeTab<T>(tabId: string, action: (page: any) => Promise<T>): Promise<T> {
    const owner = sessionOfTab(tabId);
    return withSessionLock(owner?.id ?? `tab:${tabId}`, async () => {
      const page = chrome.page(tabId);
      if (!page) throw new Error('tab_gone');
      const result = await action(page);
      if (owner && owner.status === 'ready') {
        owner.updatedAt = new Date().toISOString();
        owner.lastAction = 'user_input';
      }
      return result;
    });
  },

  /**
   * naru (M17, side-view.md): the open tabs of the sessions this conversation owns
   * (exactly; unowned sessions are not included), for the side view's tab list.
   */
  /** naru (M17 §15.6): a session working in the desktop app's browser pane. */
  isPaneSession(sessionId: string): boolean {
    return Boolean(handles.get(sessionId)?.pane);
  },

  ownedChromeTabs(ownerId: string): Array<{ sessionId: string; tabIds: string[]; activeTabId: string | null }> {
    return [...sessions.values()]
      // The desktop pane's tabs are shown by the app itself, not as live naru Chrome frames.
      .filter((session) => session.ownerId === ownerId && session.status === 'ready' && !handles.get(session.id)?.pane)
      .map((session) => ({
        sessionId: session.id,
        tabIds: (handles.get(session.id)?.tabIds ?? []).filter((id) => chrome.page(id)),
        activeTabId: session.tabId,
      }));
  },

  /**
   * naru (M17, side-view.md): the side view's address bar — open an address, go back
   * or reload, under the owning session's lock (and keeping it alive, like input).
   * A bare `localhost:5173` or `127.0.0.1:3000` means http on this computer.
   */
  async navigateTab(tabId: string, action: { url?: string | null; back?: boolean; reload?: boolean }) {
    return this.withChromeTab(tabId, async (page) => {
      if (action.back) await page.goBack({ waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => null);
      else if (action.reload) await page.reload({ waitUntil: 'domcontentloaded', timeout: 30_000 });
      else if (action.url) {
        const raw = action.url.trim();
        const local = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])(:\d+)?(\/|$)/i.test(raw);
        const url = local ? `http://${raw}` : normalizeUrl(raw);
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      }
      return { url: page.url(), title: await page.title().catch(() => '') };
    });
  },

  /** A live viewer keeps naru Chrome open while it watches; call the result when it stops. */
  holdChrome(): () => void {
    const release = chrome.hold();
    return () => {
      release();
      void closeChromeIfIdle();
    };
  },

  async stopSession(sessionId: string) {
    const session = sessions.get(sessionId);
    if (!session) {
      return { stopped: false };
    }

    await closeHandle(sessionId);

    session.status = 'stopped';
    session.updatedAt = new Date().toISOString();
    session.lastAction = 'stop';
    session.message = 'Browser session stopped. Create a new session to continue browsing.';
    await closeChromeIfIdle();
    return { stopped: true, session: publicSession(session) };
  },

  async deleteSession(sessionId: string) {
    const session = sessions.get(sessionId);
    if (!session) {
      return { deleted: false };
    }

    await closeHandle(sessionId);
    sessions.delete(sessionId);
    await closeChromeIfIdle();
    return { deleted: true, sessionId };
  },

  async agentStopSession(sessionId: string) {
    await this.getAgentSession(sessionId);
    return this.stopSession(sessionId);
  },

  async stopAllSessions() {
    await Promise.all([...sessions.keys()].map(async (sessionId) => {
      await closeHandle(sessionId);
      const session = sessions.get(sessionId);
      if (session) {
        session.status = 'stopped';
        session.updatedAt = new Date().toISOString();
        session.lastAction = 'shutdown';
        session.message = 'Browser session stopped during server shutdown.';
      }
    }));
    await chrome.close();
    stopSweep();
  },
};

process.once('beforeExit', () => {
  void browserUseService.stopAllSessions();
});
