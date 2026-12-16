/**
 * naru: the folder browser's "common places" (home, desktop, downloads,
 * documents) for the computer this server runs on.
 *
 * A person who is not used to computers knows "the desktop" but not its path,
 * and on Windows the desktop often is not `%USERPROFILE%\Desktop` at all:
 * OneDrive backup moves it to `OneDrive\Desktop` (or `OneDrive\바탕 화면`).
 * Windows records the real place in the registry's User Shell Folders, so
 * that is read first; Linux keeps it in `~/.config/user-dirs.dirs`. The
 * server answers, not the browser, because the browsed computer may be
 * another one on the Tailscale network.
 */
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type KnownFolderId = 'home' | 'desktop' | 'downloads' | 'documents';

export type KnownFolder = { id: KnownFolderId; path: string };

export type KnownFolderEnvironment = {
  platform: NodeJS.Platform;
  homePath: string;
  env: Record<string, string | undefined>;
  isDirectory(candidatePath: string): Promise<boolean>;
  /** Windows only: `reg query` output of User Shell Folders, or null. */
  readShellFolders(): Promise<string | null>;
  /** Linux only: contents of ~/.config/user-dirs.dirs, or null. */
  readUserDirs(): Promise<string | null>;
};

const SHELL_FOLDERS_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders';

// Value names Windows uses in User Shell Folders.
const WINDOWS_VALUE_NAMES: Record<Exclude<KnownFolderId, 'home'>, string[]> = {
  desktop: ['Desktop'],
  downloads: ['{374DE290-123F-4565-9164-39C4925E467B}'],
  documents: ['Personal'],
};

const XDG_NAMES: Record<Exclude<KnownFolderId, 'home'>, string> = {
  desktop: 'XDG_DESKTOP_DIR',
  downloads: 'XDG_DOWNLOAD_DIR',
  documents: 'XDG_DOCUMENTS_DIR',
};

const DEFAULT_FOLDER_NAMES: Record<Exclude<KnownFolderId, 'home'>, string[]> = {
  desktop: ['Desktop', '바탕 화면', '바탕화면'],
  downloads: ['Downloads', '다운로드'],
  documents: ['Documents', '문서'],
};

function expandWindowsVariables(value: string, env: KnownFolderEnvironment['env']): string {
  return value.replace(/%([^%]+)%/g, (whole, name: string) => {
    const match = Object.keys(env).find((key) => key.toLowerCase() === name.toLowerCase());
    return match && env[match] ? String(env[match]) : whole;
  });
}

/** Reads `name    REG_EXPAND_SZ    value` lines from `reg query` output. */
export function parseShellFolders(output: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const line of output.split(/\r?\n/)) {
    const match = /^\s+(\S.*?)\s+REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/.exec(line);
    if (match) values.set(match[1].toLowerCase(), match[2]);
  }
  return values;
}

/** Reads `XDG_DESKTOP_DIR="$HOME/Desktop"` lines from user-dirs.dirs. */
export function parseUserDirs(contents: string, homePath: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const line of contents.split(/\r?\n/)) {
    const match = /^\s*(XDG_[A-Z]+_DIR)\s*=\s*"(.*)"\s*$/.exec(line);
    if (!match) continue;
    const value = match[2].replace(/^\$HOME(?=\/|$)/, homePath);
    // A dir set to $HOME itself means "not used".
    if (path.isAbsolute(value) && path.resolve(value) !== path.resolve(homePath)) {
      values.set(match[1], value);
    }
  }
  return values;
}

export async function findKnownFolders(environment: KnownFolderEnvironment): Promise<KnownFolder[]> {
  const { platform, homePath, env } = environment;
  const result: KnownFolder[] = [{ id: 'home', path: homePath }];

  let shellFolders = new Map<string, string>();
  let userDirs = new Map<string, string>();
  if (platform === 'win32') {
    const output = await environment.readShellFolders().catch(() => null);
    if (output) shellFolders = parseShellFolders(output);
  } else if (platform === 'linux') {
    const contents = await environment.readUserDirs().catch(() => null);
    if (contents) userDirs = parseUserDirs(contents, homePath);
  }

  const oneDriveRoots = platform === 'win32'
    ? [...new Set([env.OneDrive, env.OneDriveConsumer, env.OneDriveCommercial, path.join(homePath, 'OneDrive')]
      .filter((root): root is string => Boolean(root)))]
    : [];

  for (const id of ['desktop', 'downloads', 'documents'] as const) {
    const candidates: string[] = [];
    for (const valueName of WINDOWS_VALUE_NAMES[id]) {
      const raw = shellFolders.get(valueName.toLowerCase());
      if (raw) candidates.push(expandWindowsVariables(raw, env));
    }
    const xdg = userDirs.get(XDG_NAMES[id]);
    if (xdg) candidates.push(xdg);
    for (const name of DEFAULT_FOLDER_NAMES[id]) {
      candidates.push(path.join(homePath, name));
    }
    for (const root of oneDriveRoots) {
      for (const name of DEFAULT_FOLDER_NAMES[id]) candidates.push(path.join(root, name));
    }

    for (const candidate of candidates) {
      if (candidate.includes('%')) continue; // an unexpanded variable
      if (await environment.isDirectory(candidate).catch(() => false)) {
        result.push({ id, path: candidate });
        break;
      }
    }
  }

  return result;
}

// `reg` writes in the console code page (CP949 on Korean Windows), which
// garbles `OneDrive\바탕 화면`; switching the console to UTF-8 first keeps it.
function readWindowsShellFolders(): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      process.env.ComSpec || 'cmd.exe',
      ['/d', '/s', '/c', `"chcp 65001>nul & reg query "${SHELL_FOLDERS_KEY}""`],
      { timeout: 4000, windowsHide: true, encoding: 'utf8', windowsVerbatimArguments: true },
      (error, stdout) => resolve(error ? null : stdout),
    );
  });
}

const CACHE_MILLISECONDS = 60_000;
let cached: { at: number; homePath: string; value: Promise<KnownFolder[]> } | null = null;

/** The common places of this computer, cached for a minute. */
export function getKnownFolders(homePath: string = os.homedir()): Promise<KnownFolder[]> {
  const now = Date.now();
  if (cached && cached.homePath === homePath && now - cached.at < CACHE_MILLISECONDS) {
    return cached.value;
  }
  const value = findKnownFolders({
    platform: process.platform,
    homePath,
    env: process.env,
    isDirectory: async (candidatePath) => (await fs.stat(candidatePath)).isDirectory(),
    readShellFolders: readWindowsShellFolders,
    readUserDirs: () => fs.readFile(path.join(homePath, '.config', 'user-dirs.dirs'), 'utf8'),
  })
    // The browser shows real paths, so the shortcut of the open folder can be marked.
    .then((places) => Promise.all(places.map(async (place) => ({
      ...place,
      path: await fs.realpath(place.path).catch(() => place.path),
    }))))
    .catch(() => [{ id: 'home' as const, path: homePath }]);
  cached = { at: now, homePath, value };
  return value;
}
