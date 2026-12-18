import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * naru (ai-cli-install): the folders the official per-user installers put the AI
 * CLIs in. Claude Code's native installer and Antigravity's `agy` installer write
 * to these without an administrator password; the running naru server started
 * before they existed, so its PATH does not have them yet.
 */
export function userCliDirs(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir(),
): string[] {
  if (platform === 'win32') {
    const localAppData = readEnvInsensitive(env, 'LOCALAPPDATA')?.trim();
    return [
      path.win32.join(home, '.local', 'bin'),
      localAppData ? path.win32.join(localAppData, 'agy', 'bin') : path.win32.join(home, 'AppData', 'Local', 'agy', 'bin'),
    ];
  }
  return [path.posix.join(home, '.local', 'bin')];
}

function readEnvInsensitive(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const match = Object.keys(env).find((entry) => entry.toLowerCase() === key.toLowerCase());
  return match ? env[match] : undefined;
}

export type EnsureUserCliDirsDependencies = {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  home?: string;
  existsSync?: (target: string) => boolean;
};

/**
 * Adds every existing user CLI folder that PATH lacks to the end of this
 * process's PATH, so a CLI installed while naru runs is found by the status
 * checks and by every child process without restarting the server. Appending
 * (not prepending) keeps whichever copy the computer already preferred.
 * Returns the folders it added.
 */
export function ensureUserCliDirsOnPath(dependencies: EnsureUserCliDirsDependencies = {}): string[] {
  const platform = dependencies.platform ?? process.platform;
  const env = dependencies.env ?? process.env;
  const existsSync = dependencies.existsSync ?? fs.existsSync;
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'PATH';
  const delimiter = platform === 'win32' ? ';' : ':';
  const normalize = (entry: string) => (platform === 'win32' ? entry.toLowerCase().replace(/[\\/]+$/, '') : entry.replace(/\/+$/, ''));
  const current = (env[pathKey] ?? '').split(delimiter).filter(Boolean);
  const seen = new Set(current.map(normalize));
  const added = userCliDirs(platform, env, dependencies.home).filter((dir) => {
    if (seen.has(normalize(dir)) || !existsSync(dir)) return false;
    seen.add(normalize(dir));
    return true;
  });
  if (added.length > 0) env[pathKey] = [...current, ...added].join(delimiter);
  return added;
}
