import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import JSZip from 'jszip';

import { deckPluginDir } from './deck.service.js';

/**
 * naru (M15, docs/specs/deck.md §12.1): the deck plugin follows naru's updates.
 *
 * Every computer runs naru from its own clone, and Settings > Update brings the clone (with
 * apps/deck) to the same commit and restarts the server. On start the server compares the
 * plugin in the clone with the one in the Elgato app's Plugins folder; when the clone's is
 * newer it packs a .streamDeckPlugin and installs it. Only the plugin moves: each computer's
 * Elgato profiles (which key where, what each opens) stay its own.
 *
 * Windows: the server closes the Elgato app, puts the new folder in place and starts the app
 * again (about ten seconds of blank deck). Opening the file instead made the Elgato app show an
 * "install?" window on that computer's screen and wait for a click (RM, 2026-11-16: nine
 * minutes, then it failed because a program the plugin had started still had the plugin folder
 * as its current folder). macOS: the file is opened (no deck there yet).
 *
 * Computers without the plugin are left alone (the first install is install-windows.ps1).
 * The plugin only changes when its manifest Version goes up.
 */

const PLUGIN_ID = 'com.naru.deck.sdPlugin';
/** Do not open the same version again within this time (Elgato still installing, or the user said no). */
const RETRY_MS = 30 * 60_000;

export type DeckPluginSyncResult =
  | { action: 'not-installed' | 'no-source' | 'up-to-date'; installed: string | null; source: string | null }
  | { action: 'recently-tried' | 'opened' | 'installed' | 'failed'; installed: string | null; source: string | null; file?: string; how?: string; error?: string };

export function pluginVersion(dir: string): string | null {
  try {
    const version = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))?.Version;
    return typeof version === 'string' && version.trim() ? version.trim() : null;
  } catch {
    return null;
  }
}

/** a > b for dotted versions (0.6.0.0 > 0.5.10.0). */
export function isNewer(a: string, b: string): boolean {
  const pa = a.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0);
  }
  return false;
}

/** The plugin folder as Elgato installs it: the clone's files (no logs, no node_modules) + `ws` from naru's own node_modules. */
export async function packDeckPlugin(sourceDir: string, wsDir: string, outFile: string): Promise<string> {
  const zip = new JSZip();
  const add = (from: string, to: string, skip: (rel: string) => boolean) => {
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
      const rel = path.posix.join(to, entry.name);
      if (skip(rel)) continue;
      const full = path.join(from, entry.name);
      if (entry.isDirectory()) add(full, rel, skip);
      else if (entry.isFile()) zip.file(rel, fs.readFileSync(full));
    }
  };
  add(sourceDir, PLUGIN_ID, (rel) => /^[^/]+\/(logs|node_modules)(\/|$)/.test(rel));
  if (!fs.existsSync(path.join(wsDir, 'package.json'))) throw new Error(`ws is missing at ${wsDir}`);
  add(wsDir, `${PLUGIN_ID}/node_modules/ws`, (rel) => /\/(test|bench|\.github)(\/|$)/.test(rel.slice(`${PLUGIN_ID}/node_modules/ws`.length)));
  const data = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, data);
  return outFile;
}

async function extractInto(zipData: Buffer, parentDir: string): Promise<void> {
  const zip = await JSZip.loadAsync(zipData);
  for (const [name, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    const parts = name.split('/');
    if (parts.some((part) => part === '..' || part === '')) throw new Error(`bad path in plugin file: ${name}`);
    const target = path.join(parentDir, ...parts);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, await entry.async('nodebuffer'));
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export type ElgatoProcess = { running(): Promise<boolean>; stop(): Promise<void>; start(): void };

/** The Elgato app on Windows: tasklist (a quoted CSV row = running), taskkill, and a hidden start as at logon. */
export function windowsElgato(exe = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Elgato', 'StreamDeck', 'StreamDeck.exe')): ElgatoProcess {
  const run = (command: string, args: string[]) => new Promise<string>((resolve) => {
    execFile(command, args, { windowsHide: true, timeout: 10_000, cwd: os.homedir() }, (_error, stdout) => resolve(String(stdout || '')));
  });
  const running = async () => (await run('tasklist', ['/FO', 'CSV', '/NH', '/FI', 'IMAGENAME eq StreamDeck.exe'])).trimStart().startsWith('"');
  return {
    running,
    async stop() {
      await run('taskkill', ['/IM', 'StreamDeck.exe', '/F']);
      for (let i = 0; i < 30 && (await running()); i += 1) await sleep(500);
      await sleep(1500); // its plugins (node) go with it
    },
    start() {
      spawn(exe, ['--runinbk'], { detached: true, stdio: 'ignore', windowsHide: true, cwd: path.dirname(exe) }).unref();
    },
  };
}

/**
 * Windows: Elgato closed → the old folder moved to `backupDir` (or, when something still holds
 * it, overwritten in place) → the new one unpacked → Elgato started again if it was running.
 */
export async function installOnWindows(file: string, { pluginsDir = path.dirname(deckPluginDir()), backupDir, elgato = windowsElgato(), stamp = new Date().toISOString().replace(/[:.]/g, '-') }: { pluginsDir?: string; backupDir: string; elgato?: ElgatoProcess; stamp?: string }): Promise<'replaced' | 'overwritten'> {
  const wasRunning = await elgato.running();
  if (wasRunning) await elgato.stop();
  try {
    const dir = path.join(pluginsDir, PLUGIN_ID);
    let mode: 'replaced' | 'overwritten' = 'replaced';
    if (fs.existsSync(dir)) {
      fs.mkdirSync(backupDir, { recursive: true });
      const old = path.join(backupDir, `${PLUGIN_ID}-${pluginVersion(dir) ?? 'old'}-${stamp}`);
      let moved = false;
      for (let i = 0; i < 5 && !moved; i += 1) {
        try { fs.renameSync(dir, old); moved = true; } catch { await sleep(1000); }
      }
      if (!moved) {
        // A program still has it as its current folder: keep a copy aside, write over it.
        fs.cpSync(dir, old, { recursive: true, filter: (from) => !/[\\/]logs([\\/]|$)/.test(from.slice(dir.length)) });
        mode = 'overwritten';
      }
    }
    await extractInto(fs.readFileSync(file), pluginsDir);
    return mode;
  } finally {
    if (wasRunning) elgato.start();
  }
}

/** Hands the file to the Elgato app the way a double click does. */
export function openWithElgato(file: string, platform = process.platform): Promise<void> {
  const [command, args] = platform === 'win32' ? ['explorer.exe', [file]] : ['open', [file]];
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', reject);
    // explorer.exe exits 1 even when it opened the file; only a failed start counts.
    child.on('spawn', () => { child.unref(); resolve(); });
  });
}

type SyncOptions = {
  sourceDir: string;
  wsDir: string;
  installedDir?: string;
  dataDir?: string;
  now?: number;
  /** Puts the packed plugin in place; returns how (Windows: installOnWindows, macOS: open the file). */
  install?: (file: string) => Promise<string>;
};

export async function syncDeckPlugin({ sourceDir, wsDir, installedDir = deckPluginDir(), dataDir = path.join(os.homedir(), '.cloudcli'), now = Date.now(), install }: SyncOptions): Promise<DeckPluginSyncResult> {
  const put = install ?? (process.platform === 'win32'
    ? (file: string) => installOnWindows(file, { pluginsDir: path.dirname(installedDir), backupDir: path.join(dataDir, 'deck', 'backup') })
    : async (file: string) => { await openWithElgato(file); return 'opened'; });
  const installed = pluginVersion(installedDir);
  const source = pluginVersion(sourceDir);
  if (!installed) return { action: 'not-installed', installed, source };
  if (!source) return { action: 'no-source', installed, source };
  if (!isNewer(source, installed)) return { action: 'up-to-date', installed, source };

  const stateFile = path.join(dataDir, 'deck-plugin-sync.json');
  let last: { version?: string; at?: number } = {};
  try { last = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { /* first time */ }
  if (last.version === source && typeof last.at === 'number' && now - last.at < RETRY_MS) return { action: 'recently-tried', installed, source };

  const file = path.join(dataDir, 'deck', `com.naru.deck-${source}.streamDeckPlugin`);
  try {
    await packDeckPlugin(sourceDir, wsDir, file);
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify({ version: source, at: now, from: installed }));
    const how = await put(file);
    if (how === 'opened') return { action: 'opened', installed, source, file };
    const now2 = pluginVersion(installedDir);
    if (now2 !== source) throw new Error(`still ${now2} after installing ${source}`);
    return { action: 'installed', installed, source, file, how };
  } catch (error) {
    return { action: 'failed', installed, source, file, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Server start: wait for the Elgato app (it starts at logon too), then sync once. */
export function startDeckPluginSync(appRoot: string, delayMs = 45_000): void {
  if (process.platform !== 'win32' && process.platform !== 'darwin') return;
  const timer = setTimeout(() => {
    syncDeckPlugin({
      sourceDir: path.resolve(appRoot, '..', 'deck', 'plugin', PLUGIN_ID),
      wsDir: path.join(appRoot, 'node_modules', 'ws'),
    }).then((result) => {
      if (result.action === 'installed') console.log(`[naru] Deck plugin ${result.installed} -> ${result.source}: installed (${result.how}), Elgato restarted`);
      else if (result.action === 'opened') console.log(`[naru] Deck plugin ${result.installed} -> ${result.source}: handed to the Elgato app (${result.file})`);
      else if (result.action === 'failed') console.warn(`[naru] Deck plugin update ${result.installed} -> ${result.source} failed: ${result.error}`);
    }).catch((error) => console.warn('[naru] Deck plugin sync failed:', error));
  }, delayMs);
  timer.unref?.();
}
