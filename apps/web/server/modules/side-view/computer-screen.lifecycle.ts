import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  getComputerScreenStatus,
  isSupportedScreenHost,
  screenHostInstallPaths,
  type ComputerScreenStatus,
} from '@/modules/side-view/computer-screen.service.js';

/**
 * naru (docs/specs/computer-screen.md §13): TailRemote lives and dies with naru. Once screen
 * sharing is on for this computer, naru starts the program when naru starts and stops it
 * when naru stops — no tray or Dock window, no start of its own at sign-in. So the screen
 * can be opened only while naru runs on that computer, and nothing is left sharing it when
 * naru is gone.
 *
 * - Start: macOS `open -g -a TailRemote.app --args --headless` (through LaunchServices, so
 *   macOS still asks about TailRemote's own permissions, not naru's); Windows
 *   `TailRemote.exe --host` (its window-less host, no tray icon).
 * - Its own start at sign-in is turned off: macOS marks the login item as already set up
 *   before the first start (a Mac that registered it earlier is told to switch it off once,
 *   status `selfStarts`); Windows removes its Run value and marks it set up.
 * - Stop: a normal naru exit stops it, and a small watcher process stops it when naru ends
 *   any other way (killed for an update, a crash). The watcher only stops it when no newer
 *   naru has taken it over (the owner file names the naru that owns it).
 * - If it went away while naru runs (a crash, someone quit it), it is started again when the
 *   screen is next asked for ([원격] menu, settings) — not on a timer: nothing needs it before.
 *
 * Only the naru server that runs with the account's own home folder does any of this: a test
 * server (own HOME) leaves the real program alone.
 */

/** TailRemote's macOS bundle id (from its Info.plist, 2.0.0). */
export const SCREEN_HOST_MAC_BUNDLE = 'com.reddawn.tailremote';
/** TailRemote's Windows Remote Unlock service name (runs --host as SYSTEM, no tray icon). */
export const WINDOWS_SCREEN_SERVICE = 'TailRemote';
const WINDOWS_RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const WINDOWS_APP_KEY = 'HKCU\\Software\\TailRemote';
const START_TRIES = 20;
const SERVICE_STOP_TRIES = 10;

export type WindowsServiceState = 'absent' | 'stopped' | 'stopping' | 'running';

/** Parses `sc.exe query TailRemote` output across Windows locales (English/Korean/etc.). */
export function parseWindowsServiceState(code: number, out: string): WindowsServiceState {
  if (code !== 0) return 'absent';
  if (/\b(?:RUNNING|START_PENDING)\b/i.test(out) || /:\s*[24]\s+\S/.test(out)) return 'running';
  if (/\bSTOP_PENDING\b/i.test(out) || /:\s*3\s+\S/.test(out)) return 'stopping';
  if (/\bSTOPPED\b/i.test(out) || /:\s*1\s+\S/.test(out)) return 'stopped';
  return 'absent';
}

async function windowsServiceState(deps: Pick<ScreenHostDeps, 'run'>): Promise<WindowsServiceState> {
  const result = await deps.run('sc.exe', ['query', WINDOWS_SCREEN_SERVICE]);
  return parseWindowsServiceState(result.code, result.out);
}

async function waitWindowsServiceStopped(deps: Pick<ScreenHostDeps, 'run'> & { wait?: ScreenHostDeps['wait'] }): Promise<void> {
  for (let attempt = 0; attempt < SERVICE_STOP_TRIES; attempt += 1) {
    const state = await windowsServiceState(deps);
    if (state === 'stopped' || state === 'absent') return;
    if (deps.wait) await deps.wait(300);
  }
}

async function stopWindowsUserCopies(deps: Pick<ScreenHostDeps, 'run'> & { wait?: ScreenHostDeps['wait'] }): Promise<void> {
  // Ask a tray copy to close politely first so WM_DESTROY removes its bottom-right taskbar
  // icon (Shell_NotifyIconW NIM_DELETE) without leaving a ghost icon behind.
  const polite = await deps.run('taskkill.exe', ['/IM', 'TailRemote.exe']);
  if (polite.code === 0 && deps.wait) await deps.wait(300);
  await deps.run('taskkill.exe', ['/IM', 'TailRemote.exe', '/F']);
}

type RunResult = { code: number; out: string };
export type ScreenHostDeps = {
  platform: NodeJS.Platform;
  arch: string;
  /** This server runs with the account's own home folder (not a test server). */
  ownsHome: boolean;
  status: () => Promise<ComputerScreenStatus>;
  run: (file: string, args: string[], options?: { timeoutMs?: number }) => Promise<RunResult>;
  /** Starts a program with no window, apart from naru; its process id when known. */
  launchHidden: (file: string, args: string[]) => number | null;
  exists: (file: string) => boolean;
  installPaths: string[];
  /** The person's choice for this computer: true on, false off, null never chosen. */
  readChoice: () => boolean | null;
  writeChoice: (on: boolean) => Promise<void>;
  /** Names this naru as the one that owns the running program, and starts its watcher. */
  watchOwner: () => void;
  wait: (ms: number) => Promise<void>;
};

const answering = (status: ComputerScreenStatus) => status.state === 'ready' || status.state === 'needs-action';

/** Whether this naru looks after the program: sharing on (or, never chosen, installed earlier) and the real home. */
export async function screenShareOn(deps: ScreenHostDeps): Promise<boolean> {
  if (!deps.ownsHome || !isSupportedScreenHost(deps.platform, deps.arch)) return false;
  const choice = deps.readChoice();
  if (choice !== null) return choice;
  // Before this switch existed, "installed" meant "on" (§9): keep those computers on.
  return deps.installPaths.some((file) => deps.exists(file));
}

/** Turns the program's own start at sign-in off, the way the program itself records it. */
export async function stopSelfStart(deps: Pick<ScreenHostDeps, 'platform' | 'run'>): Promise<void> {
  if (deps.platform === 'darwin') {
    // TailRemote registers itself as a login item on its first start unless this is already set.
    await deps.run('/usr/bin/defaults', ['write', SCREEN_HOST_MAC_BUNDLE, 'ConfiguredLoginItem', '-bool', 'true']);
    return;
  }
  if (deps.platform === 'win32') {
    await deps.run('reg.exe', ['add', WINDOWS_APP_KEY, '/v', 'ConfiguredLoginItem', '/t', 'REG_DWORD', '/d', '1', '/f']);
    const listed = await deps.run('reg.exe', ['query', WINDOWS_RUN_KEY, '/v', 'TailRemote']);
    if (listed.code === 0) await deps.run('reg.exe', ['delete', WINDOWS_RUN_KEY, '/v', 'TailRemote', '/f']);
  }
}

/** Stops every copy of the program this account may stop (service-managed or user-mode). */
export async function stopScreenHost(deps: Pick<ScreenHostDeps, 'platform' | 'run'> & { wait?: ScreenHostDeps['wait'] }): Promise<void> {
  if (deps.platform === 'darwin') {
    // A plain stop signal, not an Apple Event ("quit"): that would make macOS ask the person to let naru control TailRemote.
    await deps.run('/usr/bin/pkill', ['-x', 'TailRemote']);
    return;
  }
  if (deps.platform === 'win32') {
    const svc = await windowsServiceState(deps);
    if (svc === 'running' || svc === 'stopping') {
      if (svc === 'running') await deps.run('sc.exe', ['stop', WINDOWS_SCREEN_SERVICE]);
      await waitWindowsServiceStopped(deps);
    }
    await stopWindowsUserCopies(deps);
  }
}

/**
 * Windows: checks whether any user-owned TailRemote.exe is NOT in headless `--host` or `--service`
 * mode (such as a `--tray` copy started before naru took over or after TailRemote updated itself).
 * SYSTEM-owned service processes have an empty CommandLine from non-elevated WMI and are ignored.
 */
async function isWindowsTrayRunning(deps: Pick<ScreenHostDeps, 'run'>): Promise<boolean> {
  const result = await deps.run('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-Command',
    '$p = @(Get-CimInstance Win32_Process -Filter "Name=\'TailRemote.exe\'"); if ($p.Count -eq 0) { "none" } elseif ($p | Where-Object { $_.CommandLine -and $_.CommandLine -notmatch "(^|\\s)--(host|service)(\\s|$)" }) { "tray" } else { "host" }',
  ]);
  return result.code === 0 && result.out.trim().toLowerCase() === 'tray';
}

/**
 * Starts the program naru's way (no window, no tray icon) unless it already answers, and
 * waits until it does. On Windows, prefers the installed manual-start SYSTEM service (`TailRemote`)
 * so elevated apps, UAC prompts and the lock screen respond without UIPI blocking, falling back
 * to user-mode `--host` when the service is absent or cannot be started.
 */
export async function startScreenHost(deps: ScreenHostDeps, options: { showWindow?: boolean } = {}): Promise<boolean> {
  if (!isSupportedScreenHost(deps.platform, deps.arch)) return false;
  const program = deps.installPaths.find((file) => deps.exists(file));
  if (!program) return false;
  await stopSelfStart(deps);
  deps.watchOwner();
  let status = await deps.status();
  const svc = deps.platform === 'win32' ? await windowsServiceState(deps) : 'absent';
  if (answering(status)) {
    if (deps.platform !== 'win32') return true;
    if (svc === 'running') {
      if (await isWindowsTrayRunning(deps)) {
        // Politely close any stray user-owned tray copy; the SYSTEM service host stays untouched.
        await deps.run('taskkill.exe', ['/IM', 'TailRemote.exe']);
      }
      return true;
    }
    if (svc === 'absent' && !(await isWindowsTrayRunning(deps))) return true;
  }

  if (deps.platform === 'darwin') {
    // By its full path, never through a link: TailRemote 2.0.0's updater removes the folder a link sits in.
    // Its window only right after [켜기] installed it: macOS lists TailRemote for the two permissions
    // only once its own [Grant] buttons are pressed, and the person is at that Mac then anyway.
    await deps.run('/usr/bin/open', options.showWindow ? ['-a', program] : ['-g', '-a', program, '--args', '--headless']);
  } else if (svc !== 'absent') {
    // Clear any stray user-mode copy holding port 17581, wait if the service is stopping, then start it.
    await stopWindowsUserCopies(deps);
    if (svc === 'stopping') await waitWindowsServiceStopped(deps);
    const started = await deps.run('sc.exe', ['start', WINDOWS_SCREEN_SERVICE]);
    if (started.code !== 0 && started.code !== 1056) {
      // Service exists but non-elevated start was refused (e.g. DACL not configured yet): fall back to --host.
      deps.launchHidden(program, ['--host']);
    }
  } else {
    // A copy with a tray icon (left by its setup or an older naru) would hold the port: end it first.
    await stopWindowsUserCopies(deps);
    deps.launchHidden(program, ['--host']);
  }
  for (let attempt = 0; attempt < START_TRIES; attempt += 1) {
    status = await deps.status();
    if (answering(status)) return true;
    await deps.wait(1000);
  }
  return false;
}

/** [끄기]: the person turns sharing off for this computer; the program stops now and stays off. */
export async function turnScreenShareOff(deps: ScreenHostDeps = realScreenHostDeps()): Promise<void> {
  await deps.writeChoice(false);
  if (deps.ownsHome) await stopScreenHost(deps);
}

let checking = false;
let stopping = false;
let busy: () => boolean = () => false;
let hostDeps: ScreenHostDeps | null = null;

/**
 * Starts the program when sharing is on here and it is not running. Called once when naru
 * starts, and again whenever the screen's state is asked for. Never while [켜기] installs,
 * nor once naru is stopping.
 */
export async function ensureScreenHostRunning(deps: ScreenHostDeps | null = hostDeps): Promise<void> {
  if (!deps || checking || stopping || busy()) return;
  checking = true;
  try {
    if (await screenShareOn(deps)) await startScreenHost(deps);
  } catch {
    // The next time the screen is asked for tries again.
  } finally {
    checking = false;
  }
}

/** naru is starting the program right now (the pages show "켜는 중"). */
export function screenHostStarting(): boolean {
  return checking;
}

/** Server start: where sharing is on, the program starts with naru. */
export function startScreenHostWithNaru(
  isSetupRunning: () => boolean,
  deps: ScreenHostDeps = realScreenHostDeps(),
): void {
  busy = isSetupRunning;
  hostDeps = deps;
  stopping = false;
  void ensureScreenHostRunning(deps);
}

/** Server stop: stops the program this naru looks after. */
export async function stopScreenHostWithNaru(deps: ScreenHostDeps = realScreenHostDeps()): Promise<void> {
  stopping = true;
  if (await screenShareOn(deps).catch(() => false)) await stopScreenHost(deps).catch(() => undefined);
}

// ---------------------------------------------------------------------------------------------
// The real computer

function naruDir(): string {
  return path.join(os.homedir(), '.naru');
}
const choiceFile = () => path.join(naruDir(), 'screen-share.json');
const ownerFile = () => path.join(naruDir(), 'screen-host-owner');

function run(file: string, args: string[], options: { timeoutMs?: number } = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: options.timeoutMs ?? 30_000, windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      const code = !error ? 0 : typeof error.code === 'number' ? error.code : 1;
      resolve({ code, out: `${stdout}\n${stderr}` });
    });
  });
}

function launchHidden(file: string, args: string[]): number | null {
  const child = spawn(file, args, { detached: true, stdio: 'ignore', windowsHide: true });
  child.on('error', () => undefined);
  child.unref();
  return child.pid ?? null;
}

function readChoice(): boolean | null {
  try {
    const parsed = JSON.parse(readFileSync(choiceFile(), 'utf8')) as { on?: unknown };
    return typeof parsed.on === 'boolean' ? parsed.on : null;
  } catch {
    return null;
  }
}

async function writeChoice(on: boolean): Promise<void> {
  await fs.mkdir(naruDir(), { recursive: true });
  await fs.writeFile(choiceFile(), `${JSON.stringify({ on }, null, 2)}\n`);
}

/**
 * The watcher: a separate Node process that waits for this naru to end, then stops the
 * program — unless the owner file names another naru by then (a restart that took it over).
 */
export const SCREEN_HOST_WATCHER = `
const { execFileSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const [naruPid, owner, platform] = process.argv.slice(1);
const alive = (pid) => { try { process.kill(Number(pid), 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const stop = () => {
  let current = '';
  try { current = readFileSync(owner, 'utf8').trim(); } catch {}
  if (current !== naruPid) return;
  if (platform === 'win32') {
    try { execFileSync('sc.exe', ['stop', 'TailRemote'], { stdio: 'ignore', windowsHide: true, timeout: 10000 }); } catch {}
    try { execFileSync('taskkill.exe', ['/IM', 'TailRemote.exe', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 10000 }); } catch {}
  } else {
    try { execFileSync('/usr/bin/pkill', ['-x', 'TailRemote'], { stdio: 'ignore', windowsHide: true, timeout: 10000 }); } catch {}
  }
};
const timer = setInterval(() => { if (!alive(naruPid)) { clearInterval(timer); stop(); } }, 2000);
`;

let watching = false;
function watchOwner(): void {
  try {
    mkdirSync(naruDir(), { recursive: true });
    // Written each time: a newer naru taking the program over tells an older watcher to leave it.
    writeFileSync(ownerFile(), String(process.pid));
  } catch {
    return;
  }
  if (watching) return;
  watching = true;
  try {
    const child = spawn(process.execPath, ['-e', SCREEN_HOST_WATCHER, String(process.pid), ownerFile(), process.platform], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      // The desktop app's own binary acts as plain Node only when told to.
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    });
    child.on('error', () => { watching = false; });
    child.unref();
  } catch {
    watching = false;
  }
}

/** The account's own home folder, not the HOME a test server was started with. */
function ownsHome(): boolean {
  try {
    return path.resolve(os.homedir()) === path.resolve(os.userInfo().homedir);
  } catch {
    return false;
  }
}

export function realScreenHostDeps(): ScreenHostDeps {
  return {
    platform: process.platform,
    arch: process.arch,
    ownsHome: ownsHome(),
    status: () => getComputerScreenStatus(),
    run,
    launchHidden,
    exists: existsSync,
    installPaths: screenHostInstallPaths(process.platform),
    readChoice,
    writeChoice,
    watchOwner,
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}
