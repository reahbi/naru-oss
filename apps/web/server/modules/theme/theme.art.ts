/**
 * naru (docs/specs/theming.md §2.3, P0b): a pack's pictures as the screens use them.
 *
 * The style answer carries only what a screen needs to lay a picture out (size,
 * mode, anchor, the veil over a photo); the files come one by one from
 * GET /api/theme/packs/:id/art/:slot. A file that is missing, too large or not a
 * webp/png is left out with a reason, and the screen falls back to its base's art.
 *
 * The veil: a photo under the first screen's text gets a film of the ground colour,
 * as thin as it can be while the text (foreground) still reaches 4.5:1 on 98 % of
 * the photo where text sits: the left 78 % (the column on the left, the verse in the
 * sky at about 70 %). Computed per side, so a dark
 * photo needs little at night and more by day.
 */
import fs from 'node:fs';
import path from 'node:path';

import sharp from 'sharp';

import { ART_MAX_BYTES } from '../../../shared/themeSlots.js';
import type { ArtSlot, PackArtInfo } from '../../../shared/themeSlots.js';
import type { ThemeColors } from './theme.colors.js';
import { packFolder } from './theme.packs.js';
import type { ThemePack } from './theme.packs.js';

/** The file a slot points at, relative to the pack folder, or null. */
export function artFile(pack: ThemePack, slot: ArtSlot): string | null {
  switch (slot) {
    case 'landscape': return pack.art.landscape?.file ?? null;
    case 'boat': return pack.art.boat?.file ?? null;
    case 'character': return pack.character?.file ?? null;
    case 'characterSmall': return pack.character?.small ?? pack.character?.file ?? null;
    case 'chat': return pack.art.chat && 'file' in pack.art.chat ? pack.art.chat.file : null;
    default: return null;
  }
}

/** Absolute path of a slot's file, after the checks; throws with a reason. */
export function artPath(dir: string, pack: ThemePack, slot: ArtSlot): string {
  const file = artFile(pack, slot);
  if (!file) throw new Error(`no ${slot} picture`);
  const folder = packFolder(pack.id, dir);
  const full = path.resolve(folder, file);
  if (!full.startsWith(folder + path.sep)) throw new Error(`${slot}: outside the pack folder`);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(full);
  } catch {
    throw new Error(`${slot}: ${file} is missing`);
  }
  if (!stat.isFile()) throw new Error(`${slot}: ${file} is not a file`);
  if (stat.size > ART_MAX_BYTES) throw new Error(`${slot}: ${file} is larger than 3 MB`);
  return full;
}

/** Absolute path of a runner asset file declared by the pack, after safety checks. */
export function runnerAssetPath(dir: string, pack: ThemePack, file: string): string {
  const allowed = new Set<string>();
  for (const variant of pack.runner?.variants ?? []) {
    allowed.add(variant.run.file);
    if (variant.turbo) allowed.add(variant.turbo.file);
    if (variant.idle) allowed.add(variant.idle.file);
  }
  if (!allowed.has(file)) throw new Error(`runner asset "${file}" is not declared in pack`);
  const folder = packFolder(pack.id, dir);
  const full = path.resolve(folder, file);
  if (!full.startsWith(folder + path.sep)) throw new Error(`runner: outside the pack folder`);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(full);
  } catch {
    throw new Error(`runner: ${file} is missing`);
  }
  if (!stat.isFile()) throw new Error(`runner: ${file} is not a file`);
  if (stat.size > ART_MAX_BYTES) throw new Error(`runner: ${file} is larger than 3 MB`);
  return full;
}

const channelToLinear = (v: number) => {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const lum = (r: number, g: number, b: number) => 0.2126 * channelToLinear(r) + 0.7152 * channelToLinear(g) + 0.0722 * channelToLinear(b);
const hexRgb = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];

/**
 * The thinnest veil (0–0.9, in steps of 0.05) under which `ink` reads at 4.5:1 on
 * 98 % of `pixels` (RGB bytes), each pixel seen through a film of `ground`.
 */
export function veilFor(pixels: Uint8Array | Buffer, ground: string, ink: string): number {
  const [gr, gg, gb] = hexRgb(ground);
  const [ir, ig, ib] = hexRgb(ink);
  const inkLum = lum(ir, ig, ib);
  const count = Math.floor(pixels.length / 3);
  for (let step = 0; step <= 18; step++) {
    const a = step / 20;
    let good = 0;
    for (let i = 0; i < count; i++) {
      const r = pixels[i * 3] * (1 - a) + gr * a;
      const g = pixels[i * 3 + 1] * (1 - a) + gg * a;
      const b = pixels[i * 3 + 2] * (1 - a) + gb * a;
      const l = lum(r, g, b);
      const ratio = (Math.max(l, inkLum) + 0.05) / (Math.min(l, inkLum) + 0.05);
      if (ratio >= 4.5) good++;
    }
    if (good >= count * 0.98) return a;
  }
  return 0.9;
}

/** An ink mask covering more than this reads as a slab under the text (docs/specs/theming.md §5.7). */
export const MASK_MAX_COVERAGE = 0.35;

type Cached = { key: string; info: PackArtInfo; problems: string[] };
const cache = new Map<string, Cached>();

/** What the screens need to know about a pack's pictures, plus the files that failed. */
export async function packArtInfo(dir: string, pack: ThemePack, colors: ThemeColors): Promise<{ info: PackArtInfo; problems: string[] }> {
  const info: PackArtInfo = {};
  const problems: string[] = [];
  const stamp = (slot: ArtSlot) => {
    try {
      const full = artPath(dir, pack, slot);
      return `${full}:${fs.statSync(full).mtimeMs}`;
    } catch {
      return `${slot}:none`;
    }
  };
  const key = JSON.stringify([pack.art, pack.character, colors.light.tokens.background, colors.dark.tokens.background, colors.light.tokens.foreground, colors.dark.tokens.foreground, stamp('landscape'), stamp('boat'), stamp('character'), stamp('characterSmall'), stamp('chat')]);
  const hit = cache.get(pack.id);
  if (hit?.key === key) return { info: hit.info, problems: hit.problems };

  const meta = async (slot: ArtSlot) => {
    const full = artPath(dir, pack, slot);
    let m: sharp.Metadata;
    try {
      m = await sharp(full).metadata();
    } catch {
      throw new Error(`${slot}: ${artFile(pack, slot)} is not a picture`);
    }
    if (m.format !== 'webp' && m.format !== 'png') throw new Error(`${slot}: only webp or png (got ${m.format ?? 'unknown'})`);
    if (!m.width || !m.height) throw new Error(`${slot}: no size`);
    return { full, width: m.width, height: m.height };
  };

  if (pack.art.landscape) {
    try {
      const { full, width, height } = await meta('landscape');
      const mode = pack.art.landscape.mode;
      let veil = { light: 0, dark: 0 };
      if (mode === 'mask') {
        // It sits along the bottom of the first screen at full width: a tall one would climb under the text.
        if (width / height < 1.3) throw new Error(`landscape: a mask picture must be wide (${width}×${height}; at least 1.3:1, about 16:9)`);
        // An ink mask is painted in the text colour under the text: thin lines only (§5.7: over 35 % is a black slab).
        const { data } = await sharp(full).ensureAlpha().extractChannel(3).resize(64, 64, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true });
        const coverage = data.reduce((sum, value) => sum + value, 0) / (data.length * 255);
        if (coverage > MASK_MAX_COVERAGE) throw new Error(`landscape: the ink covers ${Math.round(coverage * 100)} % (mask pictures stay under ${MASK_MAX_COVERAGE * 100} %; use "photo" for a full picture)`);
      }
      if (mode === 'photo') {
        const sideVeil = async (side: 'light' | 'dark') => {
          const ground = colors[side].tokens.background;
          // The text's side of the photo, as a 16:9 window shows it, seen on the ground (for a photo with holes).
          const { data } = await sharp(full).resize(64, 36, { fit: 'cover' }).extract({ left: 0, top: 0, width: 50, height: 36 })
            .flatten({ background: ground }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
          return veilFor(data, ground, colors[side].tokens.foreground);
        };
        veil = { light: await sideVeil('light'), dark: await sideVeil('dark') };
      }
      info.landscape = { mode, anchor: pack.art.landscape.anchor, width, height, veil };
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
    }
  }
  if (pack.art.boat) {
    try {
      const { width, height } = await meta('boat');
      info.boat = { width, height };
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
    }
  }
  if (pack.art.chat) {
    if ('none' in pack.art.chat) info.chat = { none: true };
    else {
      try {
        const { width, height } = await meta('chat');
        info.chat = { width, height };
      } catch (error) {
        problems.push(error instanceof Error ? error.message : String(error));
      }
    }
  }
  if (pack.character) {
    try {
      await meta('character');
      let small = false;
      if (pack.character.small) {
        try {
          await meta('characterSmall');
          small = true;
        } catch (error) {
          problems.push(error instanceof Error ? error.message : String(error));
        }
      }
      info.character = { mode: pack.character.mode, small };
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
    }
  }
  cache.set(pack.id, { key, info, problems });
  return { info, problems };
}
