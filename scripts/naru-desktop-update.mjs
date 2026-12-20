#!/usr/bin/env node
// Bring the installed naru desktop app (naru.app / naru.exe) up to this clone's commit.
// Settings > Update runs it after the server is back (scripts/naru-update.mjs); the server also
// runs it once after an update made by an older update script that did not know this step.
//
//   node scripts/naru-desktop-update.mjs              update it if it differs, relaunch it if it was open
//   ... --check                                       only say whether it differs
//   ... --force                                       replace it even when it is the same
//   ... --app <path>                                  naru.app / naru.exe / its folder, when it lives elsewhere
//   ... --no-relaunch                                 leave it closed (Windows) or on the old code until reopened (Mac)
//   ... --json                                        print the result as the last line, `RESULT {...}`
//   ... --record                                      also write the result into ~/.cloudcli/naru-update.json (`desktop`)
//
// The app is a thin shell: electron/naru + electron/assets + ws, packed in resources/app.asar;
// each computer's server serves the screen. So almost every app change is a new app.asar,
// which is all this replaces (2026-11-28: until now only by hand, and the laptop sat on the
// 11-16 shell with the old computer rail while its server was current). The app is built from
// the commit, never the working tree: other sessions keep uncommitted edits in the hub's folder.
// Only a new Electron needs the whole app; then it is built with electron-builder and replaced.
//
// macOS: the new app.asar is renamed over the old (the running app keeps reading the old file),
// then the app is quit and opened again. The ad-hoc signature is not redone: that would change
// the app's identity and drop its privacy grants; asar integrity checking is off (fuses).
// Windows: app.asar is locked while naru.exe runs, so the app is stopped, the file swapped and
// the app started again through explorer.exe (no console; the server task runs in the user's
// session). Only app.asar is written: Bitdefender has quarantined a rewritten naru.exe before.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const web = path.join(repo, 'apps', 'web');
const isWindows = process.platform === 'win32';
const isMac = process.platform === 'darwin';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const DESKTOP_PATHS = ['apps/web/electron/naru', 'apps/web/electron/assets', 'apps/web/LICENSE', 'apps/web/NOTICE', 'apps/web/package.json'];

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const posix = (p) => p.split(path.sep).join('/');
const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};
const powershell = (command) => execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8', windowsHide: true }).trim();
// The server starts this with no console: every child gets windowsHide, or Windows opens a console window for it.

/** The installed app: where it is, its app.asar, and the processes running it (Mac: the main one). */
export function findApp({ app = process.env.NARU_DESKTOP_APP } = {}) {
  if (isMac) {
    const running = new Map();
    try {
      for (const line of execFileSync('ps', ['-axo', 'pid=,args='], { encoding: 'utf8' }).split('\n')) {
        // The main process only: helpers ("…/naru.app/Contents/Frameworks/naru Helper.app/Contents/MacOS/naru Helper") sit inside the bundle.
        const match = line.trim().match(/^(\d+)\s+((?:(?!\/Contents\/).)+?\.app)\/Contents\/MacOS\/naru(?:\s|$)/);
        if (match) running.set(match[2], [...(running.get(match[2]) ?? []), Number(match[1])]);
      }
    } catch { /* no ps: nothing known to be running */ }
    const candidates = app ? [app.replace(/\/+$/, '')] : [...running.keys(), '/Applications/naru.app', path.join(os.homedir(), 'Applications', 'naru.app')];
    const appPath = candidates.find((candidate) => fs.existsSync(path.join(candidate, 'Contents', 'Resources', 'app.asar')));
    if (!appPath) return null;
    return {
      appPath,
      asar: path.join(appPath, 'Contents', 'Resources', 'app.asar'),
      electronBinary: path.join(appPath, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Electron Framework'),
      pids: running.get(appPath) ?? [],
    };
  }
  if (isWindows) {
    let running = [];
    try {
      running = powershell("Get-Process naru -ErrorAction SilentlyContinue | ForEach-Object { \"$($_.Id)|$($_.Path)\" }")
        .split(/\r?\n/).filter(Boolean).map((line) => { const [pid, exe] = line.split('|'); return { pid: Number(pid), exe }; })
        .filter((row) => row.exe);
    } catch { /* no PowerShell answer: nothing known to be running */ }
    const fromArg = app ? (app.toLowerCase().endsWith('.exe') ? app : path.join(app, 'naru.exe')) : null;
    const candidates = fromArg ? [fromArg] : [...new Set(running.map((row) => row.exe)), path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Programs', 'naru', 'naru.exe')];
    const exe = candidates.find((candidate) => fs.existsSync(path.join(path.dirname(candidate), 'resources', 'app.asar')));
    if (!exe) return null;
    const appPath = path.dirname(exe);
    return {
      appPath,
      exe,
      asar: path.join(appPath, 'resources', 'app.asar'),
      electronBinary: exe,
      pids: running.filter((row) => row.exe.toLowerCase() === exe.toLowerCase()).map((row) => row.pid),
    };
  }
  return null;
}

/** The Electron version built into the app's binary ("Electron/45.0.0" is in its user agent). */
export async function installedElectron(binary) {
  if (!fs.existsSync(binary)) return null;
  const pattern = /Electron\/(\d+\.\d+\.\d+)/;
  let tail = '';
  for await (const chunk of fs.createReadStream(binary, { highWaterMark: 4 * 1024 * 1024 })) {
    const text = tail + chunk.toString('latin1');
    const match = text.match(pattern);
    if (match) return match[1];
    tail = text.slice(-32);
  }
  return null;
}

/** What makes the app this version: electron/** and the ws version, as one hash. Same rule for a folder and an app.asar. */
const fingerprintOf = (entries) => sha256(entries.filter(([name]) => name.startsWith('electron/') || name === 'node_modules/ws/package.json')
  .map(([name, read]) => `${name}\0${sha256(name === 'node_modules/ws/package.json' ? String(JSON.parse(read().toString('utf8')).version) : read())}`)
  .sort()
  .join('\n'));

export function folderFingerprint(dir) {
  const entries = [];
  const walk = (rel) => {
    for (const item of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const child = path.join(rel, item.name);
      if (item.isDirectory()) walk(child);
      else if (item.isFile()) entries.push([posix(child), () => fs.readFileSync(path.join(dir, child))]);
    }
  };
  walk('');
  return fingerprintOf(entries);
}

const loadAsar = () => createRequire(path.join(web, 'package.json'))('@electron/asar');

export function asarFingerprint(asarPath) {
  const asar = loadAsar();
  // @electron/asar keeps each archive's header by path: after a swap it would read the new file with the old offsets.
  asar.uncache(asarPath);
  const { header } = asar.getRawHeader(asarPath);
  const entries = [];
  const walk = (node, parts) => {
    for (const [name, child] of Object.entries(node.files ?? {})) {
      const next = [...parts, name];
      if (child.files) walk(child, next);
      else if (child.link) entries.push([next.join('/'), () => Buffer.from(`link:${child.link}`)]);
      else if (child.unpacked) entries.push([next.join('/'), () => fs.readFileSync(path.join(`${asarPath}.unpacked`, ...next))]);
      else entries.push([next.join('/'), () => asar.extractFile(asarPath, path.join(...next))]);
    }
  };
  walk(header, []);
  return fingerprintOf(entries);
}

/** The app's files as they are in `rev`, staged like an electron-builder build (see prepare-naru-desktop.js). */
export async function stageFromCommit({ rev = 'HEAD', workDir }) {
  const git = (args, { encoding = 'utf8', input } = {}) => execFileSync('git', ['-c', `safe.directory=${repo.replace(/\\/g, '/')}`, ...args], { cwd: repo, encoding, input, maxBuffer: 512 * 1024 * 1024, windowsHide: true, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
  const commit = git(['rev-parse', rev]).trim();
  const sourceDir = path.join(workDir, 'source');
  fs.rmSync(sourceDir, { recursive: true, force: true });
  const names = git(['ls-tree', '-r', '-z', '--name-only', commit, '--', ...DESKTOP_PATHS]).split('\0').filter(Boolean);
  // One `git cat-file --batch` for all the files: a git per file took ~0.5 s each on a Windows desktop (antivirus) and died at the 10th (2026-11-28).
  const out = git(['cat-file', '--batch'], { encoding: 'buffer', input: Buffer.from(`${names.map((name) => `${commit}:${name}`).join('\n')}\n`) });
  let at = 0;
  for (const name of names) {
    const end = out.indexOf(0x0a, at);
    const header = out.subarray(at, end).toString('utf8');
    const match = header.match(/^[0-9a-f]+ blob (\d+)$/);
    if (!match) throw new Error(`git cat-file ${name}: ${header}`);
    const size = Number(match[1]);
    const target = path.join(sourceDir, ...name.slice('apps/web/'.length).split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, out.subarray(end + 1, end + 1 + size));
    at = end + 1 + size + 1;
  }
  const { stageNaruDesktop } = await import(pathToFileURL(path.join(web, 'scripts', 'release', 'prepare-naru-desktop.js')).href);
  const { stageDir, electronVersion } = await stageNaruDesktop({ sourceDir, nodeModulesDir: path.join(web, 'node_modules'), stageDir: path.join(workDir, 'stage') });
  return { commit, stageDir, electronVersion };
}

async function waitGone(pids, ms) {
  const until = Date.now() + ms;
  while (pids.some(alive) && Date.now() < until) await sleep(250);
  return !pids.some(alive);
}

/** Quits the running app (Mac: the main process; Windows: every naru.exe of that folder). */
export async function stopApp(app, log) {
  if (!app.pids.length) return;
  log(`desktop: closing the app (pid ${app.pids.join(', ')})`);
  if (isWindows) {
    try { powershell(`Stop-Process -Id ${app.pids.join(',')} -Force -ErrorAction SilentlyContinue`); } catch { /* already gone */ }
  } else {
    for (const pid of app.pids) { try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ } }
  }
  if (!(await waitGone(app.pids, 15_000))) {
    for (const pid of app.pids) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
    await waitGone(app.pids, 5_000);
  }
}

export function openApp(app, log) {
  const child = isWindows
    // explorer.exe makes Explorer the parent, so no console window stays attached (seen on a Windows desktop).
    ? spawn('explorer.exe', [app.exe], { detached: true, stdio: 'ignore', windowsHide: true })
    : spawn('open', [app.appPath], { detached: true, stdio: 'ignore' });
  child.on('error', (error) => log(`desktop: could not open the app again: ${error.message}`));
  child.unref();
  log('desktop: app opened again');
}

/** Renames `from` over `to`, retrying while Windows still holds the file. */
export async function replaceFile(from, to) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (error) {
      if (attempt >= 20 || !['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) throw error;
      await sleep(500);
    }
  }
}

/** The whole app for a new Electron: electron-builder, then the app replaced (Mac) or its installer run silently (Windows). */
async function replaceWholeApp({ app, stageDir, workDir, log, relaunch }) {
  const outDir = path.join(workDir, 'build');
  fs.rmSync(outDir, { recursive: true, force: true });
  const builderCli = path.join(web, 'node_modules', 'electron-builder', 'cli.js');
  const builderBin = path.join(web, 'node_modules', '.bin', isWindows ? 'electron-builder.cmd' : 'electron-builder');
  const target = isWindows ? ['--win', 'nsis'] : ['--mac', 'dir'];
  log(`desktop: building the whole app (${target.join(' ')}), a few minutes`);
  const useNodeDirect = isWindows && fs.existsSync(builderCli);
  const quoteWin = (value) => (isWindows && !useNodeDirect ? `"${value}"` : value);
  const result = useNodeDirect
    ? spawnSync(process.execPath, [builderCli, '--projectDir', stageDir, ...target, `-c.directories.output=${outDir}`], {
      cwd: web, encoding: 'utf8', shell: false, windowsHide: true, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' },
    })
    : spawnSync(quoteWin(builderBin), ['--projectDir', quoteWin(stageDir), ...target, quoteWin(`-c.directories.output=${outDir}`)], {
      cwd: web, encoding: 'utf8', shell: isWindows, windowsHide: true, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' },
    });
  if (result.status !== 0) throw new Error(`electron-builder exited ${result.status}: ${`${result.stdout}\n${result.stderr}`.trim().split(/\r?\n/).slice(-4).join(' | ')}`);
  const wasRunning = app.pids.length > 0;
  if (isMac) {
    const built = fs.readdirSync(outDir).filter((name) => name.startsWith('mac')).map((name) => path.join(outDir, name, 'naru.app')).find((p) => fs.existsSync(p));
    if (!built) throw new Error('electron-builder made no naru.app');
    await stopApp(app, log);
    const backup = path.join(workDir, '..', 'desktop-backup', 'naru.app');
    fs.rmSync(backup, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(backup), { recursive: true });
    execFileSync('ditto', [app.appPath, backup]);
    fs.rmSync(app.appPath, { recursive: true, force: true });
    execFileSync('ditto', [built, app.appPath]);
  } else {
    const setup = fs.readdirSync(outDir).find((name) => /setup.*\.exe$/i.test(name));
    if (!setup) throw new Error('electron-builder made no installer');
    await stopApp(app, log);
    log(`desktop: running ${setup} /S`);
    const install = spawnSync(path.join(outDir, setup), ['/S', `/D=${app.appPath}`], { windowsHide: true, timeout: 10 * 60_000 });
    if (install.status !== 0) throw new Error(`the installer exited ${install.status}`);
  }
  if (wasRunning && relaunch) openApp(app, log);
}

/**
 * Brings the installed desktop app to this clone's commit. Never throws: the result says what
 * happened ({ state: 'none' | 'same' | 'differs' | 'updated' | 'failed', ... }).
 */
export async function updateDesktopApp({ dataDir = process.env.NARU_UPDATE_DATA_DIR || path.join(os.homedir(), '.cloudcli'), app: appArg, check = false, force = false, relaunch = true, log = console.log } = {}) {
  const at = new Date().toISOString();
  if (process.env.NARU_DESKTOP_UPDATE === '0') return { state: 'skipped', at };
  let app = null;
  let step = 'find';
  try {
    app = findApp({ app: appArg ?? process.env.NARU_DESKTOP_APP });
    if (!app) {
      log('desktop: no desktop app on this computer');
      return { state: 'none', at };
    }
    const workDir = path.join(dataDir, 'desktop-update');
    step = 'stage';
    const { commit, stageDir, electronVersion } = await stageFromCommit({ workDir });
    step = 'compare';
    const installed = await installedElectron(app.electronBinary);
    const wholeApp = Boolean(installed && installed !== electronVersion);
    const same = !wholeApp && asarFingerprint(app.asar) === folderFingerprint(stageDir);
    const base = { app: app.appPath, commit: commit.slice(0, 7), electron: { installed, wanted: electronVersion }, at };
    if (same && !force) {
      log(`desktop: the app is already ${commit.slice(0, 7)}`);
      return { ...base, state: 'same' };
    }
    if (check) {
      log(`desktop: the app differs from ${commit.slice(0, 7)}${wholeApp ? ` (Electron ${installed} → ${electronVersion})` : ''}`);
      return { ...base, state: 'differs', wholeApp };
    }
    if (wholeApp) {
      await replaceWholeApp({ app, stageDir, workDir, log, relaunch });
      log(`desktop: whole app replaced (Electron ${installed} → ${electronVersion})`);
      return { ...base, state: 'updated', wholeApp: true };
    }

    step = 'pack';
    const packed = path.join(workDir, 'app.asar');
    await loadAsar().createPackage(stageDir, packed);
    const next = `${app.asar}.new`;
    fs.copyFileSync(packed, next);
    const backup = path.join(dataDir, 'desktop-backup', 'app.asar');
    fs.mkdirSync(path.dirname(backup), { recursive: true });
    const wasRunning = app.pids.length > 0;
    step = 'swap';
    if (isWindows) await stopApp(app, log);
    try {
      fs.copyFileSync(app.asar, backup);
      await replaceFile(next, app.asar);
    } catch (error) {
      fs.rmSync(next, { force: true });
      if (isWindows && wasRunning && relaunch) openApp(app, log);
      throw error;
    }
    log(`desktop: app.asar replaced with ${commit.slice(0, 7)} (the old one is in ${backup})`);
    if (wasRunning && relaunch) {
      if (isMac) await stopApp(app, log);
      openApp(app, log);
    }
    return { ...base, state: 'updated', relaunched: wasRunning && relaunch };
  } catch (error) {
    // stderr of a git call that read bytes is a Buffer, often empty: say what failed in any case (2026-11-28, on a Windows desktop: "failed: ").
    const stderr = String(error?.stderr ?? '').trim().split(/\r?\n/).slice(-3).join(' | ');
    const message = [error?.code, error?.message ?? String(error), stderr].filter(Boolean).join(' | ').replace(/\s+/g, ' ').slice(0, 600) || 'unknown error';
    log(`desktop: failed at ${step}: ${message}`);
    return { state: 'failed', step, app: app?.appPath ?? null, error: message, at };
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const dataDir = process.env.NARU_UPDATE_DATA_DIR || path.join(os.homedir(), '.cloudcli');
  // --record runs from the server with no console: the update log is where its lines can be read.
  const log = (line) => {
    console.log(line);
    if (args.includes('--record')) {
      try { fs.appendFileSync(path.join(dataDir, 'naru-update.log'), `${new Date().toISOString().slice(0, 19).replace('T', ' ')} ${line}\n`); } catch { /* best effort */ }
    }
  };
  const result = await updateDesktopApp({ app: option('--app'), check: args.includes('--check'), force: args.includes('--force'), relaunch: !args.includes('--no-relaunch'), log });
  if (args.includes('--record')) {
    const stateFile = path.join(dataDir, 'naru-update.json');
    try {
      const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      fs.writeFileSync(stateFile, JSON.stringify({ ...state, desktop: result }, null, 2));
    } catch { /* no update state to add to */ }
  }
  if (args.includes('--json')) console.log(`RESULT ${JSON.stringify(result)}`);
  process.exit(result.state === 'failed' ? 1 : 0);
}
