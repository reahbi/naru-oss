/**
 * naru (docs/specs/theming.md §5, P4): the app icon of the theme in use.
 *
 * A pack's `icon` is `{ mark: 'character' | { file, small? }, tile: 'background' | 'primary' | '#hex' }`;
 * without one (or with mark 'current') naru keeps its own icon and the version is
 * null, which tells the desktop app to put the original back. Each computer
 * makes the files from its own copy of the pack (theme.images.ts iconSet),
 * cached by a hash of what goes into them.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { findApplicationRoot, getModuleDirectory } from '../../shared/utils.js';
import { computeThemeColors, isHex } from './theme.colors.js';
import { iconSet } from './theme.images.js';
import { packFolder, readPack, readPackRaw, themesDir } from './theme.packs.js';

/** Bump when the recipe changes, so cached files are made again. */
const RECIPE = 'icon-1';
const appRoot = findApplicationRoot(getModuleDirectory(import.meta.url));
/** naru's own character, the 선비 (scripts/brand, 2026-11-09). */
const SEONBI = path.join(appRoot, 'scripts', 'brand', 'seonbi-mark.png');
const SEONBI_BOLD = path.join(appRoot, 'scripts', 'brand', 'seonbi-mark-bold.png');

export const APP_ICON_FILES = { 'mac-1024.png': 'macPng1024', 'win.ico': 'ico', 'png-256.png': 'png256' } as const;
export type AppIconFile = keyof typeof APP_ICON_FILES;

type IconSpec = { mark: Buffer; small?: Buffer; tile: string; ink?: string };

/** What the pack asks for, as bytes and a colour; null for naru's own icon. */
export function packIconSpec(packId: string, dir = themesDir()): IconSpec | null {
  let pack;
  try {
    pack = readPack(packId, dir);
  } catch {
    return null;
  }
  const raw = (readPackRaw(packId, dir) ?? {}) as { icon?: { mark?: unknown; tile?: unknown } };
  const icon = raw.icon;
  if (!icon || icon.mark === 'current' || icon.mark === undefined) return null;
  const side = computeThemeColors(pack.seed, pack.overrides)[pack.seed.first];
  const tile = icon.tile === 'primary' ? side.tokens.primary : isHex(icon.tile) ? icon.tile : side.tokens.background;
  // A one-colour (ink) mark is painted in the colour that reads on its tile.
  const ink = icon.tile === 'primary' ? side.tokens['primary-foreground'] : side.tokens.foreground;
  const folder = packFolder(packId, dir);
  const read = (file: unknown) => (typeof file === 'string' && /^(art|icon)\/[a-z0-9._-]+\.(png|webp)$/.test(file) ? fs.readFileSync(path.join(folder, file)) : undefined);
  try {
    if (icon.mark === 'character') {
      if (pack.character) return { mark: read(pack.character.file) as Buffer, small: read(pack.character.small), tile, ...(pack.character.mode === 'mask' ? { ink } : {}) };
      return { mark: fs.readFileSync(SEONBI), small: fs.readFileSync(SEONBI_BOLD), tile, ink };
    }
    const mark = icon.mark as { file?: unknown; small?: unknown; mono?: unknown };
    const bytes = read(mark.file);
    return bytes ? { mark: bytes, small: read(mark.small), tile, ...(mark.mono === true ? { ink } : {}) } : null;
  } catch {
    return null;
  }
}

const versionOf = (spec: IconSpec) => crypto.createHash('sha256').update(RECIPE).update(spec.tile).update(spec.ink ?? '').update(spec.mark).update(spec.small ?? Buffer.alloc(0)).digest('hex').slice(0, 16);

/** The icon files for a pack (made once per version), or null for naru's own icon. */
export async function appIconFor(packId: string | null, dir = themesDir()): Promise<{ version: string; folder: string } | null> {
  if (!packId) return null;
  const spec = packIconSpec(packId, dir);
  if (!spec) return null;
  const version = versionOf(spec);
  const folder = path.join(dir, '.icons', version);
  if (!fs.existsSync(path.join(folder, 'win.ico'))) {
    const set = await iconSet(spec.mark, { tile: spec.tile, small: spec.small, ...(spec.ink ? { ink: spec.ink } : {}) });
    const temp = `${folder}.${crypto.randomBytes(3).toString('hex')}`;
    fs.mkdirSync(temp, { recursive: true });
    fs.writeFileSync(path.join(temp, 'mac-1024.png'), set.macPng1024);
    fs.writeFileSync(path.join(temp, 'png-256.png'), set.png[256]);
    fs.writeFileSync(path.join(temp, 'win.ico'), set.ico);
    fs.rmSync(folder, { recursive: true, force: true });
    fs.renameSync(temp, folder);
  }
  return { version, folder };
}
