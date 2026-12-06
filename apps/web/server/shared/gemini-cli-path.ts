import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_AGY_COMMAND = 'agy';

export type ResolveGeminiCliPathDependencies = {
  existsSync?: typeof fs.existsSync;
  env?: NodeJS.ProcessEnv;
  homedir?: () => string;
  execPath?: string;
  platform?: NodeJS.Platform;
};

function stripWrappingQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith('\'') && trimmed.endsWith('\''))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function readEnvInsensitive(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const match = Object.keys(env).find((entry) => entry.toLowerCase() === key.toLowerCase());
  return match ? env[match] : undefined;
}

function getPathApi(platform: NodeJS.Platform) {
  return platform === 'win32' ? path.win32 : path.posix;
}

function getCandidateExecutableNames(platform: NodeJS.Platform): string[] {
  return platform === 'win32'
    ? ['agy.exe', 'agy.cmd', 'agy.bat']
    : ['agy'];
}

function findInDirectory(
  directory: string,
  platform: NodeJS.Platform,
  existsSync: typeof fs.existsSync,
): string | null {
  if (!directory) {
    return null;
  }
  const pathApi = getPathApi(platform);
  for (const name of getCandidateExecutableNames(platform)) {
    const candidate = pathApi.join(directory, name);
    try {
      if (existsSync(candidate)) {
        return candidate;
      }
    } catch {
      // Ignore unreadable directories.
    }
  }
  return null;
}

/**
 * Resolves the Google Antigravity CLI (`agy`) executable path across macOS,
 * Linux, and Windows, including standard install directories that service
 * managers (Windows Task Scheduler, macOS LaunchAgent) often omit from PATH.
 *
 * When `AGY_PATH` is explicitly configured it is returned verbatim. The old
 * `GEMINI_PATH` alias is gone: naru no longer runs the retired Gemini CLI
 * (specs/gemini-agy.md E-2).
 */
export function resolveGeminiCliPath(
  configuredPath: string | undefined = process.env.AGY_PATH,
  dependencies: ResolveGeminiCliPathDependencies = {},
): string {
  const explicit = stripWrappingQuotes(configuredPath || '');
  if (explicit) {
    return explicit;
  }

  const platform = dependencies.platform ?? process.platform;
  const env = dependencies.env ?? process.env;
  const existsSync = dependencies.existsSync ?? fs.existsSync;
  const home = (dependencies.homedir ?? os.homedir)();
  const pathApi = getPathApi(platform);
  const pathDelimiter = platform === 'win32' ? ';' : ':';

  const currentPath = readEnvInsensitive(env, 'PATH') || '';
  const pathDirs = currentPath.split(pathDelimiter).map((entry) => entry.trim()).filter(Boolean);
  for (const dir of pathDirs) {
    const found = findInDirectory(dir, platform, existsSync);
    if (found) {
      return found;
    }
  }

  const localAppData = readEnvInsensitive(env, 'LOCALAPPDATA')?.trim();
  const appData = readEnvInsensitive(env, 'APPDATA')?.trim();

  const fallbackDirs = platform === 'win32'
    ? [
      localAppData ? pathApi.join(localAppData, 'agy', 'bin') : '',
      pathApi.join(home, 'AppData', 'Local', 'agy', 'bin'),
      pathApi.join(home, '.local', 'bin'),
      pathApi.join(home, '.gemini', 'antigravity-cli', 'bin'),
      localAppData ? pathApi.join(localAppData, 'Programs', 'antigravity') : '',
      appData ? pathApi.join(appData, 'npm') : '',
    ]
    : [
      pathApi.join(home, '.local', 'bin'),
      pathApi.join(home, '.gemini', 'antigravity-cli', 'bin'),
      '/opt/homebrew/bin',
      '/usr/local/bin',
    ];

  const seen = new Set<string>();
  for (const dir of fallbackDirs) {
    if (!dir) {
      continue;
    }
    const normalized = platform === 'win32' ? dir.toLowerCase() : dir;
    if (seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);

    const found = findInDirectory(dir, platform, existsSync);
    if (found) {
      return found;
    }
  }

  return DEFAULT_AGY_COMMAND;
}

/**
 * Ensures the directory containing a resolved CLI executable is present in PATH.
 */
export function withCliDirOnPath(
  env: NodeJS.ProcessEnv,
  cliPath: string,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const pathApi = getPathApi(platform);
  if (!cliPath.includes('/') && !cliPath.includes('\\')) {
    return env;
  }

  const cliDir = pathApi.dirname(cliPath);
  if (!cliDir || cliDir === '.') {
    return env;
  }

  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') || 'PATH';
  const delimiter = platform === 'win32' ? ';' : ':';
  const current = env[pathKey] || '';
  const entries = current.split(delimiter).filter(Boolean);
  const normalizedTarget = platform === 'win32' ? cliDir.toLowerCase() : cliDir;
  const alreadyPresent = entries.some((entry) => (
    (platform === 'win32' ? entry.toLowerCase() : entry) === normalizedTarget
  ));

  if (alreadyPresent) {
    return env;
  }

  return {
    ...env,
    [pathKey]: current ? `${cliDir}${delimiter}${current}` : cliDir,
  };
}
