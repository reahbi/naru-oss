/**
 * naru (docs/specs/theming.md §1, P1): every computer wears the hub's theme packs.
 *
 * The chosen theme id lives with the other preferences on the hub, but a page is
 * served by the computer it shows — so each computer keeps a copy of the hub's
 * packs in its own themes folder. A computer that is not the hub pulls them, the
 * same way it reaches the hub for preferences (its own Tailscale-identity login):
 * shortly after start, every ten minutes, and at once when a page asks for a pack
 * it does not have.
 *
 * The hub side lists a pack's files with their hashes (GET /packs/:id/files) and
 * hands out one at a time (GET /packs/:id/file?path=); only theme.json and the
 * pictures theme.json names travel. A copy is checked like any pack before it
 * replaces the old one, and a pack the hub dropped is removed here only if it came
 * from the hub (a `.from-hub` note in its folder).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { ART_FILE, ART_MAX_BYTES } from '../../../shared/themeSlots.js';
import { THEME_ID, readPack, validatePack } from './theme.packs.js';
import type { ThemePack } from './theme.packs.js';

export const FROM_HUB = '.from-hub';
const THEME_JSON_MAX = 256 * 1024;

export type PackFile = { path: string; size: number; sha256: string };

/** Every file a pack needs: theme.json and the pictures it names. */
export function packFilePaths(pack: ThemePack, raw: Record<string, unknown>): string[] {
  const files = new Set<string>(['theme.json']);
  const add = (value: unknown) => { if (typeof value === 'string' && ART_FILE.test(value)) files.add(value); };
  add(pack.art.landscape?.file);
  add(pack.art.boat?.file);
  if (pack.art.chat && 'file' in pack.art.chat) add(pack.art.chat.file);
  add(pack.character?.file);
  add(pack.character?.small);
  const character = raw.character as { poses?: Record<string, unknown> } | undefined;
  for (const file of Object.values(character?.poses ?? {})) add(file);
  // The app icon's own mark (2026-12-01: left out, so other computers made no theme icon).
  const icon = raw.icon as { mark?: { file?: unknown; small?: unknown } | string } | undefined;
  if (icon?.mark && typeof icon.mark === 'object') { add(icon.mark.file); add(icon.mark.small); }
  // Optional deck-specific pictures (deck-universal §5.2: stripArt, stripArtNight, idleTiles).
  add(pack.deck?.stripArt);
  add(pack.deck?.stripArtNight);
  for (const tile of pack.deck?.idleTiles ?? []) add(tile);
  // Optional animated token runner sprite strips (token-runner).
  for (const variant of pack.runner?.variants ?? []) {
    add(variant.run.file);
    add(variant.turbo?.file);
    add(variant.idle?.file);
  }
  return [...files];
}

const sha256 = (buffer: Buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

/** Hub side: the pack's files with size and hash (missing pictures are left out; the copy reports them like the hub does). */
export function listPackFiles(id: string, dir: string): PackFile[] {
  const pack = readPack(id, dir);
  const raw = JSON.parse(fs.readFileSync(path.join(dir, id, 'theme.json'), 'utf8')) as Record<string, unknown>;
  const files: PackFile[] = [];
  for (const file of packFilePaths(pack, raw)) {
    try {
      const buffer = fs.readFileSync(path.join(dir, id, file));
      if (buffer.length > (file === 'theme.json' ? THEME_JSON_MAX : ART_MAX_BYTES)) continue;
      files.push({ path: file, size: buffer.length, sha256: sha256(buffer) });
    } catch {
      // A picture the pack names but does not have: the style answer already reports it.
    }
  }
  return files;
}

/** Hub side: the absolute path of one of the pack's files, or null when it is not one of them. */
export function packFilePath(id: string, file: string, dir: string): string | null {
  if (!THEME_ID.test(id) || (file !== 'theme.json' && !ART_FILE.test(file))) return null;
  try {
    return listPackFiles(id, dir).some((entry) => entry.path === file) ? path.join(dir, id, file) : null;
  } catch {
    return null;
  }
}

export type HubCall = (pathAndQuery: string) => Promise<Response>;

export type MirrorResult = { copied: string[]; kept: string[]; removed: string[]; failed: { id: string; reason: string }[] };

/**
 * Brings this computer's themes folder in line with the hub's packs. `call` sends
 * an authenticated GET to the hub's /api/theme (path and query after it).
 */
export async function mirrorHubPacks(dir: string, call: HubCall): Promise<MirrorResult> {
  const result: MirrorResult = { copied: [], kept: [], removed: [], failed: [] };
  const listing = await call('/packs');
  if (!listing.ok) throw new Error(`hub answered ${listing.status}`);
  const body = (await listing.json()) as { packs?: { id?: unknown; shipped?: unknown }[]; problems?: { folder?: unknown }[] };
  // Shipped packs are in every computer's code already.
  const ids = (body.packs ?? []).filter((pack) => pack.shipped !== true).map((pack) => pack.id).filter((id): id is string => typeof id === 'string' && THEME_ID.test(id));
  // A pack the hub has but cannot read right now (being edited, broken): keep the copy here as it is.
  const unreadable = (body.problems ?? []).map((problem) => problem.folder).filter((id): id is string => typeof id === 'string');
  fs.mkdirSync(dir, { recursive: true });

  for (const id of ids) {
    try {
      const filesAnswer = await call(`/packs/${encodeURIComponent(id)}/files`);
      if (!filesAnswer.ok) throw new Error(`files: hub answered ${filesAnswer.status}`);
      const { files } = (await filesAnswer.json()) as { files: PackFile[] };
      if (!Array.isArray(files) || !files.some((file) => file.path === 'theme.json')) throw new Error('no theme.json');
      const folder = path.join(dir, id);
      const same = files.every((file) => {
        try {
          return sha256(fs.readFileSync(path.join(folder, file.path))) === file.sha256;
        } catch {
          return false;
        }
      });
      if (same && fs.existsSync(path.join(folder, FROM_HUB))) {
        result.kept.push(id);
        continue;
      }
      const incoming = path.join(dir, `.incoming-${id}`);
      fs.rmSync(incoming, { recursive: true, force: true });
      fs.mkdirSync(path.join(incoming, 'art'), { recursive: true });
      for (const file of files) {
        if (file.path !== 'theme.json' && !ART_FILE.test(file.path)) throw new Error(`refused file name ${file.path}`);
        const answer = await call(`/packs/${encodeURIComponent(id)}/file?path=${encodeURIComponent(file.path)}`);
        if (!answer.ok) throw new Error(`${file.path}: hub answered ${answer.status}`);
        const bytes = Buffer.from(await answer.arrayBuffer());
        if (bytes.length > (file.path === 'theme.json' ? THEME_JSON_MAX : ART_MAX_BYTES)) throw new Error(`${file.path}: too large`);
        if (sha256(bytes) !== file.sha256) throw new Error(`${file.path}: changed on the way`);
        const target = path.join(incoming, file.path);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, bytes);
      }
      // Checked like any pack before it replaces the old copy.
      validatePack(JSON.parse(fs.readFileSync(path.join(incoming, 'theme.json'), 'utf8')), id);
      fs.writeFileSync(path.join(incoming, FROM_HUB), `${new Date().toISOString()}\n`);
      const old = path.join(dir, `.old-${id}`);
      fs.rmSync(old, { recursive: true, force: true });
      if (fs.existsSync(folder)) fs.renameSync(folder, old);
      fs.renameSync(incoming, folder);
      fs.rmSync(old, { recursive: true, force: true });
      result.copied.push(id);
    } catch (error) {
      fs.rmSync(path.join(dir, `.incoming-${id}`), { recursive: true, force: true });
      result.failed.push({ id, reason: error instanceof Error ? error.message : String(error) });
    }
  }

  // Packs the hub no longer has, if they came from it.
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !THEME_ID.test(entry.name) || ids.includes(entry.name) || unreadable.includes(entry.name)) continue;
    if (!fs.existsSync(path.join(dir, entry.name, FROM_HUB))) continue;
    fs.rmSync(path.join(dir, entry.name), { recursive: true, force: true });
    result.removed.push(entry.name);
  }
  return result;
}

/**
 * Runs the mirror on a schedule and on demand, one run at a time. `hub()` gives a
 * caller for the hub, or null when this computer is the hub (nothing to copy).
 */
export function createThemeMirror({ dir, hub, everyMs = 10 * 60 * 1000, firstAfterMs = 15 * 1000, log = console }: {
  dir: () => string;
  hub: () => HubCall | null;
  everyMs?: number;
  firstAfterMs?: number;
  log?: Pick<Console, 'log' | 'warn'>;
}) {
  let running: Promise<MirrorResult | null> | null = null;
  let lastOnDemand = 0;
  const timers: NodeJS.Timeout[] = [];

  const run = (): Promise<MirrorResult | null> => {
    if (running) return running;
    const call = hub();
    if (!call) return Promise.resolve(null);
    running = mirrorHubPacks(dir(), call)
      .then((result) => {
        if (result.copied.length || result.removed.length || result.failed.length) {
          log.log(`[theme] from the hub: copied ${result.copied.join(', ') || '-'}; removed ${result.removed.join(', ') || '-'}${result.failed.length ? `; failed ${result.failed.map((f) => `${f.id} (${f.reason})`).join(', ')}` : ''}`);
        }
        return result;
      })
      .catch((error) => {
        log.warn(`[theme] could not copy packs from the hub: ${error instanceof Error ? error.message : String(error)}`);
        return null;
      })
      .finally(() => { running = null; });
    return running;
  };

  return {
    run,
    /** A page asked for a pack this computer lacks: copy now (at most every 30 s) and say whether it arrived. */
    async fetchMissing(id: string): Promise<boolean> {
      if (!THEME_ID.test(id) || !hub()) return false;
      if (!running && Date.now() - lastOnDemand < 30 * 1000) return false;
      lastOnDemand = Date.now();
      const result = await run();
      return Boolean(result && (result.copied.includes(id) || result.kept.includes(id)));
    },
    start() {
      timers.push(setTimeout(() => { void run(); }, firstAfterMs));
      timers.push(setInterval(() => { void run(); }, everyMs));
      for (const timer of timers) timer.unref?.();
    },
    stop() {
      for (const timer of timers) clearTimeout(timer);
      timers.length = 0;
    },
  };
}
