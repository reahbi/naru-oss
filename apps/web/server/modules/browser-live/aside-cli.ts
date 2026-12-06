import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * naru (naru-kit.md §4.4): whether this computer has the `aside` CLI. With it, web
 * work and login handoffs go to Aside first (the owner's setup); without it, they go
 * to naru's own browser (mcp__naru__browser_*).
 *
 * Cheap: a few `existsSync` calls over PATH and the known install places, nothing
 * is started. Cached for a minute, since it is read at every turn start.
 *
 * NARU_ASIDE_CLI (already read by aside-mcp.client.ts) wins: a bare name is looked
 * up on PATH, a path must exist — so pointing it at a missing file turns Aside off
 * for this server (test servers).
 */

type Env = Record<string, string | undefined>;

export type AsideCliOptions = {
  platform?: NodeJS.Platform;
  env?: Env;
  home?: string;
  exists?: (file: string) => boolean;
};

const CACHE_TTL_MS = 60_000;
let cache: { value: string | null; at: number } | null = null;

function pathFor(platform: NodeJS.Platform) {
  return platform === 'win32' ? path.win32 : path.posix;
}

function executableNames(name: string, platform: NodeJS.Platform, env: Env): string[] {
  if (platform !== 'win32' || path.win32.extname(name)) return [name];
  const exts = (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').map((ext) => ext.trim().toLowerCase()).filter(Boolean);
  return exts.map((ext) => `${name}${ext}`);
}

function searchPath(name: string, platform: NodeJS.Platform, env: Env, exists: (file: string) => boolean): string | null {
  const p = pathFor(platform);
  const raw = env.PATH ?? env.Path ?? '';
  for (const dir of raw.split(platform === 'win32' ? ';' : ':')) {
    if (!dir) continue;
    for (const file of executableNames(name, platform, env)) {
      const full = p.join(dir, file);
      if (exists(full)) return full;
    }
  }
  return null;
}

/** Where the Aside installer puts the CLI when it is not on this server's PATH. */
export function knownAsideLocations(platform: NodeJS.Platform = process.platform, env: Env = process.env, home: string = os.homedir()): string[] {
  const p = pathFor(platform);
  if (platform === 'win32') {
    const profile = env.USERPROFILE || home;
    return [
      p.join(profile, '.local', 'bin', 'aside.exe'),
      p.join(profile, '.local', 'bin', 'aside.cmd'),
    ];
  }
  const list = [p.join(home, '.local', 'bin', 'aside')];
  if (platform === 'darwin') list.push(p.join(home, '.aside', 'cli', 'Aside CLI.app', 'Contents', 'MacOS', 'aside'));
  return list;
}

/** The `aside` CLI to run, or null when this computer has none. */
export function findAsideCli(options: AsideCliOptions = {}): string | null {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const exists = options.exists ?? fs.existsSync;
  const override = (env.NARU_ASIDE_CLI || '').trim();
  if (override) {
    const p = pathFor(platform);
    if (p.isAbsolute(override) || override.includes('/') || override.includes('\\')) return exists(override) ? override : null;
    return searchPath(override, platform, env, exists);
  }
  return searchPath('aside', platform, env, exists)
    ?? knownAsideLocations(platform, env, options.home ?? os.homedir()).find((file) => exists(file))
    ?? null;
}

/** findAsideCli() for this server, remembered for a minute. */
export function asideCliPath(now: number = Date.now()): string | null {
  if (cache && now - cache.at < CACHE_TTL_MS) return cache.value;
  const value = findAsideCli();
  cache = { value, at: now };
  return value;
}

/** Whether Aside can be used on this computer (its CLI was found). */
export function isAsideAvailable(): boolean {
  return asideCliPath() !== null;
}

/** For tests: forget the cached answer. */
export function resetAsideCliCache(): void {
  cache = null;
}
