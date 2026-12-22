import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * naru (docs/specs/computer-screen.md): the header's [Remote] button shows this
 * computer's whole screen through TailRemote (AGPL-3.0, its official release shipped
 * unmodified in screen-host/; naru starts and stops it with itself, computer-screen.lifecycle). TailRemote serves its own viewer page at
 * https://<this computer>.ts.net:7443 over the tailnet, and answers a status question on
 * loopback. This module only asks that question, so the pane knows whether to show the
 * viewer or the setup guide. naru never sees the screen itself.
 */

/** TailRemote's loopback API (the same one its own `tailremote status` command reads). */
export const SCREEN_HOST_STATUS_URL = 'http://127.0.0.1:17581/api/status';
/** Loopback management capability header required by TailRemote v2.3.0+. */
export const SCREEN_HOST_LOCAL_KEY_HEADER = 'X-TailRemote-Local';
const LOCAL_KEY_PATTERN = /^[0-9a-f]{64}$/;
const PROBE_TIMEOUT_MS = 2500;

export type ComputerScreenNeed = 'screen-recording' | 'accessibility' | 'network' | 'display';
export type ComputerScreenState = 'unsupported' | 'not-installed' | 'stopped' | 'needs-action' | 'ready';

export type ComputerScreenStatus = {
  state: ComputerScreenState;
  platform: NodeJS.Platform;
  /** The viewer page, only while TailRemote says its tailnet address is up. */
  url: string | null;
  version: string | null;
  /** What is still missing, in the order the person meets it. */
  needs: ComputerScreenNeed[];
  /**
   * macOS: TailRemote is still a login item, so it would start at sign-in without naru. Only the
   * person can switch that off (System Settings › Login Items); naru shows where (§13).
   */
  selfStarts: boolean;
};

type HostReading = Pick<ComputerScreenStatus, 'url' | 'version' | 'needs' | 'selfStarts'>;

// Only a tailnet HTTPS address on TailRemote's port may be shown in the pane.
const VIEWER_URL = /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net:7443\/?$/i;

export function isSupportedScreenHost(platform: NodeJS.Platform, arch: string): boolean {
  return (platform === 'darwin' && arch === 'arm64') || (platform === 'win32' && arch === 'x64');
}

/**
 * Reads TailRemote's status answer. Returns null when the answer is not TailRemote's
 * (something else is listening on that port).
 */
export function readScreenHostStatus(body: unknown, platform: NodeJS.Platform): HostReading | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const status = body as Record<string, unknown>;
  if (!('displays' in status) && !('update' in status) && !('screenRecording' in status)) return null;

  const rawUrl = typeof status.url === 'string' ? status.url.trim() : '';
  const url = VIEWER_URL.test(rawUrl) ? rawUrl.replace(/\/$/, '') : null;
  const update = status.update && typeof status.update === 'object' ? status.update as Record<string, unknown> : {};
  const version = [update.current, update.currentVersion].find((value): value is string => typeof value === 'string' && value.length > 0) ?? null;

  const needs: ComputerScreenNeed[] = [];
  // Only macOS reports these two permissions; Windows needs neither.
  if (platform === 'darwin') {
    if (status.screenRecording !== true) needs.push('screen-recording');
    if (status.accessibility !== true) needs.push('accessibility');
  }
  if (!url || (typeof status.networkError === 'string' && status.networkError)) needs.push('network');
  if (Array.isArray(status.displays) && status.displays.length === 0) needs.push('display');
  const selfStarts = platform === 'darwin' && status.launchAtLogin === true;
  return { url, version: version ? version.slice(0, 32) : null, needs, selfStarts };
}

/** Where TailRemote installs itself (macOS: the app; Windows: its default folders). */
export function screenHostInstallPaths(platform: NodeJS.Platform, env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): string[] {
  if (platform === 'darwin') {
    return ['/Applications/TailRemote.app', path.join(home, 'Applications', 'TailRemote.app')];
  }
  if (platform === 'win32') {
    const roots = [env.ProgramFiles, env.ProgramW6432, env.LOCALAPPDATA ? path.win32.join(env.LOCALAPPDATA, 'Programs') : undefined];
    return [...new Set(roots.filter((root): root is string => Boolean(root)).map((root) => path.win32.join(root, 'TailRemote', 'TailRemote.exe')))];
  }
  return [];
}

/** Where TailRemote v2.3.0+ writes its per-boot loopback capability key (`local.key`). */
export function screenHostLocalKeyPath(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir(),
): string | null {
  if (platform === 'darwin') {
    const override = env.TAILREMOTE_SETTINGS_PATH?.trim();
    if (override) return path.join(path.dirname(override), 'local.key');
    return path.join(home, 'Library', 'Application Support', 'TailRemote', 'local.key');
  }
  if (platform === 'win32') {
    const root = env.ProgramData || env.ALLUSERSPROFILE || 'C:\\ProgramData';
    return path.win32.join(root, 'TailRemote', 'local.key');
  }
  return null;
}

/** Reads TailRemote's loopback capability key when present (returns null for older TailRemote or when absent). */
export function readScreenHostLocalKey(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir(),
  readFile: (file: string) => string = (file) => readFileSync(file, 'utf8'),
): string | null {
  const keyPath = screenHostLocalKeyPath(platform, env, home);
  if (!keyPath) return null;
  try {
    const trimmed = readFile(keyPath).trim();
    return LOCAL_KEY_PATTERN.test(trimmed) ? trimmed : null;
  } catch {
    return null;
  }
}

type StatusDeps = {
  platform?: NodeJS.Platform;
  arch?: string;
  /** Asks TailRemote for its status: the parsed JSON, or null when nothing answers. */
  probe?: () => Promise<unknown>;
  exists?: (file: string) => boolean;
};

export async function probeScreenHost(
  url: string = SCREEN_HOST_STATUS_URL,
  localKey: string | null = readScreenHostLocalKey(),
): Promise<unknown> {
  try {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (localKey) headers[SCREEN_HOST_LOCAL_KEY_HEADER] = localKey;
    const response = await fetch(url, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS), headers });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

export async function getComputerScreenStatus(deps: StatusDeps = {}): Promise<ComputerScreenStatus> {
  const platform = deps.platform ?? process.platform;
  const arch = deps.arch ?? process.arch;
  const blank = { platform, url: null, version: null, needs: [] as ComputerScreenNeed[], selfStarts: false };
  if (!isSupportedScreenHost(platform, arch)) return { state: 'unsupported', ...blank };

  const reading = readScreenHostStatus(await (deps.probe ?? probeScreenHost)(), platform);
  if (reading) {
    return { state: reading.needs.length ? 'needs-action' : 'ready', platform, ...reading };
  }
  const exists = deps.exists ?? existsSync;
  const installed = screenHostInstallPaths(platform).some((file) => exists(file));
  return { state: installed ? 'stopped' : 'not-installed', ...blank };
}
