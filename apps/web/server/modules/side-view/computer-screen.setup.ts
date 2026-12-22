import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { realScreenHostDeps, startScreenHost, stopSelfStart } from '@/modules/side-view/computer-screen.lifecycle.js';
import {
  getComputerScreenStatus,
  isSupportedScreenHost,
  screenHostInstallPaths,
  type ComputerScreenNeed,
  type ComputerScreenStatus,
} from '@/modules/side-view/computer-screen.service.js';

/**
 * naru (docs/specs/computer-screen.md §9, §11): "화면 공유 켜기" — one button in Settings ›
 * 컴퓨터 and the first-run screen. This computer's server takes TailRemote's official release
 * file from naru's own folder (`screen-host/`, shipped unmodified with its license and
 * source), checks it, installs it and starts it. Nothing is downloaded, so it works without
 * the publisher's site and always installs the version naru was checked with.
 *
 * Two things are pinned here: the file's SHA-256 (it is exactly the file that was put in),
 * and the publisher's code signature — a Developer ID team on macOS (and Apple's
 * notarization), an Authenticode signer on Windows.
 */

export type ScreenSetupStep = 'verify' | 'install' | 'start';
export type ScreenSetupError = 'platform' | 'checksum' | 'signature' | 'install' | 'start';
export type ScreenSetupState = {
  state: 'idle' | 'working' | 'failed';
  step: ScreenSetupStep | null;
  error: ScreenSetupError | null;
};

/** The Windows setup waits for the person's "Yes" on the permission prompt; give them time. */
const INSTALL_TIMEOUT_MS = 180_000;

/** Where the official release files live inside naru (see its README.md for where they came from). */
export const SCREEN_HOST_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'screen-host');
export const SCREEN_HOST_VERSION = '2.4.0';

type Release = { file: string; sha256: string; signer: string };
/** The shipped file per platform, its SHA-256, and who must have signed it. */
export const SCREEN_HOST_RELEASE: Partial<Record<NodeJS.Platform, Release>> = {
  darwin: {
    file: 'TailRemote-2.4.0-arm64.dmg',
    sha256: 'cdb451530676cd4165689255e458a2f9115ac8e3b100227eefc77e3224fec451',
    // Developer ID team of "Red Dawn Digital LLC" (verified on 2.4.0 image, 2026-12-22).
    signer: 'SM85ZMALZ9',
  },
  win32: {
    file: 'TailRemote-2.4.0-windows-x64-setup.exe',
    sha256: 'e62eebdcd6314278667229d4e99cbd71392ff0af0b0996fd119c39541d6c85b9',
    // The EV certificate on the 2.4.0 setup file (Authenticode chain verified on Windows, 2026-12-22).
    signer: 'Shanghai Resu Information Technology Co., Ltd.',
  },
};

/** `codesign -dv --verbose=2` names a Developer ID application of the pinned team. */
export function macSignerOk(codesignOutput: string, team: string): boolean {
  const lines = codesignOutput.split(/\r?\n/).map((line) => line.trim());
  return lines.includes(`TeamIdentifier=${team}`)
    && lines.some((line) => line.startsWith('Authority=Developer ID Application:') && line.endsWith(`(${team})`));
}

/** PowerShell printed the signature status and the signer's subject: valid, and the pinned name. */
export function windowsSignerOk(output: string, signer: string): boolean {
  const lines = output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return lines[0] === 'Valid' && lines.slice(1).some((line) => line.includes(`CN="${signer}"`) || line.includes(`CN=${signer},`));
}

type RunResult = { code: number; out: string };
export type ScreenSetupDeps = {
  platform: NodeJS.Platform;
  arch: string;
  status: () => Promise<ComputerScreenStatus>;
  /** Reads a release file from naru's own folder. */
  readBundled: (file: string) => Promise<Buffer>;
  /** Runs a program to its end; never throws (a failure is a non-zero code). */
  run: (file: string, args: string[], options?: { timeoutMs?: number; env?: Record<string, string> }) => Promise<RunResult>;
  /** Records that the person turned sharing on for this computer (naru then starts it with itself). */
  chooseOn: () => Promise<void>;
  /**
   * Starts the installed program naru's way and waits until it answers (computer-screen.lifecycle).
   * `showWindow`: a Mac that was just installed shows TailRemote's window once, for its [Grant] buttons.
   */
  startHost: (showWindow: boolean) => Promise<boolean>;
  exists: (file: string) => boolean;
  /** Where the program lives on this computer, in the order to try. */
  installPaths: string[];
  tempDir: () => Promise<string>;
  wait: (ms: number) => Promise<void>;
  onStep: (step: ScreenSetupStep) => void;
};

const running = (status: ComputerScreenStatus) => status.state === 'ready' || status.state === 'needs-action';

async function installOnMac(deps: ScreenSetupDeps, release: Release, image: string, dir: string): Promise<ScreenSetupError | null> {
  const mount = path.join(dir, 'image');
  await fs.mkdir(mount, { recursive: true });
  if ((await deps.run('/usr/bin/hdiutil', ['attach', '-nobrowse', '-readonly', '-mountpoint', mount, image])).code !== 0) return 'install';
  try {
    const app = path.join(mount, 'TailRemote.app');
    const sealed = await deps.run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
    const notarized = await deps.run('/usr/sbin/spctl', ['--assess', '--type', 'execute', app]);
    const signer = await deps.run('/usr/bin/codesign', ['-dv', '--verbose=2', app]);
    if (sealed.code !== 0 || notarized.code !== 0 || !macSignerOk(signer.out, release.signer)) return 'signature';
    deps.onStep('install');
    // /Applications first; a Mac whose account may not write there keeps it under the home folder.
    for (const target of deps.installPaths) {
      await fs.mkdir(path.dirname(target), { recursive: true }).catch(() => undefined);
      if ((await deps.run('/usr/bin/ditto', [app, target])).code === 0) return null;
    }
    return 'install';
  } finally {
    await deps.run('/usr/bin/hdiutil', ['detach', mount, '-quiet']);
  }
}

async function installOnWindows(deps: ScreenSetupDeps, release: Release, setup: string): Promise<ScreenSetupError | null> {
  const signature = await deps.run('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-Command',
    '$s = Get-AuthenticodeSignature -LiteralPath $env:NARU_SCREEN_SETUP_FILE; [string]$s.Status; [string]$s.SignerCertificate.Subject',
  ], { env: { NARU_SCREEN_SETUP_FILE: setup } });
  if (signature.code !== 0 || !windowsSignerOk(signature.out, release.signer)) return 'signature';
  deps.onStep('install');
  // Before the setup's own first start: it must not add itself to the sign-in programs.
  await stopSelfStart(deps);
  // One Windows permission prompt ([예]) for two things done with administrator rights: the setup,
  // and ending the copy with a tray icon that the setup starts by itself (it runs with those rights,
  // so naru could not end it afterwards). naru then starts the program its own way, without a tray.
  // No "Remote Unlock" service: that helper runs with system rights and is the person's own choice.
  const script = path.join(path.dirname(setup), 'install.cmd');
  await fs.writeFile(script, windowsInstallScript(path.basename(setup)));
  const installed = await deps.run('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-Command',
    '$p = Start-Process -FilePath $env:NARU_SCREEN_INSTALL -Verb RunAs -WindowStyle Hidden -Wait -PassThru; exit $p.ExitCode',
  ], { timeoutMs: INSTALL_TIMEOUT_MS, env: { NARU_SCREEN_INSTALL: script } });
  return installed.code === 0 ? null : 'install';
}

/** The batch file run with administrator rights on Windows: the setup beside it, then the tray copy ended. */
export function windowsInstallScript(setupFile: string): string {
  return [
    '@echo off',
    `"%~dp0${setupFile}" /VERYSILENT --no-remote-unlock`,
    'set naru_code=%ERRORLEVEL%',
    'taskkill /IM TailRemote.exe >nul 2>&1',
    'ping -n 2 127.0.0.1 >nul',
    'taskkill /IM TailRemote.exe /F >nul 2>&1',
    'exit /b %naru_code%',
    '',
  ].join('\r\n');
}

/**
 * Makes this computer's screen ready to open: installs TailRemote when it is missing and
 * starts it when it is not running. Returns what went wrong, or null. What only a person
 * can do afterwards (macOS permissions) shows up in the status as `needs`.
 */
export async function runScreenSetup(deps: ScreenSetupDeps): Promise<ScreenSetupError | null> {
  const release = SCREEN_HOST_RELEASE[deps.platform];
  if (!release || !isSupportedScreenHost(deps.platform, deps.arch)) return 'platform';
  // The person chose this: from now on naru starts the program with itself and stops it with itself.
  await deps.chooseOn();
  let status = await deps.status();
  if (running(status)) return (await deps.startHost(false)) ? null : 'start';
  const fresh = status.state === 'not-installed';

  if (status.state === 'not-installed') {
    deps.onStep('verify');
    // The bytes that are checked here are the bytes that run: they go to a private temp folder.
    const file = await deps.readBundled(release.file).catch(() => null);
    if (!file || createHash('sha256').update(file).digest('hex') !== release.sha256) return 'checksum';

    const dir = await deps.tempDir();
    try {
      const saved = path.join(dir, release.file);
      await fs.writeFile(saved, file);
      const failed = deps.platform === 'darwin'
        ? await installOnMac(deps, release, saved, dir)
        : await installOnWindows(deps, release, saved);
      if (failed) return failed;
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  deps.onStep('start');
  if (!deps.installPaths.some((file) => deps.exists(file))) return 'install';
  return (await deps.startHost(fresh && deps.platform === 'darwin')) ? null : 'start';
}

function run(file: string, args: string[], options: { timeoutMs?: number; env?: Record<string, string> } = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile(file, args, {
      timeout: options.timeoutMs ?? 60_000,
      windowsHide: true,
      maxBuffer: 1024 * 1024,
      env: { ...process.env, ...options.env },
    }, (error, stdout, stderr) => {
      const code = !error ? 0 : typeof error.code === 'number' ? error.code : 1;
      resolve({ code, out: `${stdout}\n${stderr}` });
    });
  });
}

export function realScreenSetupDeps(): Omit<ScreenSetupDeps, 'onStep'> {
  const host = realScreenHostDeps();
  return {
    platform: process.platform,
    arch: process.arch,
    status: () => getComputerScreenStatus(),
    readBundled: (file) => fs.readFile(path.join(SCREEN_HOST_DIR, file)),
    run,
    chooseOn: () => host.writeChoice(true),
    startHost: (showWindow) => startScreenHost(host, { showWindow }),
    exists: existsSync,
    installPaths: screenHostInstallPaths(process.platform),
    tempDir: () => fs.mkdtemp(path.join(os.tmpdir(), 'naru-screen-')),
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}

/** The macOS settings pages where a person switches the two permissions on, by what is missing. */
const PERMISSION_PANES: Partial<Record<ComputerScreenNeed, string>> = {
  'screen-recording': 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
  accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
};

// Accessibility first: the program sees that switch at once, so the next page can follow by
// itself. Screen Recording is only seen after the program reopens, which macOS offers right
// after that switch ("종료 및 다시 열기") — so it comes last and ends the setup.
const PERMISSION_ORDER: ComputerScreenNeed[] = ['accessibility', 'screen-recording'];

/** The settings page for the permission to switch on next on a Mac; null when there is none to open. */
export function screenPermissionPane(status: Pick<ComputerScreenStatus, 'platform' | 'state' | 'needs'>): string | null {
  if (status.platform !== 'darwin' || status.state !== 'needs-action') return null;
  const need = PERMISSION_ORDER.find((item) => status.needs.includes(item));
  return need ? PERMISSION_PANES[need] ?? null : null;
}

type PermissionDeps = Pick<ScreenSetupDeps, 'status' | 'run' | 'wait'>;
const PERMISSION_WATCH_MS = 3000;
const PERMISSION_WATCH_TRIES = 200; // ten minutes
let permissionWatch: Promise<void> | null = null;

/**
 * Puts the settings page for what is missing on this Mac's screen, and when that switch goes
 * on, the page for the next one — so the person only flips switches. Nothing can flip them
 * for a person (macOS keeps these two for people). Each page is opened once; the watch ends
 * when nothing is missing, or after ten minutes.
 */
export async function followScreenPermissions(deps: PermissionDeps): Promise<boolean> {
  let shown: string | null = null;
  for (let attempt = 0; attempt < PERMISSION_WATCH_TRIES; attempt += 1) {
    const pane = screenPermissionPane(await deps.status());
    if (!pane) return shown !== null;
    if (pane !== shown) {
      if ((await deps.run('/usr/bin/open', [pane])).code !== 0) return shown !== null;
      shown = pane;
    }
    await deps.wait(PERMISSION_WATCH_MS);
  }
  return shown !== null;
}

/**
 * [권한 창 열기], and the end of [켜기] on a Mac: opens the first page now and keeps following
 * in the background. A watch that is already running shows its current page again.
 */
export async function openScreenPermissionPane(
  deps: PermissionDeps = { status: () => getComputerScreenStatus(), run, wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) },
): Promise<boolean> {
  const pane = screenPermissionPane(await deps.status());
  if (!pane) return false;
  if (permissionWatch) return (await deps.run('/usr/bin/open', [pane])).code === 0;
  permissionWatch = followScreenPermissions(deps).then(() => undefined, () => undefined).finally(() => {
    permissionWatch = null;
  });
  return true;
}

/** The macOS Login Items page, where a person switches TailRemote's own start at sign-in off (§13). */
export const LOGIN_ITEMS_PANE = 'x-apple.systempreferences:com.apple.LoginItems-Settings.extension';

/** Opens Login Items on this Mac's screen; false anywhere else. */
export async function openLoginItemsPane(deps: Pick<ScreenSetupDeps, 'run'> & { platform?: NodeJS.Platform } = { run }): Promise<boolean> {
  if ((deps.platform ?? process.platform) !== 'darwin') return false;
  return (await deps.run('/usr/bin/open', [LOGIN_ITEMS_PANE])).code === 0;
}

/** Tests only: waits for the background watch to end. */
export async function settleScreenPermissionWatchForTests(): Promise<void> {
  await permissionWatch;
}

const IDLE: ScreenSetupState = { state: 'idle', step: null, error: null };
let current: ScreenSetupState = IDLE;
let job: Promise<void> | null = null;

/** Where "화면 공유 켜기" stands on this computer. */
export function computerScreenSetupState(): ScreenSetupState {
  return current;
}

/** Starts the setup unless one is running; the answer is the state right after starting. */
export function startComputerScreenSetup(deps: Omit<ScreenSetupDeps, 'onStep'> = realScreenSetupDeps()): ScreenSetupState {
  if (job) return current;
  current = { state: 'working', step: null, error: null };
  job = runScreenSetup({ ...deps, onStep: (step) => { current = { state: 'working', step, error: null }; } })
    .then((error) => {
      current = error ? { state: 'failed', step: current.step, error } : IDLE;
      // A Mac that is installed but not yet allowed: show the settings page without being asked.
      if (!error && deps.platform === 'darwin') void openScreenPermissionPane({ status: deps.status, run: deps.run, wait: deps.wait }).catch(() => false);
    })
    .catch(() => {
      current = { state: 'failed', step: current.step, error: 'install' };
    })
    .finally(() => {
      job = null;
    });
  return current;
}

/** Tests only: waits for the running setup and forgets its result. */
export async function settleComputerScreenSetupForTests(): Promise<ScreenSetupState> {
  await job;
  const last = current;
  current = IDLE;
  return last;
}
