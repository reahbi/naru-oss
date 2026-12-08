import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { appConfigDb } from '@/modules/database/index.js';
import { findApplicationRoot, getModuleDirectory } from '@/shared/utils.js';

import { installOnWindows, packDeckPlugin, pluginVersion } from './deck-plugin-sync.js';
import { deckPluginDir, deckStatus, openDeckPluginDir } from './deck.service.js';

/**
 * naru (docs/specs/deck-universal.md §6.1, §7.1, D4):
 * Per-computer / per-device local deck settings, hardware & host detection,
 * first-time plugin installer, and strict installed-app whitelist validation.
 *
 * Security invariants (Fable review Critical #7):
 *  - Arbitrary shell executables (cmd, powershell, pwsh, bash, sh, zsh, wscript, mshta…) are NEVER allowed.
 *  - Custom `app` keys MUST resolve to an installed application discovered by the server on this computer.
 *  - Custom `url` keys accept only https:// or http://localhost / http://127.0.0.1.
 *  - Custom `window` keys remain strictly on the User PC Shortcut Surface (optional `bg` hex only).
 */

export type SummaryMode = 'physical-strip' | 'virtual-strip' | 'infobar-overlay' | 'full-overlay';
export type DeckCustomKeyKind = 'app' | 'window' | 'desktop' | 'naru-prompt' | 'naru-usage' | 'url';

export type DeckCustomKey = {
  id: string;
  screen: 'main' | 'naru';
  kind: DeckCustomKeyKind;
  label: string;
  /** Installed app id/path (for `app`), process image (for `window`), or URL (for `url`). */
  target?: string;
  /** For `naru-prompt`: target project folder path and exact prompt shown on the confirmation card. */
  projectPath?: string;
  prompt?: string;
  /** For `window`: optional neutral/custom hex background (2-zone boundary rule). */
  bg?: string;
  icon?: string;
};

export type DeckKnobAction = 'screen-bright' | 'volume' | 'sessions' | 'naru-nav' | 'none';

export type DeckLocalSettings = {
  deviceId: string;
  profileOverride: string | null;
  summaryMode: SummaryMode | null;
  pcToastOnPick: boolean;
  knobs: DeckKnobAction[];
  customKeys: DeckCustomKey[];
};

export type InstalledApp = {
  id: string;
  name: string;
  path: string;
};

export type DeckDetectResult = {
  platform: NodeJS.Platform;
  hostname: string;
  hosts: {
    elgatoApp: { installed: boolean; path: string | null };
    openDeck: { installed: boolean; path: string | null };
    deckBridge: { installed: boolean; path: string | null };
  };
  plugin: {
    installed: boolean;
    dir: string;
    version: string | null;
    bundledVersion: string | null;
    updateAvailable: boolean;
  };
  status: { pluginInstalled: boolean; seenAt: string | null; connected: boolean };
  supportedTiers: {
    tier1Hardware: string[];
    tier2Experimental: string[];
    tier3Deferred: string[];
  };
};

const SUMMARY_MODES = new Set<SummaryMode>(['physical-strip', 'virtual-strip', 'infobar-overlay', 'full-overlay']);
const KNOB_ACTIONS = new Set<DeckKnobAction>(['screen-bright', 'volume', 'sessions', 'naru-nav', 'none']);
const KEY_KINDS = new Set<DeckCustomKeyKind>(['app', 'window', 'desktop', 'naru-prompt', 'naru-usage', 'url']);
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const DEVICE_ID_RE = /^[a-zA-Z0-9._-]{1,64}$/;
const KEY_ID_RE = /^[a-zA-Z0-9._-]{1,48}$/;

/** Shell interpreters / script hosts that are strictly forbidden as app launch keys. */
const FORBIDDEN_EXECUTABLES = new Set([
  'cmd', 'cmd.exe', 'powershell', 'powershell.exe', 'pwsh', 'pwsh.exe',
  'bash', 'sh', 'zsh', 'fish', 'csh', 'ksh', 'dash',
  'wscript', 'wscript.exe', 'cscript', 'cscript.exe', 'mshta', 'mshta.exe',
  'rundll32', 'rundll32.exe', 'regsvr32', 'regsvr32.exe', 'certutil', 'certutil.exe',
  'terminal', 'terminal.app', 'iterm', 'iterm.app', 'windowsterminal', 'wt', 'wt.exe',
]);

export function sanitizeDeviceId(deviceId?: string | null): string {
  const raw = String(deviceId || 'default').trim();
  return DEVICE_ID_RE.test(raw) ? raw : 'default';
}

const localKey = (deviceId: string) => `deck.local.${sanitizeDeviceId(deviceId)}`;

export function defaultLocalSettings(deviceId = 'default'): DeckLocalSettings {
  return {
    deviceId: sanitizeDeviceId(deviceId),
    profileOverride: null,
    summaryMode: null,
    pcToastOnPick: false,
    knobs: ['screen-bright', 'volume', 'sessions', 'naru-nav'],
    customKeys: [],
  };
}

export function isForbiddenExecutable(target: string): boolean {
  const cleaned = target.trim().replace(/^["']|["']$/g, '');
  const base = path.basename(cleaned).toLowerCase();
  const stem = base.replace(/\.(exe|app|lnk|bat|cmd|ps1|sh|desktop)$/i, '');
  return FORBIDDEN_EXECUTABLES.has(base) || FORBIDDEN_EXECUTABLES.has(stem);
}

/**
 * Lists installed desktop applications on this computer for the `app` custom-key whitelist.
 * Never returns shell interpreters or script hosts.
 */
export function listInstalledApps(options: { platform?: NodeJS.Platform; dirs?: string[] } = {}): InstalledApp[] {
  const platform = options.platform ?? process.platform;
  const seen = new Map<string, InstalledApp>();
  const add = (name: string, fullPath: string) => {
    const trimmedName = name.trim();
    if (!trimmedName || isForbiddenExecutable(fullPath) || isForbiddenExecutable(trimmedName)) return;
    const id = trimmedName.toLowerCase().replace(/[^a-z0-9가-힣]+/g, '-').replace(/^-|-$/g, '') || crypto.createHash('sha1').update(fullPath).digest('hex').slice(0, 8);
    if (!seen.has(id)) seen.set(id, { id, name: trimmedName, path: fullPath });
  };

  if (platform === 'darwin') {
    const dirs = options.dirs ?? ['/Applications', path.join(os.homedir(), 'Applications')];
    for (const dir of dirs) {
      let entries: fs.Dirent[] = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      for (const entry of entries) {
        if (!entry.name.endsWith('.app')) continue;
        add(entry.name.replace(/\.app$/i, ''), path.join(dir, entry.name));
      }
    }
  } else if (platform === 'win32') {
    const dirs = options.dirs ?? [
      path.join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
      path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    ];
    const walk = (dir: string, depth: number) => {
      if (depth > 2) return;
      let entries: fs.Dirent[] = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full, depth + 1);
        else if (entry.name.toLowerCase().endsWith('.lnk')) add(entry.name.replace(/\.lnk$/i, ''), full);
      }
    };
    for (const dir of dirs) walk(dir, 0);
  } else {
    const dirs = options.dirs ?? ['/usr/share/applications', path.join(os.homedir(), '.local', 'share', 'applications')];
    for (const dir of dirs) {
      let entries: fs.Dirent[] = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      for (const entry of entries) {
        if (!entry.name.endsWith('.desktop')) continue;
        add(entry.name.replace(/\.desktop$/i, ''), path.join(dir, entry.name));
      }
    }
  }

  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Validates and normalizes one custom key before storing it.
 * Throws a plain error if a security boundary is violated.
 */
export function validateCustomKey(raw: unknown, installedApps: InstalledApp[]): DeckCustomKey {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('key must be an object');
  const k = raw as Record<string, unknown>;
  const kind = String(k.kind ?? '') as DeckCustomKeyKind;
  if (!KEY_KINDS.has(kind)) throw new Error(`unsupported key kind "${kind}" (shell command keys are not allowed)`);
  const screen = k.screen === 'naru' ? 'naru' : 'main';
  const label = String(k.label ?? '').trim().slice(0, 32);
  if (!label) throw new Error('label is required (1–32 characters)');
  const id = typeof k.id === 'string' && KEY_ID_RE.test(k.id.trim())
    ? k.id.trim()
    : `k-${crypto.randomBytes(4).toString('hex')}`;

  if (kind === 'app') {
    const wanted = String(k.target ?? '').trim();
    if (!wanted) throw new Error('app key requires target from the installed apps list');
    if (isForbiddenExecutable(wanted)) {
      throw new Error(`refused "${wanted}": shell and script interpreters cannot be bound to deck keys`);
    }
    const matched = installedApps.find(
      (app) => app.id.toLowerCase() === wanted.toLowerCase()
        || app.name.toLowerCase() === wanted.toLowerCase()
        || app.path.toLowerCase() === wanted.toLowerCase(),
    );
    if (!matched) {
      throw new Error(`"${wanted}" is not in this computer's installed apps list`);
    }
    return { id, screen, kind, label, target: matched.path };
  }

  if (kind === 'url') {
    const rawUrl = String(k.target ?? '').trim();
    let parsed: URL;
    try { parsed = new URL(rawUrl); } catch { throw new Error('url key requires a valid https:// or http://localhost URL'); }
    const allowed = parsed.protocol === 'https:'
      || (parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1'));
    if (!allowed) throw new Error('url key allows only https:// or http://localhost URLs');
    return { id, screen, kind, label, target: parsed.toString() };
  }

  if (kind === 'window') {
    const proc = String(k.target ?? '').trim().slice(0, 120);
    if (!proc) throw new Error('window key requires target process name');
    if (isForbiddenExecutable(proc)) throw new Error(`refused "${proc}" as a window target`);
    const bg = typeof k.bg === 'string' && HEX_COLOR.test(k.bg) ? k.bg : undefined;
    const icon = typeof k.icon === 'string' && /^[a-z0-9_-]{1,32}$/i.test(k.icon) ? k.icon : undefined;
    return { id, screen, kind, label, target: proc, ...(bg ? { bg } : {}), ...(icon ? { icon } : {}) };
  }

  if (kind === 'naru-prompt') {
    const prompt = String(k.prompt ?? '').trim().slice(0, 2000);
    const projectPath = String(k.projectPath ?? '').trim().slice(0, 500);
    if (!prompt) throw new Error('naru-prompt key requires the full prompt text');
    if (!projectPath) throw new Error('naru-prompt key requires target projectPath');
    return { id, screen, kind, label, projectPath, prompt };
  }

  // 'desktop' | 'naru-usage'
  return { id, screen, kind, label };
}

export function normalizeDeckLocalSettings(deviceId: string, raw: unknown): DeckLocalSettings {
  const d = defaultLocalSettings(deviceId);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return d;
  const v = raw as Record<string, unknown>;
  const profileOverride = typeof v.profileOverride === 'string' && v.profileOverride.trim() ? v.profileOverride.trim().slice(0, 80) : null;
  const summaryMode = SUMMARY_MODES.has(v.summaryMode as SummaryMode) ? (v.summaryMode as SummaryMode) : null;
  const pcToastOnPick = typeof v.pcToastOnPick === 'boolean' ? v.pcToastOnPick : d.pcToastOnPick;
  const knobs = Array.isArray(v.knobs)
    ? v.knobs.slice(0, 6).map((item, idx) => (KNOB_ACTIONS.has(item as DeckKnobAction) ? (item as DeckKnobAction) : d.knobs[idx] ?? 'none'))
    : d.knobs;
  const customKeys: DeckCustomKey[] = Array.isArray(v.customKeys)
    ? v.customKeys
      .filter((entry): entry is DeckCustomKey => Boolean(entry && typeof entry === 'object' && KEY_KINDS.has((entry as DeckCustomKey).kind)))
      .slice(0, 32)
    : [];
  return { deviceId: d.deviceId, profileOverride, summaryMode, pcToastOnPick, knobs, customKeys };
}

export function readDeckLocalSettings(deviceId = 'default'): DeckLocalSettings {
  const id = sanitizeDeviceId(deviceId);
  try {
    return normalizeDeckLocalSettings(id, JSON.parse(appConfigDb.get(localKey(id)) ?? '{}'));
  } catch {
    return defaultLocalSettings(id);
  }
}

export function writeDeckLocalSettings(deviceId: string, patch: Partial<Omit<DeckLocalSettings, 'deviceId'>>): DeckLocalSettings {
  const id = sanitizeDeviceId(deviceId);
  const current = readDeckLocalSettings(id);
  const next = normalizeDeckLocalSettings(id, { ...current, ...patch });
  appConfigDb.set(localKey(id), JSON.stringify(next));
  return next;
}

export function upsertDeckCustomKey(
  deviceId: string,
  rawKey: unknown,
  installedApps: InstalledApp[] = listInstalledApps(),
): { settings: DeckLocalSettings; key: DeckCustomKey } {
  const key = validateCustomKey(rawKey, installedApps);
  const current = readDeckLocalSettings(deviceId);
  const rest = current.customKeys.filter((item) => item.id !== key.id);
  const settings = writeDeckLocalSettings(deviceId, { customKeys: [...rest, key].slice(0, 32) });
  return { settings, key };
}

export function removeDeckCustomKey(deviceId: string, keyId: string): { settings: DeckLocalSettings; removed: boolean } {
  const current = readDeckLocalSettings(deviceId);
  const nextKeys = current.customKeys.filter((item) => item.id !== keyId);
  const removed = nextKeys.length !== current.customKeys.length;
  const settings = removed ? writeDeckLocalSettings(deviceId, { customKeys: nextKeys }) : current;
  return { settings, removed };
}

/** Finds the bundled plugin source folder (`apps/deck/plugin/com.naru.deck.sdPlugin`). */
export function bundledDeckPluginSource(): { sourceDir: string; wsDir: string } | null {
  try {
    const webRoot = findApplicationRoot(getModuleDirectory(import.meta.url));
    const sourceDir = path.resolve(webRoot, '..', 'deck', 'plugin', 'com.naru.deck.sdPlugin');
    const wsDir = path.join(webRoot, 'node_modules', 'ws');
    if (fs.existsSync(path.join(sourceDir, 'manifest.json'))) {
      return { sourceDir, wsDir };
    }
  } catch { /* not found */ }
  return null;
}

function firstExisting(candidates: string[]): string | null {
  for (const candidate of candidates) {
    try { if (fs.existsSync(candidate)) return candidate; } catch { /* ignore */ }
  }
  return null;
}

export function detectLocalDeck(now = Date.now()): DeckDetectResult {
  const platform = process.platform;
  const elgatoPath = platform === 'darwin'
    ? firstExisting(['/Applications/Elgato Stream Deck.app', path.join(os.homedir(), 'Applications', 'Elgato Stream Deck.app')])
    : platform === 'win32'
      ? firstExisting(['C:\\Program Files\\Elgato\\StreamDeck\\StreamDeck.exe', path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Elgato', 'StreamDeck', 'StreamDeck.exe')])
      : null;
  const openDeckPath = platform === 'darwin'
    ? firstExisting(['/Applications/OpenDeck.app', path.join(os.homedir(), 'Applications', 'OpenDeck.app')])
    : platform === 'win32'
      ? firstExisting([
        path.join(process.env.LOCALAPPDATA || '', 'Programs', 'OpenDeck', 'opendeck.exe'),
        'C:\\Program Files\\OpenDeck\\opendeck.exe',
      ])
      : firstExisting(['/usr/bin/opendeck', '/usr/local/bin/opendeck']);
  const deckBridgePath = platform === 'win32'
    ? firstExisting([
      path.join(process.env.LOCALAPPDATA || '', 'DeckBridge', 'DeckBridge.exe'),
      path.join(process.env.APPDATA || '', 'DeckBridge', 'DeckBridge.exe'),
      path.join(os.homedir(), 'DeckBridge', 'DeckBridge.exe'),
    ])
    : null;

  const elgatoPlugin = deckPluginDir();
  const openDeckPlugin = openDeckPluginDir();
  const targetDir = !elgatoPath && openDeckPath ? openDeckPlugin : elgatoPlugin;
  const installedVer = pluginVersion(targetDir) ?? pluginVersion(elgatoPlugin) ?? pluginVersion(openDeckPlugin);
  const bundled = bundledDeckPluginSource();
  const bundledVer = bundled ? pluginVersion(bundled.sourceDir) : null;
  const status = deckStatus(now);

  return {
    platform,
    hostname: os.hostname(),
    hosts: {
      elgatoApp: { installed: Boolean(elgatoPath), path: elgatoPath },
      openDeck: { installed: Boolean(openDeckPath), path: openDeckPath },
      deckBridge: { installed: Boolean(deckBridgePath), path: deckBridgePath },
    },
    plugin: {
      installed: Boolean(installedVer),
      dir: targetDir,
      version: installedVer,
      bundledVersion: bundledVer,
      updateAvailable: Boolean(bundledVer && installedVer && bundledVer !== installedVer),
    },
    status,
    supportedTiers: {
      tier1Hardware: ['Mirabox N4 Pro / N4 Pro E'],
      tier2Experimental: ['Elgato Stream Deck +', 'Elgato MK.2', 'Elgato Mini', 'Elgato XL', 'Elgato Neo', 'Mirabox N3 / N4 / HSV293'],
      tier3Deferred: ['Ulanzi D200 / D200H / D200X', 'Hardware LED control'],
    },
  };
}

/**
 * First-time or update install of the naru deck plugin on this computer.
 * Copies the bundled plugin + `ws` directly into the Elgato Plugins folder (or writes a .streamDeckPlugin bundle)
 * without touching the user's personal ProfilesV3 (safe default: user drags the 1 'naru' key onto an empty slot).
 */
export async function installLocalDeckPlugin(options: {
  sourceDir?: string;
  wsDir?: string;
  targetDir?: string;
} = {}): Promise<{ installed: boolean; version: string | null; targetDir: string; bundleFile?: string; nextStep: string }> {
  const bundled = bundledDeckPluginSource();
  const sourceDir = options.sourceDir ?? bundled?.sourceDir;
  const wsDir = options.wsDir ?? bundled?.wsDir;
  const detected = options.targetDir ? null : detectLocalDeck();
  const useOpenDeck = Boolean(detected && !detected.hosts.elgatoApp.installed && detected.hosts.openDeck.installed);
  const targetDir = options.targetDir ?? (useOpenDeck ? openDeckPluginDir() : deckPluginDir());

  if (!sourceDir || !fs.existsSync(path.join(sourceDir, 'manifest.json'))) {
    throw new Error('bundled naru deck plugin source not found on this computer');
  }
  const version = pluginVersion(sourceDir);
  const tempBundle = path.join(os.tmpdir(), `com.naru.deck-${version || 'latest'}.streamDeckPlugin`);
  const hasPackedBundle = Boolean(wsDir && fs.existsSync(path.join(wsDir, 'package.json')));
  if (hasPackedBundle && wsDir) {
    await packDeckPlugin(sourceDir, wsDir, tempBundle);
  }

  // On Windows with Elgato installed & no custom test targetDir, use installOnWindows so a running
  // StreamDeck.exe is stopped cleanly before replacing files (avoids EBUSY / EPERM file locks).
  if (process.platform === 'win32' && !options.targetDir && !useOpenDeck && hasPackedBundle && fs.existsSync(tempBundle)) {
    await installOnWindows(tempBundle, {
      pluginsDir: path.dirname(targetDir),
      backupDir: path.join(os.homedir(), '.cloudcli', 'deck', 'backup'),
    });
  } else {
    fs.mkdirSync(path.dirname(targetDir), { recursive: true });
    const stageDir = `${targetDir}.incoming-${crypto.randomBytes(3).toString('hex')}`;
    fs.rmSync(stageDir, { recursive: true, force: true });
    fs.cpSync(sourceDir, stageDir, {
      recursive: true,
      filter: (p) => !/[\\/](logs|node_modules)([\\/]|$)/.test(p.slice(sourceDir.length)),
    });
    if (wsDir && fs.existsSync(path.join(wsDir, 'package.json'))) {
      const wsTarget = path.join(stageDir, 'node_modules', 'ws');
      fs.mkdirSync(path.dirname(wsTarget), { recursive: true });
      fs.cpSync(wsDir, wsTarget, {
        recursive: true,
        filter: (p) => !/[\\/](test|bench|\.github)([\\/]|$)/.test(p.slice(wsDir.length)),
      });
    }
    const backupDir = `${targetDir}.old-${crypto.randomBytes(3).toString('hex')}`;
    if (fs.existsSync(targetDir)) fs.renameSync(targetDir, backupDir);
    fs.renameSync(stageDir, targetDir);
    fs.rmSync(backupDir, { recursive: true, force: true });
  }

  const noHostInstalled = Boolean(detected && !detected.hosts.elgatoApp.installed && !detected.hosts.openDeck.installed);
  const nextStep = noHostInstalled
    ? 'Plugin installed. Install Elgato Stream Deck (or OpenDeck separately for Mirabox/Linux), then drag "naru -> naru" onto one empty slot on your main screen.'
    : `Restart ${useOpenDeck ? 'OpenDeck' : 'Elgato Stream Deck'}, then drag "naru -> naru" onto one empty slot on your main screen.`;

  return {
    installed: true,
    version,
    targetDir,
    ...(fs.existsSync(tempBundle) ? { bundleFile: tempBundle } : {}),
    nextStep,
  };
}
