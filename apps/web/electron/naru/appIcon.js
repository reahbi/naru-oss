// naru (docs/specs/theming.md §5.4, P4): the theme's app icon on this computer's desktop,
// without touching the installed app's files (no re-signing, no rcedit — see
// scripts/naru-desktop-icon.mjs for why that is not a user feature).
//
//   running app   macOS app.dock.setIcon · Windows BrowserWindow.setIcon
//   closed app    macOS Finder custom icon on the .app bundle (NSWorkspace setIcon via osascript)
//                 Windows the icon of every naru shortcut (desktop, Start menu, pinned taskbar)
//
// The icon comes from this computer's own naru server (GET /api/theme/app-icon →
// { version }); version null means "naru's own icon": everything goes back exactly
// as it was, from what theme-icon.json remembered.
//
// No `electron` import here: main.js hands the Electron pieces in, so the plan
// (planIconChange) and the Finder helpers run under plain node for the tests.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

// 2026-12-01 (measured): at 30 minutes the icon of a theme applied on another device arrived far too late. It is a light request to this computer's
// own server, so every 3 minutes.
export const ICON_REFRESH_MS = 3 * 60 * 1000;
const VERSION_RE = /^[A-Za-z0-9._-]{1,80}$/;
const THEME_ICO_RE = /^theme-icon-[A-Za-z0-9._-]+\.ico$/i;
/** What each platform downloads for a version. */
const FILES = {
  darwin: { name: 'mac-1024.png', ext: 'png' },
  win32: { name: 'win.ico', ext: 'ico' },
  linux: { name: 'png-256.png', ext: 'png' },
};
const fileFor = (platform) => FILES[platform] || FILES.linux;

// ── state ────────────────────────────────────────────────────────────────
export function emptyState() {
  return { version: null, mac: { finderApplied: false }, win: { shortcuts: [] } };
}

export function normalizeState(raw) {
  const state = emptyState();
  if (!raw || typeof raw !== 'object') return state;
  if (typeof raw.version === 'string' && VERSION_RE.test(raw.version)) state.version = raw.version;
  state.mac.finderApplied = raw.mac?.finderApplied === true;
  if (Array.isArray(raw.win?.shortcuts)) {
    state.win.shortcuts = raw.win.shortcuts
      .filter((s) => s && typeof s.path === 'string')
      .map((s) => ({
        path: s.path,
        originalIcon: typeof s.originalIcon === 'string' ? s.originalIcon : '',
        originalIndex: Number.isInteger(s.originalIndex) ? s.originalIndex : 0,
      }));
  }
  return state;
}

/** One of our own .ico files (theme-icon-<version>.ico), wherever it sits. */
export function isThemeIcon(iconPath) {
  return typeof iconPath === 'string' && THEME_ICO_RE.test(path.win32.basename(iconPath));
}

const winKey = (p) => path.win32.normalize(String(p || '')).toLowerCase();

/** The .app bundle around an executable path, or null (dev runs from node_modules/electron's app, also an .app — main.js only asks when packaged). */
export function bundlePathFromExec(execPath) {
  const match = /^(.*?\.app)(?:\/|$)/.exec(String(execPath || ''));
  return match ? match[1] : null;
}

// ── the plan (pure) ──────────────────────────────────────────────────────
/**
 * What to do to go from `state` to what the server says.
 *
 * remote: { ok: false } when the server could not be read (off, older → 404, signed out),
 *         else { ok: true, version: string | null }.
 * env:    { platform, packaged, runtimeVersion (what this process has set, null = default),
 *           mac: { bundleHasCustomIcon }, win: { shortcuts: [{ path, icon, iconIndex }], iconPath(version) } }
 *         `win.shortcuts` are the .lnk files that open this naru, as they are now.
 *
 * Returns { actions, state }: `state` is what to save once every action worked
 * (applyIconPlan corrects it for the ones that did not).
 */
export function planIconChange(rawState, remote, env) {
  const state = normalizeState(rawState);
  const runtimeVersion = env.runtimeVersion ?? null;
  if (!remote || remote.ok !== true || (remote.version !== null && !VERSION_RE.test(String(remote.version)))) {
    // Keep whatever is applied. A fresh process still wears the cached theme icon while running.
    const actions = state.version && runtimeVersion !== state.version ? [{ type: 'runtime', version: state.version }] : [];
    return { actions, state };
  }
  const target = remote.version;
  const actions = [];
  const next = { version: target, mac: { finderApplied: false }, win: { shortcuts: [] } };
  if (runtimeVersion !== target) actions.push({ type: 'runtime', version: target });

  if (env.platform === 'darwin' && env.packaged) {
    const present = env.mac?.bundleHasCustomIcon === true;
    if (target) {
      if (state.version !== target || !state.mac.finderApplied || !present) actions.push({ type: 'mac-apply', version: target });
      next.mac.finderApplied = true;
    } else if (state.mac.finderApplied && present) {
      actions.push({ type: 'mac-remove' });
    }
  }

  if (env.platform === 'win32' && env.packaged) {
    const known = new Map(state.win.shortcuts.map((s) => [winKey(s.path), s]));
    const desired = target ? env.win.iconPath(target) : null;
    let touched = false;
    for (const sc of env.win?.shortcuts || []) {
      const prev = known.get(winKey(sc.path));
      const ours = isThemeIcon(sc.icon);
      // Someone else set this shortcut's icon since (a reinstall, the user): that is its original now.
      const original = prev && ours
        ? { icon: prev.originalIcon, index: prev.originalIndex }
        : ours
          ? { icon: '', index: 0 } // ours but forgotten: back to the program's own icon
          : { icon: sc.icon || '', index: Number.isInteger(sc.iconIndex) ? sc.iconIndex : 0 };
      if (desired) {
        if (winKey(sc.icon) !== winKey(desired) || sc.iconIndex !== 0) {
          actions.push({ type: 'win-set', path: sc.path, icon: desired, wasOurs: ours });
          touched = true;
        }
        next.win.shortcuts.push({ path: sc.path, originalIcon: original.icon, originalIndex: original.index });
      } else if (ours) {
        actions.push({ type: 'win-restore', path: sc.path, icon: original.icon, iconIndex: original.index });
        touched = true;
      }
    }
    if (touched) actions.push({ type: 'win-refresh' });
  }

  // The file first, and only when something will wear it.
  if (target && actions.some((a) => a.type === 'runtime' || a.type === 'mac-apply' || a.type === 'win-set')) {
    actions.unshift({ type: 'fetch', version: target });
  }
  if (target !== state.version) actions.push({ type: 'cleanup', keep: target });
  return { actions, state: next };
}

// ── macOS Finder custom icon (plain node + osascript, no native module) ──
const ICON_FILE = 'Icon\r';
const HAS_CUSTOM_ICON = 0x04; // kHasCustomIcon 0x0400: high byte of fdFlags, FinderInfo byte 8

async function readFinderInfo(target) {
  try {
    const { stdout } = await run('xattr', ['-px', 'com.apple.FinderInfo', target]);
    const bytes = Buffer.from(stdout.replace(/\s+/g, ''), 'hex');
    return bytes.length === 32 ? bytes : null;
  } catch {
    return null; // no FinderInfo at all
  }
}

/** True when the bundle carries a Finder custom icon (the Icon\r file and the FinderInfo flag). */
export async function macBundleHasCustomIcon(bundle) {
  const file = await fs.stat(path.join(bundle, ICON_FILE)).then(() => true, () => false);
  if (!file) return false;
  const info = await readFinderInfo(bundle);
  return Boolean(info && info[8] & HAS_CUSTOM_ICON);
}

const SET_ICON_JXA = `
ObjC.import('AppKit');
function run(argv) {
  const image = $.NSImage.alloc.initWithContentsOfFile(argv[0]);
  if (!image || image.isNil()) return 'no-image';
  return $.NSWorkspace.sharedWorkspace.setIconForFileOptions(image, argv[1], 0) ? 'ok' : 'failed';
}`;

/** Gives the bundle a Finder custom icon. The bundle's own files and signature stay as they are. */
export async function macApplyFinderIcon(bundle, pngPath) {
  const { stdout } = await run('osascript', ['-l', 'JavaScript', '-e', SET_ICON_JXA, pngPath, bundle], { timeout: 30_000 });
  if (stdout.trim() !== 'ok') throw new Error(`setIcon: ${stdout.trim() || 'no answer'}`);
}

/**
 * Takes the Finder custom icon off by hand (JXA cannot pass nil to setIcon): the Icon\r
 * file, the flag in FinderInfo (the whole attribute when nothing else is left in it), then
 * a touch so Finder and the Dock look again.
 */
export async function macRemoveFinderIcon(bundle) {
  await fs.rm(path.join(bundle, ICON_FILE), { force: true });
  const info = await readFinderInfo(bundle);
  if (info) {
    info[8] &= ~HAS_CUSTOM_ICON;
    if (info.every((b) => b === 0)) await run('xattr', ['-d', 'com.apple.FinderInfo', bundle]).catch(() => null);
    else await run('xattr', ['-wx', 'com.apple.FinderInfo', info.toString('hex'), bundle]);
  }
  const now = new Date();
  await fs.utimes(bundle, now, now);
}

// ── Windows shortcuts ────────────────────────────────────────────────────
/** Folders where a naru shortcut may sit: desktop, Start menu (user and all users), pinned taskbar. */
export function windowsShortcutDirs({ desktop, env = process.env } = {}) {
  const dirs = [];
  const add = (...parts) => { if (parts.every(Boolean)) dirs.push(path.win32.join(...parts)); };
  add(desktop);
  add(env.PUBLIC, 'Desktop');
  add(env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs');
  add(env.ProgramData || env.PROGRAMDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs');
  add(env.APPDATA, 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned', 'TaskBar');
  return [...new Set(dirs)];
}

async function listLinks(dir, depth = 2) {
  let entries;
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isFile() && entry.name.toLowerCase().endsWith('.lnk')) out.push(full);
    else if (entry.isDirectory() && depth > 1) out.push(...(await listLinks(full, depth - 1)));
  }
  return out;
}

/** The .lnk files that open `execPath`, with their icon as it is now. */
export async function findNaruShortcuts({ shell, execPath, dirs }) {
  const target = winKey(execPath);
  const found = [];
  for (const dir of dirs) {
    for (const file of await listLinks(dir)) {
      let link;
      try { link = shell.readShortcutLink(file); } catch { continue; }
      if (winKey(link?.target) !== target) continue;
      found.push({ path: file, icon: link.icon || '', iconIndex: Number.isInteger(link.iconIndex) ? link.iconIndex : 0 });
    }
  }
  return found;
}

// ── running it ───────────────────────────────────────────────────────────
async function writeAtomic(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, data);
  await fs.rename(tmp, file);
}

function looksLike(ext, bytes) {
  if (ext === 'png') return bytes.length > 8 && bytes.readUInt32BE(0) === 0x89504e47;
  if (ext === 'ico') return bytes.length > 6 && bytes.readUInt32LE(0) === 0x00010000;
  return false;
}

/**
 * Keeps this computer's app icon in step with its theme. `deps` are the Electron
 * pieces: { app, nativeImage, shell, BrowserWindow, fetch (net.fetch), userData,
 * localHost(), getToken(host), defaultIcons: { mac: [paths…], win: path } }.
 */
export class AppIconSync {
  constructor(deps) {
    this.deps = deps;
    this.platform = deps.platform || process.platform;
    this.stateFile = path.join(deps.userData, 'theme-icon.json');
    this.cacheDir = path.join(deps.userData, 'theme-icon');
    this.winIconDir = path.join(deps.env?.LOCALAPPDATA || process.env.LOCALAPPDATA || deps.userData, 'naru');
    this.runtimeVersion = null;
    this.running = null;
    this.again = false;
    this.timer = null;
  }

  start() {
    void this.refresh();
    this.timer = setInterval(() => void this.refresh(), ICON_REFRESH_MS);
  }

  stop() {
    clearInterval(this.timer);
  }

  /** One refresh at a time; a request that comes in meanwhile runs once more after it. */
  refresh() {
    if (this.running) { this.again = true; return this.running; }
    this.running = this.runOnce()
      .catch((error) => console.warn('[naru] theme icon', error?.message || error))
      .finally(() => {
        this.running = null;
        if (this.again) { this.again = false; void this.refresh(); }
      });
    return this.running;
  }

  /** The theme icon this computer wore last time (downloaded before), or null for naru's own. */
  async cachedFile() {
    const state = await this.readState();
    if (!state.version) return null;
    const file = this.cachePath(state.version);
    return (await fs.stat(file).then((s) => s.size > 0, () => false)) ? file : null;
  }

  /**
   * 2026-12-06: wear that icon at once on start (the dock on macOS, the window on Windows),
   * instead of naru's own until this computer's server has answered (up to 15 s, or never
   * when it is off). The next refresh corrects it if the theme changed meanwhile.
   */
  async wearCached() {
    const file = await this.cachedFile();
    if (!file) return;
    this.setRuntimeIcon(file);
    this.runtimeVersion = (await this.readState()).version;
  }

  async readState() {
    try { return normalizeState(JSON.parse(await fs.readFile(this.stateFile, 'utf8'))); } catch { return emptyState(); }
  }

  async fetchRemote() {
    const host = this.deps.localHost();
    if (!host?.url) return { ok: false };
    const token = await this.deps.getToken(host).catch(() => null);
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    try {
      const response = await this.fetchWithTimeout(`${host.url}/api/theme/app-icon`, headers);
      if (!response.ok) return { ok: false }; // 404: a server from before P4 · 401: not signed in yet
      const body = await response.json();
      if (!body || !('version' in body)) return { ok: false };
      return { ok: true, version: body.version ?? null, base: host.url, headers };
    } catch {
      return { ok: false };
    }
  }

  async fetchWithTimeout(url, headers, timeoutMs = 15_000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try { return await this.deps.fetch(url, { headers, signal: controller.signal }); } finally { clearTimeout(timer); }
  }

  cachePath(version) {
    return path.join(this.cacheDir, `${version}.${fileFor(this.platform).ext}`);
  }

  winIconPath(version) {
    return path.join(this.winIconDir, `theme-icon-${version}.ico`);
  }

  async ensureFile(remote, version) {
    const file = this.cachePath(version);
    if (await fs.stat(file).then((s) => s.size > 0, () => false)) return file;
    const { name, ext } = fileFor(this.platform);
    const response = await this.fetchWithTimeout(`${remote.base}/api/theme/app-icon/${name}`, remote.headers);
    if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!looksLike(ext, bytes)) throw new Error(`${name}: not a ${ext}`);
    await writeAtomic(file, bytes);
    return file;
  }

  macBundle() {
    return bundlePathFromExec(this.deps.execPath || process.execPath);
  }

  async environment() {
    const env = { platform: this.platform, packaged: Boolean(this.deps.app?.isPackaged), runtimeVersion: this.runtimeVersion };
    if (this.platform === 'darwin' && env.packaged) {
      const bundle = this.macBundle();
      env.mac = { bundleHasCustomIcon: bundle ? await macBundleHasCustomIcon(bundle) : false };
      if (!bundle) env.packaged = false;
    }
    if (this.platform === 'win32' && env.packaged) {
      const dirs = windowsShortcutDirs({ desktop: this.deps.app.getPath('desktop'), env: this.deps.env || process.env });
      const shortcuts = await findNaruShortcuts({ shell: this.deps.shell, execPath: this.deps.execPath || process.execPath, dirs });
      env.win = { shortcuts, iconPath: (version) => this.winIconPath(version) };
    }
    return env;
  }

  setRuntimeIcon(file) {
    const { app, nativeImage, BrowserWindow, defaultIcons = {} } = this.deps;
    if (this.platform === 'darwin') {
      if (!app?.dock) return;
      const candidates = file ? [file] : defaultIcons.mac || [];
      for (const candidate of candidates) {
        const image = nativeImage.createFromPath(candidate);
        if (!image.isEmpty()) { app.dock.setIcon(image); return; }
      }
      return;
    }
    const icon = file || (this.platform === 'win32' ? defaultIcons.win : defaultIcons.linux);
    if (!icon) return;
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.setIcon(icon);
    }
  }

  async runOnce() {
    const state = await this.readState();
    const remote = await this.fetchRemote();
    const env = await this.environment();
    const plan = planIconChange(state, remote, env);
    if (plan.actions.length === 0 && JSON.stringify(plan.state) === JSON.stringify(state)) return;
    const next = plan.state;
    const keepIco = new Set();
    let file = null;
    for (const action of plan.actions) {
      switch (action.type) {
        case 'fetch':
          file = await this.ensureFile(remote, action.version); // a failed download changes nothing
          break;
        case 'runtime': {
          const cached = action.version ? (file || this.cachePath(action.version)) : null;
          if (cached && !(await fs.stat(cached).then(() => true, () => false))) break;
          this.setRuntimeIcon(cached);
          this.runtimeVersion = action.version;
          break;
        }
        case 'mac-apply':
          try { await macApplyFinderIcon(this.macBundle(), file); } catch (error) {
            console.warn('[naru] Finder icon not set', error?.message || error);
            next.mac.finderApplied = false;
          }
          break;
        case 'mac-remove':
          try { await macRemoveFinderIcon(this.macBundle()); } catch (error) {
            console.warn('[naru] Finder icon not removed', error?.message || error);
            next.mac.finderApplied = true;
          }
          break;
        case 'win-set': {
          let ok = false;
          try {
            if (!keepIco.has(winKey(action.icon))) {
              await fs.mkdir(this.winIconDir, { recursive: true });
              await fs.copyFile(file, action.icon);
              keepIco.add(winKey(action.icon));
            }
            ok = this.deps.shell.writeShortcutLink(action.path, 'update', { icon: action.icon, iconIndex: 0 });
          } catch { ok = false; }
          if (!ok) {
            // Not ours to write (an all-users shortcut without admin): leave it alone quietly.
            // One still wearing an older theme icon keeps it, and that .ico stays on disk.
            const current = env.win.shortcuts.find((s) => winKey(s.path) === winKey(action.path));
            if (action.wasOurs && current) keepIco.add(winKey(current.icon));
            else next.win.shortcuts = next.win.shortcuts.filter((s) => winKey(s.path) !== winKey(action.path));
          }
          break;
        }
        case 'win-restore': {
          // An empty original means "the program's own icon": name the program, index 0.
          const icon = action.icon || this.deps.execPath || process.execPath;
          let ok = false;
          try { ok = this.deps.shell.writeShortcutLink(action.path, 'update', { icon, iconIndex: action.icon ? action.iconIndex : 0 }); } catch { ok = false; }
          if (!ok) {
            const current = env.win.shortcuts.find((s) => winKey(s.path) === winKey(action.path));
            if (current) keepIco.add(winKey(current.icon));
            next.win.shortcuts.push({ path: action.path, originalIcon: action.icon, originalIndex: action.iconIndex });
          }
          break;
        }
        case 'win-refresh':
          try {
            const child = spawn('ie4uinit.exe', ['-show'], { detached: true, stdio: 'ignore', windowsHide: true });
            child.on('error', () => undefined);
            child.unref();
          } catch { /* the shell catches up on its own */ }
          break;
        case 'cleanup':
          await this.cleanup(action.keep, keepIco);
          break;
        default:
          break;
      }
    }
    // A run that only re-wore the cached icon after start (server unreachable) has nothing new to save.
    if (remote.ok) await writeAtomic(this.stateFile, `${JSON.stringify(next, null, 2)}\n`);
  }

  async cleanup(keep, keepIco) {
    const drop = async (dir, matches) => {
      let names = [];
      try { names = await fs.readdir(dir); } catch { return; }
      for (const name of names) {
        if (matches(name)) await fs.rm(path.join(dir, name), { force: true }).catch(() => null);
      }
    };
    await drop(this.cacheDir, (name) => !keep || !name.startsWith(`${keep}.`));
    if (this.platform === 'win32') {
      await drop(this.winIconDir, (name) => THEME_ICO_RE.test(name)
        && !(keep && name.toLowerCase() === `theme-icon-${keep}.ico`.toLowerCase())
        && !keepIco.has(winKey(path.join(this.winIconDir, name))));
    }
  }
}
