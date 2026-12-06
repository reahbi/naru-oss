/**
 * naru (2026-12-01): free fonts on demand (shared/fontCatalog.ts).
 *
 * A computer downloads a catalog font the first time it is picked — or the first
 * time one of its pages asks for it (the pick is a shared preference, so another
 * computer may ask before anyone pressed anything there). Files come only from the
 * pinned Google Fonts commit; one is kept only when its size matches the catalog
 * exactly and it starts like a font file, next to the font's licence (OFL.txt).
 * Stored in `~/.naru/fonts/<id>/` (NARU_FONTS_DIR overrides).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { FONT_CATALOG, FONT_ID, findFont, fontFileUrl } from '../../../shared/fontCatalog.js';
import type { CatalogFont } from '../../../shared/fontCatalog.js';

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export const fontsDir = (env: NodeJS.ProcessEnv = process.env) =>
  env.NARU_FONTS_DIR ? path.resolve(env.NARU_FONTS_DIR) : path.join(os.homedir(), '.naru', 'fonts');

const MAX_FILE = 15 * 1024 * 1024;

/** A font is installed when every file of it is here at its catalog size. */
export function isInstalled(font: CatalogFont, dir = fontsDir()): boolean {
  if (font.source.kind === 'builtin') return true;
  return font.source.files.every((file) => {
    try { return fs.statSync(path.join(dir, font.id, file.file)).size === file.bytes; } catch { return false; }
  });
}

export function fontStatus(dir = fontsDir()) {
  return FONT_CATALOG.map((font) => ({ id: font.id, installed: isInstalled(font, dir) }));
}

const looksLikeFont = (bytes: Buffer) => {
  const tag = bytes.subarray(0, 4);
  return tag.equals(Buffer.from([0, 1, 0, 0])) || ['true', 'OTTO', 'ttcf', 'wOFF', 'wOF2'].includes(tag.toString('latin1'));
};

const inflight = new Map<string, Promise<void>>();

/** Downloads a catalog font (all its files and its licence). Concurrent calls share one download. */
export function installFont(id: string, { dir = fontsDir(), fetchImpl = fetch as FetchLike } = {}): Promise<void> {
  const font = findFont(id);
  if (!font) return Promise.reject(Object.assign(new Error('not a catalog font'), { statusCode: 404 }));
  if (isInstalled(font, dir)) return Promise.resolve();
  const key = `${dir}:${id}`;
  if (inflight.has(key)) return inflight.get(key)!;
  const run = (async () => {
    if (font.source.kind !== 'google') return;
    const folder = path.join(dir, font.id);
    fs.mkdirSync(folder, { recursive: true });
    const get = async (file: string, expected?: number) => {
      const response = await fetchImpl(fontFileUrl((font.source as { dir: string }).dir, file), { signal: AbortSignal.timeout(120_000) });
      if (!response.ok) throw new Error(`${file}: download answered ${response.status}`);
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length > MAX_FILE) throw new Error(`${file}: larger than 15 MB`);
      if (expected !== undefined && bytes.length !== expected) throw new Error(`${file}: ${bytes.length} bytes, expected ${expected}`);
      return bytes;
    };
    for (const file of font.source.files) {
      const bytes = await get(file.file, file.bytes);
      if (!looksLikeFont(bytes)) throw new Error(`${file.file}: not a font file`);
      const temp = path.join(folder, `.${file.file}.part`);
      fs.writeFileSync(temp, bytes);
      fs.renameSync(temp, path.join(folder, file.file));
    }
    try {
      fs.writeFileSync(path.join(folder, 'OFL.txt'), await get('OFL.txt'));
    } catch { /* the licence is also linked from the catalog; a missing copy does not block the font */ }
  })().finally(() => inflight.delete(key));
  inflight.set(key, run);
  return run;
}

/** Absolute path of one of a font's files, downloading the font first when it is missing. */
export async function fontFilePath(id: string, file: string, options: { dir?: string; fetchImpl?: FetchLike } = {}): Promise<string> {
  const dir = options.dir ?? fontsDir();
  if (!FONT_ID.test(id)) throw Object.assign(new Error('bad font id'), { statusCode: 404 });
  const font = findFont(id);
  if (!font || font.source.kind !== 'google' || !font.source.files.some((f) => f.file === file)) throw Object.assign(new Error('not a file of this font'), { statusCode: 404 });
  await installFont(id, { dir, ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}) });
  return path.join(dir, font.id, file);
}

/**
 * naru (startup-speed S5, 2026-12-02): a font goes out compressed. The kitty
 * theme's three fonts are 13.8 MB of TTF that every screen fetched raw on its
 * first load; Brotli makes them 1.5 MB (gzip 2.7 MB). Compressing a 7 MB font
 * at the top quality takes seconds, so copies are made once, in the
 * background, after a font is installed or first asked for, and kept next to
 * it (`<file>.br`, `<file>.gz`). Until they exist the TTF goes out as before.
 * The TTF itself is never touched: `isInstalled` checks its exact size.
 * (woff2 would be 1.0 MB but needs an encoder package on every computer.)
 */
const compressing = new Map<string, Promise<void>>();
/** One font at a time: compression holds one of libuv's four file/zlib threads for seconds. */
let compressionQueue: Promise<unknown> = Promise.resolve();

export function compressFontCopies(full: string): Promise<void> {
  const running = compressing.get(full);
  if (running) return running;
  const run = compressionQueue.then(async () => {
    const zlib = await import('node:zlib');
    const { promisify } = await import('node:util');
    const source = await fs.promises.readFile(full);
    const gz = await promisify(zlib.gzip)(source, { level: 9 });
    await writeAtomically(`${full}.gz`, gz);
    const br = await promisify(zlib.brotliCompress)(source, {
      params: {
        [zlib.constants.BROTLI_PARAM_QUALITY]: zlib.constants.BROTLI_MAX_QUALITY,
        [zlib.constants.BROTLI_PARAM_SIZE_HINT]: source.length,
      },
    });
    await writeAtomically(`${full}.br`, br);
  }).catch((error: unknown) => {
    console.warn('[naru] font compression failed', path.basename(full), error instanceof Error ? error.message : error);
  }).finally(() => compressing.delete(full));
  compressionQueue = run;
  compressing.set(full, run);
  return run;
}

async function writeAtomically(target: string, bytes: Buffer): Promise<void> {
  const temp = path.join(path.dirname(target), `.${path.basename(target)}.part`);
  await fs.promises.writeFile(temp, bytes);
  await fs.promises.rename(temp, target);
}

/**
 * The compressed copy of `full` to send for these accepted encodings, or null
 * (then the TTF goes out, and the copies are started for next time).
 */
export function compressedFontCopy(full: string, accepted: Set<string>): { path: string; encoding: 'br' | 'gzip' } | null {
  let original: fs.Stats;
  try { original = fs.statSync(full); } catch { return null; }
  let missing = false;
  for (const [encoding, suffix] of [['br', '.br'], ['gzip', '.gz']] as const) {
    try {
      const copy = fs.statSync(full + suffix);
      if (copy.mtimeMs < original.mtimeMs) { missing = true; continue; }
      if (accepted.has(encoding)) return { path: full + suffix, encoding };
    } catch {
      missing = true;
    }
  }
  if (missing) void compressFontCopies(full);
  return null;
}
