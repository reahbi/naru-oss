import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// cross-spawn: drop-in spawn with Windows .cmd/PATHEXT resolution.
import spawn from 'cross-spawn';

/**
 * naru (M13, docs/specs/browser-login.md §6.3): "naru Chrome" — the installed
 * Chrome, headed, on a profile folder of naru's own, so a login made in it (by
 * Claude or by the user through the live view) stays for the next time.
 *
 * A profile folder can be open in one browser process only, so every agent
 * "session" is a set of tabs in one persistent context per profile (the default
 * profile, `<data>/browser-profile`, is the only one Claude normally uses). Tabs
 * get short ids of our own, which the live view and `request_browser_login` use.
 *
 * Window: started minimized by default — Chrome keeps rendering and screencasting
 * there thanks to the three background flags (measured on the hub Mac, spec §12),
 * and a browser window does not jump in front of whoever sits at that computer.
 */

export const NARU_CHROME_VIEWPORT = { width: 1440, height: 900 } as const;
export const NARU_CHROME_ARGS = [
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  '--disable-background-timer-throttling',
  // Keeps session cookies (a login without "remember me") across a restart, as
  // "continue where you left off" does; measured on the hub Mac. Chrome also
  // reopens the last tabs, which launch() closes.
  '--restore-last-session',
];

import { resolveOwnerLanguage } from '@/modules/user/user-language.js';
import { tr } from '@/shared/i18n/index.js';

/** Where the browser switch lives in naru's settings (src settingsNavigation: plugins › browser). */
export const browserSettingsPlace = (lang = resolveOwnerLanguage()) => tr(lang, 'browser.settingsPlace');
export const BROWSER_SETTINGS_PLACE = 'Settings › Plugins › Browser';

/** naru-kit §4.5: what the browser tools say when they cannot run (Claude passes it on to the user). */
export const BROWSER_TEXT = {
  get disabled() {
    const lang = resolveOwnerLanguage();
    return tr(lang, 'browser.disabled', { place: browserSettingsPlace(lang) });
  },
  get playwrightMissing() {
    const lang = resolveOwnerLanguage();
    return tr(lang, 'browser.playwrightMissing', { place: browserSettingsPlace(lang) });
  },
  get browserMissing() {
    const lang = resolveOwnerLanguage();
    return tr(lang, 'browser.browserMissing', { place: browserSettingsPlace(lang) });
  },
};

export type ChromeExecutable = { path: string; kind: 'chrome' | 'edge' | 'chromium' };

type Env = Record<string, string | undefined>;
type BrowserCandidate = { path: string; kind: 'chrome' | 'edge' };

/**
 * The installed browsers naru can drive on this OS, in the order they are tried
 * (env NARU_CHROME_PATH first): Google Chrome, then Microsoft Edge (naru-kit §4.3 —
 * Windows always has Edge, and a Mac may have only it).
 */
export function browserCandidates(platform: NodeJS.Platform = process.platform, env: Env = process.env, home: string = os.homedir()): BrowserCandidate[] {
  const list: BrowserCandidate[] = [];
  if (env.NARU_CHROME_PATH) list.push({ path: env.NARU_CHROME_PATH, kind: 'chrome' });
  if (platform === 'darwin') {
    list.push({ path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', kind: 'chrome' });
    list.push({ path: path.posix.join(home, 'Applications', 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome'), kind: 'chrome' });
    list.push({ path: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', kind: 'edge' });
    list.push({ path: path.posix.join(home, 'Applications', 'Microsoft Edge.app', 'Contents', 'MacOS', 'Microsoft Edge'), kind: 'edge' });
  } else if (platform === 'win32') {
    for (const base of [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA, env.ProgramFiles, env['ProgramFiles(x86)']]) {
      if (base) list.push({ path: path.win32.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'), kind: 'chrome' });
    }
    // Edge installs per machine only, usually under Program Files (x86).
    for (const base of [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.ProgramFiles, env['ProgramFiles(x86)']]) {
      if (base) list.push({ path: path.win32.join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), kind: 'edge' });
    }
  } else {
    for (const file of ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/opt/google/chrome/chrome']) list.push({ path: file, kind: 'chrome' });
    for (const file of ['/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable', '/opt/microsoft/msedge/msedge']) list.push({ path: file, kind: 'edge' });
  }
  const seen = new Set<string>();
  return list.filter((item) => (seen.has(item.path) ? false : (seen.add(item.path), true)));
}

/** browserCandidates() as paths only. */
export function chromeCandidates(platform: NodeJS.Platform = process.platform, env: Env = process.env, home: string = os.homedir()): string[] {
  return browserCandidates(platform, env, home).map((item) => item.path);
}

/** Installed Chrome, else installed Edge, else the Chromium Playwright downloaded, else null. */
export function findChromeExecutable(playwright: any | null, options: { platform?: NodeJS.Platform; env?: Env; home?: string; exists?: (file: string) => boolean } = {}): ChromeExecutable | null {
  const exists = options.exists ?? fs.existsSync;
  for (const candidate of browserCandidates(options.platform, options.env, options.home)) {
    if (exists(candidate.path)) return { path: candidate.path, kind: candidate.kind };
  }
  try {
    const bundled = playwright?.chromium?.executablePath?.();
    if (bundled && exists(bundled)) return { path: bundled, kind: 'chromium' };
  } catch {
    /* Playwright without its browser download */
  }
  return null;
}

/** The naru data folder (`~/.cloudcli`, PORT_BASE) — or NARU_BROWSER_DATA_DIR, for test servers. */
export function browserDataRoot(env: Env = process.env): string {
  return env.NARU_BROWSER_DATA_DIR || path.join(os.homedir(), '.cloudcli');
}

/**
 * Profile name → folder. The default profile is `<data>/browser-profile`. A named
 * one keeps a readable slug plus a hash of the exact name, so two names that
 * differ only in characters the slug drops ("Work", "work!", "wörk") no longer
 * share a folder (upstream lowercased and stripped them into the same one).
 */
export function profileDirFor(profileName: string | null | undefined, root: string = browserDataRoot()): string {
  const name = String(profileName ?? '').trim();
  if (!name) return path.join(root, 'browser-profile');
  const slug = name.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'profile';
  const hash = crypto.createHash('sha256').update(name).digest('hex').slice(0, 10);
  return path.join(root, 'browser-profiles', `${slug}-${hash}`);
}

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/**
 * Chrome leaves `SingletonLock` (a symlink to "<host>-<pid>") behind when it dies
 * without closing (server killed, power loss). With the pid reused by some other
 * process, the next Chrome thinks the profile is in use and gives up. Removes the
 * lock trio when its owner is gone or on another host. Windows uses a `lockfile`
 * the OS releases with the process, so there is nothing to do there.
 */
export function clearStaleSingletonLock(profileDir: string, hostname: string = os.hostname(), alive: (pid: number) => boolean = isAlive): boolean {
  const lock = path.join(profileDir, 'SingletonLock');
  let target: string;
  try {
    target = fs.readlinkSync(lock);
  } catch {
    return false;
  }
  const match = /^(.*)-(\d+)$/.exec(target);
  const stale = !match || match[1] !== hostname || !alive(Number(match[2]));
  if (!stale) return false;
  for (const name of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) {
    try {
      fs.rmSync(path.join(profileDir, name), { force: true });
    } catch {
      /* already gone */
    }
  }
  return true;
}

/** Pids of browser main processes started on this profile folder (an earlier naru server's Chrome left running). */
export function parseProfileProcesses(lines: Array<{ pid: number; command: string }>, profileDir: string): number[] {
  const wanted = path.resolve(profileDir).toLowerCase();
  return lines
    .filter(({ command }) => {
      const lower = command.toLowerCase();
      if (lower.includes('--type=')) return false;
      const match = /--user-data-dir=(?:"([^"]+)"|(\S+))/i.exec(command);
      const dir = match ? (match[1] ?? match[2]) : null;
      return Boolean(dir && path.resolve(dir).toLowerCase() === wanted);
    })
    .map(({ pid }) => pid);
}

function run(command: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'ignore'], shell: false, windowsHide: true });
    let out = '';
    child.stdout?.on('data', (chunk) => {
      out += String(chunk);
    });
    child.on('error', () => resolve(''));
    child.on('close', () => resolve(out));
  });
}

/** Windows process names naru's browser can run as (Chrome, Edge; Playwright Chromium is chrome.exe too). */
export const WINDOWS_BROWSER_PROCESSES = ['chrome.exe', 'msedge.exe'] as const;

/** The WMI filter for those processes. */
export function windowsProcessFilter(): string {
  return WINDOWS_BROWSER_PROCESSES.map((name) => `Name='${name}'`).join(' OR ');
}

async function listProcesses(platform: NodeJS.Platform): Promise<Array<{ pid: number; command: string }>> {
  if (platform === 'win32') {
    const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `Get-CimInstance Win32_Process -Filter "${windowsProcessFilter()}" | ForEach-Object { "$($_.ProcessId)\`t$($_.CommandLine)" }`]);
    return out.split(/\r?\n/).map((line) => {
      const tab = line.indexOf('\t');
      return { pid: Number(line.slice(0, tab)), command: line.slice(tab + 1) };
    }).filter((row) => Number.isInteger(row.pid) && row.pid > 0);
  }
  const out = await run('ps', ['-ax', '-o', 'pid=,command=']);
  return out.split('\n').map((line) => {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    return match ? { pid: Number(match[1]), command: match[2] } : null;
  }).filter((row): row is { pid: number; command: string } => row !== null);
}

/** Stops a Chrome an earlier server left on this profile; true when one was found. */
export async function stopLeftoverChrome(profileDir: string, platform: NodeJS.Platform = process.platform): Promise<boolean> {
  const pids = parseProfileProcesses(await listProcesses(platform), profileDir).filter((pid) => pid !== process.pid);
  for (const pid of pids) {
    if (platform === 'win32') await run('taskkill', ['/PID', String(pid), '/T', '/F']);
    else {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        /* gone */
      }
    }
  }
  if (pids.length) await new Promise((resolve) => setTimeout(resolve, 1500));
  return pids.length > 0;
}

/**
 * The tabs `--restore-last-session` brought back belong to a server run that is
 * gone; one blank tab stays so the window (and on Windows the browser) stays open.
 */
export async function closeRestoredTabs(context: any): Promise<void> {
  const pages: any[] = context.pages();
  let keep = pages.find((page) => page.url() === 'about:blank');
  if (!keep) keep = await context.newPage();
  await Promise.all(context.pages().filter((page: any) => page !== keep).map((page: any) => page.close().catch(() => undefined)));
}

type Profile = {
  key: string;
  dir: string;
  context: any;
};

export type NaruChromeOptions = {
  loadPlaywright: () => any | null;
  root?: () => string;
  platform?: NodeJS.Platform;
  /** 'minimized' (default) or 'normal' — env NARU_CHROME_WINDOW. */
  windowState?: () => string;
};

export type ChromeTab = { id: string; page: any; profileKey: string };

/** naru (M17 §15.6): pages of the desktop app's browser pane share the tab ids, under keys like this. */
export const PANE_KEY_PREFIX = 'pane:';
export const isPaneKey = (key: string | undefined | null) => Boolean(key && key.startsWith(PANE_KEY_PREFIX));

/** The running naru Chrome: contexts per profile, tab ids, who is watching. */
export class NaruChromeRuntime {
  private readonly profiles = new Map<string, Profile>();
  private readonly launching = new Map<string, Promise<Profile>>();
  private readonly ids = new WeakMap<object, string>();
  private readonly pagesById = new Map<string, { page: any; profileKey: string }>();
  private readonly closedListeners = new Set<(profileKey: string) => void>();
  private holds = 0;
  private activeId: string | null = null;
  executable: ChromeExecutable | null = null;

  constructor(private readonly options: NaruChromeOptions) {}

  get running(): boolean {
    return this.profiles.size > 0;
  }

  /** Someone (a live viewer) needs the browser to stay open; returns the release. */
  hold(): () => void {
    this.holds += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.holds = Math.max(0, this.holds - 1);
    };
  }

  get held(): boolean {
    return this.holds > 0;
  }

  onContextClosed(listener: (profileKey: string) => void): () => void {
    this.closedListeners.add(listener);
    return () => this.closedListeners.delete(listener);
  }

  /** The context of a profile, launching Chrome on it the first time. */
  async context(profileName?: string | null): Promise<{ key: string; context: any }> {
    const dir = profileDirFor(profileName, this.options.root?.() ?? browserDataRoot());
    const key = dir;
    const existing = this.profiles.get(key);
    if (existing) return existing;
    let pending = this.launching.get(key);
    if (!pending) {
      pending = this.launch(key, dir).finally(() => this.launching.delete(key));
      this.launching.set(key, pending);
    }
    return pending;
  }

  private async launch(key: string, dir: string): Promise<Profile> {
    const playwright = this.options.loadPlaywright();
    if (!playwright) throw new Error(BROWSER_TEXT.playwrightMissing);
    const executable = findChromeExecutable(playwright, { platform: this.options.platform });
    if (!executable) throw new Error(BROWSER_TEXT.browserMissing);
    this.executable = executable;
    fs.mkdirSync(dir, { recursive: true });
    clearStaleSingletonLock(dir);
    const launchOptions = {
      executablePath: executable.path,
      headless: false,
      viewport: { ...NARU_CHROME_VIEWPORT },
      args: [...NARU_CHROME_ARGS],
      // No "controlled by automated software" bar and navigator.webdriver stays false,
      // which fewer login pages treat as a bot.
      ignoreDefaultArgs: ['--enable-automation'],
    };
    let context: any;
    try {
      context = await playwright.chromium.launchPersistentContext(dir, launchOptions);
    } catch (error) {
      // A Chrome from an earlier server run may still hold the folder: stop it once and retry.
      const stopped = await stopLeftoverChrome(dir, this.options.platform);
      clearStaleSingletonLock(dir);
      if (!stopped && !fs.existsSync(path.join(dir, 'SingletonLock'))) throw error;
      context = await playwright.chromium.launchPersistentContext(dir, launchOptions);
    }
    await closeRestoredTabs(context);
    const profile: Profile = { key, dir, context };
    this.profiles.set(key, profile);
    for (const page of context.pages()) this.register(page, key);
    context.on('page', (page: any) => this.register(page, key));
    context.on('close', () => {
      if (this.profiles.get(key) !== profile) return;
      this.profiles.delete(key);
      for (const [id, entry] of this.pagesById) if (entry.profileKey === key) this.pagesById.delete(id);
      for (const listener of this.closedListeners) listener(key);
    });
    await this.placeWindow(context).catch(() => undefined);
    console.log('[naru-chrome] started', { kind: executable.kind });
    return profile;
  }

  /** Minimizes the new window unless NARU_CHROME_WINDOW=normal. */
  private async placeWindow(context: any): Promise<void> {
    const state = this.options.windowState?.() ?? process.env.NARU_CHROME_WINDOW ?? 'minimized';
    if (state !== 'minimized') return;
    const page = context.pages()[0];
    if (!page) return;
    const cdp = await context.newCDPSession(page);
    try {
      const { windowId } = await cdp.send('Browser.getWindowForTarget');
      await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'minimized' } });
    } finally {
      await cdp.detach().catch(() => undefined);
    }
  }

  private register(page: any, profileKey: string): string {
    const known = this.ids.get(page);
    if (known) return known;
    const id = `t${crypto.randomBytes(6).toString('hex')}`;
    this.ids.set(page, id);
    this.pagesById.set(id, { page, profileKey });
    page.once?.('close', () => {
      this.pagesById.delete(id);
      if (this.activeId === id) this.activeId = null;
    });
    return id;
  }

  /** Registers a page of the desktop pane (its tab id works with page()/idOf() like any other). */
  registerPane(page: any, profileKey: string): string {
    return this.register(page, profileKey);
  }

  idOf(page: any, profileKey?: string): string {
    return this.ids.get(page) ?? this.register(page, profileKey ?? '');
  }

  page(id: string): any | null {
    const entry = this.pagesById.get(id);
    if (!entry || entry.page.isClosed?.()) return null;
    return entry.page;
  }

  /** naru Chrome's own tabs (the desktop pane's pages are not naru Chrome's and are left out). */
  tabs(): ChromeTab[] {
    return [...this.pagesById.entries()]
      .filter(([, entry]) => !entry.page.isClosed?.() && !isPaneKey(entry.profileKey))
      .map(([id, entry]) => ({ id, page: entry.page, profileKey: entry.profileKey }));
  }

  /** The tab Claude acted on last (the live view opens it when nothing else is named). */
  markActive(id: string): void {
    this.activeId = id;
  }

  get activeTabId(): string | null {
    return this.activeId && this.pagesById.has(this.activeId) ? this.activeId : null;
  }

  async close(): Promise<void> {
    const profiles = [...this.profiles.values()];
    this.profiles.clear();
    for (const [id, entry] of this.pagesById) if (!isPaneKey(entry.profileKey)) this.pagesById.delete(id);
    this.activeId = null;
    await Promise.all(profiles.map((profile) => profile.context.close().catch(() => undefined)));
    for (const profile of profiles) for (const listener of this.closedListeners) listener(profile.key);
  }

  async closeProfile(key: string): Promise<void> {
    const profile = this.profiles.get(key);
    if (!profile) return;
    this.profiles.delete(key);
    for (const [id, entry] of this.pagesById) if (entry.profileKey === key) this.pagesById.delete(id);
    await profile.context.close().catch(() => undefined);
    for (const listener of this.closedListeners) listener(key);
  }
}
