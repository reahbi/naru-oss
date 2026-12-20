import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import sharp from 'sharp';

import { artPath } from '@/modules/theme/theme.art.js';
import { computeThemeColors, fromHsl, readableOn } from '@/modules/theme/theme.colors.js';
import type { Hex, ThemeColors } from '@/modules/theme/theme.colors.js';
import { packFolder, readPack, themesDir } from '@/modules/theme/theme.packs.js';
import type { ThemePack } from '@/modules/theme/theme.packs.js';

/**
 * naru (docs/specs/deck.md §21 · docs/specs/deck-universal.md, 2026-12-07):
 * the deck wears naru's theme — colours, corner radius, fonts, copy, and auto-derived
 * artwork (main 'naru' entry key, 800x100 bottom strip, done badge, idle tiles) from
 * any theme pack's existing assets with zero extra AI image calls.
 */

export type DeckPalette = {
  name: 'theme';
  bg: Hex; fg: Hex; dim: Hex;
  wait: Hex; run: Hex; new: Hex; seen: Hex; stop: Hex; limit: Hex;
  waitBg: Hex; newBg: Hex; stopBg: Hex;
  zone: Hex; rule: Hex; sel: Hex; chip: Hex;
  card?: Hex;
  primary?: Hex;
  accent?: Hex;
};

export type DeckLocaleWords = {
  run?: string;
  seen?: string;
  onRiver?: string;
  calm?: string;
  calmStrip?: string;
  today?: string;
};

export type DeckThemeArt = {
  /** Main screen 'naru' entry key (112x112 JPEG data URLs). */
  home?: string;
  homeDark?: string;
  /** Empty session key idle tiles (112x112 JPEG data URLs). */
  keys?: Record<string, string>;
  keysDark?: Record<string, string>;
  /** 800x100 idle strip panorama(s) (JPEG <= 9.2 KB each for Mirabox USB). */
  strip?: string[];
  stripDark?: string[];
  /** 32x32 white silhouette PNG data URL (from pack.art.boat) for circular done badge. */
  badge?: string;
};

export type DeckTheme = {
  /** The look's id: a built-in look (sumuk · warm · classic) or a pack id. */
  id: string;
  /** The deck's own 수묵 boards (한지 by day, 먹 at night) rather than a palette. */
  sumuk: boolean;
  /** The side the theme is made for: what the deck wears by day. */
  first: 'light' | 'dark';
  light: DeckPalette | null;
  dark: DeckPalette | null;
  /** Corner style from pack.seed.corners (square · soft · round). */
  corners?: 'square' | 'soft' | 'round';
  /** Catalog or builtin font IDs from pack.fonts (rendered via pure-JS fontkit glyph outlines). */
  fonts?: { heading?: string; body?: string; brush?: string };
  /** Short deck labels derived from pack.words per locale. */
  words?: Partial<Record<'ko' | 'en', DeckLocaleWords>>;
  /** Auto-derived key/strip artwork from the pack's own character/landscape/boat files. */
  art?: DeckThemeArt;
};

type SideTokens = {
  background: string;
  foreground: string;
  'muted-foreground': string;
  border: string;
  secondary: string;
  card?: string;
  primary?: string;
  accent?: string;
};

const STATUS = { wait: ['amber', 38], run: ['blue', 205], new: ['green', 152], stop: ['red', 6], limit: ['plum', 290] } as const;

function parseHex(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  return [
    Number.parseInt(clean.slice(0, 2), 16) || 0,
    Number.parseInt(clean.slice(2, 4), 16) || 0,
    Number.parseInt(clean.slice(4, 6), 16) || 0,
  ];
}

function mixHex(a: Hex, b: Hex, ratioA: number): Hex {
  const ca = parseHex(a);
  const cb = parseHex(b);
  return `#${ca.map((v, i) => Math.max(0, Math.min(255, Math.round(v * ratioA + cb[i] * (1 - ratioA)))).toString(16).padStart(2, '0')).join('')}` as Hex;
}

function sidePalette(side: 'light' | 'dark', tokens: SideTokens, palette?: ThemeColors['palette'], seedAccent?: Hex): DeckPalette {
  const dark = side === 'dark';
  const bg = tokens.background as Hex;
  const fg = readableOn(tokens.foreground, bg, 7);
  const dim = readableOn(tokens['muted-foreground'], bg, 4.5);
  const status = (family: keyof typeof STATUS): Hex => {
    const [name, hue] = STATUS[family];
    // The theme's own step (700 by day, 300 at night) when it has one, else a plain hue.
    const own = palette?.[name]?.[dark ? 3 : 7];
    return readableOn(own ?? fromHsl(hue, 0.62, dark ? 0.68 : 0.32), bg, 4.5);
  };
  // Bright physical LCDs (Mirabox 100%) glare on pure #ffffff: gently tint light cards toward bg.
  const rawCard = (tokens.card as Hex | undefined) ?? (dark ? mixHex('#ffffff', bg, 0.06) : '#ffffff');
  const card = dark ? rawCard : mixHex(rawCard, bg, 0.72);
  const primary = readableOn((tokens.primary as Hex | undefined) ?? status('run'), bg, 3.2);
  const accentSource = seedAccent ?? (tokens.accent as Hex | undefined) ?? status('new');
  const accent = readableOn(accentSource, bg, 2.8);
  return {
    name: 'theme',
    bg, fg, dim,
    wait: status('wait'), run: status('run'), new: status('new'), seen: dim, stop: status('stop'), limit: status('limit'),
    waitBg: bg, newBg: bg, stopBg: bg,
    zone: tokens.secondary as Hex, rule: tokens.border as Hex, sel: primary, chip: card,
    card, primary, accent,
  };
}

const hsl = (h: number, s: number, l: number) => fromHsl(h, s / 100, l / 100);

/** 따뜻한 화면 and 단순한 화면 have no pack: their hand-tuned colours (index.css). */
const BUILTIN_TOKENS: Record<'warm' | 'classic', Record<'light' | 'dark', SideTokens>> = {
  warm: {
    light: { background: hsl(40, 26, 95), foreground: hsl(30, 14, 12), 'muted-foreground': hsl(36, 8, 42), border: hsl(40, 16, 86), secondary: hsl(40, 18, 90), card: hsl(40, 30, 98), primary: hsl(24, 58, 44), accent: hsl(12, 62, 50) },
    dark: { background: hsl(30, 8, 9), foreground: hsl(38, 14, 92), 'muted-foreground': hsl(34, 6, 62), border: hsl(30, 6, 20), secondary: hsl(30, 6, 18), card: hsl(30, 8, 14), primary: hsl(28, 66, 64), accent: hsl(14, 68, 66) },
  },
  classic: {
    light: { background: hsl(44, 22, 96), foreground: hsl(36, 25, 4), 'muted-foreground': hsl(40, 5, 44), border: hsl(44, 14, 87), secondary: hsl(44, 15, 91), card: hsl(0, 0, 100), primary: hsl(215, 65, 45), accent: hsl(160, 52, 40) },
    dark: { background: hsl(0, 0, 8), foreground: hsl(40, 8, 93), 'muted-foreground': hsl(0, 0, 60), border: hsl(0, 0, 17), secondary: hsl(0, 0, 17), card: hsl(0, 0, 12), primary: hsl(215, 72, 66), accent: hsl(160, 58, 58) },
  },
};

const SUMUK = (id: string): DeckTheme => ({ id, sumuk: true, first: 'light', light: null, dark: null });

function shortFirstSentence(value: string | undefined, max = 34): string | undefined {
  if (!value) return undefined;
  const first = value.split(/[.!?。]\s*/)[0]?.trim() || value.trim();
  return first.length > max ? `${first.slice(0, max - 1)}…` : first;
}

function deckWordsOf(pack: ThemePack): DeckTheme['words'] {
  const out: Partial<Record<'ko' | 'en', DeckLocaleWords>> = {};
  for (const lang of ['ko', 'en'] as const) {
    const w = pack.words?.[lang];
    if (!w) continue;
    const entry: DeckLocaleWords = {};
    if (w.flowOnRiver) { entry.run = w.flowOnRiver; entry.onRiver = w.flowOnRiver; }
    if (w.flowQuiet) { entry.seen = w.flowQuiet; entry.calm = w.flowQuiet; }
    if (w.flowJournal) entry.today = w.flowJournal;
    const calmStrip = shortFirstSentence(w.quiet);
    if (calmStrip) entry.calmStrip = calmStrip;
    if (Object.keys(entry).length > 0) out[lang] = entry;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function deckFontsOf(pack: ThemePack): DeckTheme['fonts'] {
  const f = pack.fonts;
  if (!f || (!f.heading && !f.body && !f.brush)) return undefined;
  return {
    ...(f.heading ? { heading: f.heading } : {}),
    ...(f.body ? { body: f.body } : {}),
    ...(f.brush ? { brush: f.brush } : {}),
  };
}

/** The deck's look for one theme pack (synchronous metadata + palettes; call resolveDeckThemeOfPack for derived art). */
export function deckThemeOfPack(pack: ThemePack): DeckTheme {
  const deckCorners = pack.deck?.keyCorners;
  const corners = deckCorners && deckCorners !== 'inherit' ? deckCorners : pack.seed.corners;
  const fonts = deckFontsOf(pack);
  const words = deckWordsOf(pack);
  if (pack.colors === 'base') {
    // A copy of a built-in look that still wears its hand-tuned colours.
    if (pack.base === 'sumuk') return SUMUK(pack.id);
    const tokens = BUILTIN_TOKENS[pack.base as 'warm' | 'classic'];
    if (tokens) {
      return {
        id: pack.id,
        sumuk: false,
        first: pack.seed.first,
        light: sidePalette('light', tokens.light),
        dark: sidePalette('dark', tokens.dark),
        corners,
        ...(fonts ? { fonts } : {}),
        ...(words ? { words } : {}),
      };
    }
  }
  const colors = computeThemeColors(pack.seed, pack.overrides);
  const seedAccent = pack.seed.accent as Hex;
  return {
    id: pack.id,
    sumuk: false,
    first: pack.seed.first,
    light: sidePalette('light', colors.light.tokens, colors.palette, seedAccent),
    dark: sidePalette('dark', colors.dark.tokens, colors.palette, seedAccent),
    corners,
    ...(fonts ? { fonts } : {}),
    ...(words ? { words } : {}),
  };
}

/** The deck's look for the look the user wears (the `uiStyle` preference); 수묵 when unknown. */
export function deckThemeOf(look: string | null | undefined, dir?: string): DeckTheme {
  const id = look || 'sumuk';
  if (id === 'sumuk') return SUMUK(id);
  if (id === 'warm' || id === 'classic') {
    const tokens = BUILTIN_TOKENS[id];
    return {
      id,
      sumuk: false,
      first: 'light',
      light: sidePalette('light', tokens.light),
      dark: sidePalette('dark', tokens.dark),
      corners: id === 'warm' ? 'soft' : 'square',
    };
  }
  try {
    return deckThemeOfPack(dir ? readPack(id, dir) : readPack(id));
  } catch {
    return SUMUK(id);
  }
}

// ── Auto-derived deck artwork for any ThemePack (zero extra AI image calls) ──

const MAX_STRIP_BYTES = 9200; // Mirabox N4 Pro USB strip payload limit is ~10 KB.
const artCache = new Map<string, DeckThemeArt>();

function tryArtPath(dir: string, pack: ThemePack, slot: 'character' | 'landscape' | 'boat'): string | null {
  try {
    return artPath(dir, pack, slot);
  } catch {
    return null;
  }
}

function fileStamp(file: string | null): string {
  if (!file) return '-';
  try {
    const stat = fs.statSync(file);
    return `${file}:${stat.size}:${Math.trunc(stat.mtimeMs)}`;
  } catch {
    return '-';
  }
}

/** Tints a mask-mode silhouette to a solid hex colour, preserving alpha (or inverted brightness). */
async function prepareSprite(file: string, size: number, mode: 'mask' | 'colour', tintHex: Hex): Promise<Buffer> {
  const resized = sharp(file).resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).ensureAlpha();
  if (mode !== 'mask') return resized.png().toBuffer();
  const { data, info } = await resized.raw().toBuffer({ resolveWithObject: true });
  const [tr, tg, tb] = parseHex(tintHex);
  const out = Buffer.alloc(data.length);
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    const lum = (data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114) / 255;
    const alpha = a < 250 ? a : Math.round((1 - lum) * 255);
    out[i] = tr;
    out[i + 1] = tg;
    out[i + 2] = tb;
    out[i + 3] = alpha;
  }
  return sharp(out, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer();
}

/** White 32x32 silhouette badge from pack.art.boat (e.g., kitty paw or custom emblem). */
async function buildBadgePng(boatFile: string): Promise<string> {
  const { data, info } = await sharp(boatFile)
    .resize(32, 32, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let transparentCount = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i] < 240) transparentCount += 1;
  const hasTransparency = transparentCount > (info.width * info.height) * 0.08;
  const out = Buffer.alloc(data.length);
  for (let i = 0; i < data.length; i += 4) {
    const lum = (data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114) / 255;
    out[i] = 255;
    out[i + 1] = 255;
    out[i + 2] = 255;
    out[i + 3] = hasTransparency ? data[i + 3] : Math.round(Math.max(0, 1 - lum) * 255);
  }
  const png = await sharp(out, { raw: { width: info.width, height: info.height, channels: 4 } }).png({ compressionLevel: 9 }).toBuffer();
  return `data:image/png;base64,${png.toString('base64')}`;
}

/** Smooth 112x112 main screen 'naru' entry key artwork for one side (light or dark). */
async function buildHomeKeyJpeg(
  P: DeckPalette,
  dark: boolean,
  characterFile: string | null,
  characterMode: 'mask' | 'colour',
  boatFile: string | null,
  landscapeFile: string | null,
): Promise<string | undefined> {
  if (!characterFile && !boatFile && !landscapeFile) return undefined;
  const accent = P.accent ?? P.new;
  const primary = P.primary ?? P.run;
  const bgSvg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="112" height="112">`
    + `<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${P.zone}"/><stop offset="100%" stop-color="${P.bg}"/></linearGradient>`
    + `<radialGradient id="h" cx="50%" cy="38%" r="55%"><stop offset="0%" stop-color="${primary}" stop-opacity="${dark ? 0.22 : 0.16}"/><stop offset="100%" stop-color="${accent}" stop-opacity="0"/></radialGradient></defs>`
    + `<rect width="112" height="112" fill="url(#g)"/><rect width="112" height="112" fill="url(#h)"/></svg>`,
  );
  const layers: sharp.OverlayOptions[] = [];
  if (characterFile) {
    const sprite = await prepareSprite(characterFile, 84, characterMode, P.fg);
    layers.push({ input: sprite, left: 14, top: 4 });
  } else if (boatFile) {
    const sprite = await prepareSprite(boatFile, 64, 'mask', P.fg);
    layers.push({ input: sprite, left: 24, top: 14 });
  } else if (landscapeFile) {
    const cover = await sharp(landscapeFile).resize(112, 112, { fit: 'cover', position: 'attention' }).modulate(dark ? { brightness: 0.65 } : { brightness: 1.03 }).png().toBuffer();
    layers.push({ input: cover, left: 0, top: 0 });
  }
  const jpg = await sharp(bgSvg).composite(layers).jpeg({ quality: 82, mozjpeg: true }).toBuffer();
  return `data:image/jpeg;base64,${jpg.toString('base64')}`;
}

/** Feathers the left edge of a landscape slice so it blends smoothly into the strip gradient. */
async function buildFeatheredLandscape(
  landscapeFile: string,
  width: number,
  height: number,
  mode: 'mask' | 'photo',
  P: DeckPalette,
  dark: boolean,
): Promise<Buffer> {
  const base = await sharp(landscapeFile)
    .resize(width, height, { fit: 'cover', position: 'attention' })
    .ensureAlpha()
    .modulate(dark ? { brightness: 0.58, saturation: 0.9 } : { brightness: 1.04, saturation: 0.95 })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { data, info } = base;
  const fadeW = Math.min(140, Math.round(info.width * 0.32));
  const [fr, fg, fb] = parseHex(P.fg);
  const [br, bg, bb] = parseHex(P.zone);
  const out = Buffer.alloc(data.length);
  for (let y = 0; y < info.height; y += 1) {
    for (let x = 0; x < info.width; x += 1) {
      const idx = (y * info.width + x) * 4;
      const edgeFade = x < fadeW ? x / fadeW : 1;
      const smooth = edgeFade * edgeFade * (3 - 2 * edgeFade);
      if (mode === 'mask') {
        const lum = (data[idx] * 0.299 + data[idx + 1] * 0.587 + data[idx + 2] * 0.114) / 255;
        const maskA = data[idx + 3] < 250 ? data[idx + 3] / 255 : Math.max(0, 1 - lum);
        out[idx] = fr;
        out[idx + 1] = fg;
        out[idx + 2] = fb;
        out[idx + 3] = Math.round(maskA * smooth * (dark ? 0.35 : 0.28) * 255);
      } else {
        // Gentle veil toward strip zone colour so photos stay calm behind chips/overlays.
        const veil = dark ? 0.34 : 0.24;
        out[idx] = Math.round(data[idx] * (1 - veil) + br * veil);
        out[idx + 1] = Math.round(data[idx + 1] * (1 - veil) + bg * veil);
        out[idx + 2] = Math.round(data[idx + 2] * (1 - veil) + bb * veil);
        out[idx + 3] = Math.round((data[idx + 3] / 255) * smooth * 255);
      }
    }
  }
  return sharp(out, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer();
}

/** 800x100 idle strip JPEG guaranteed <= 9.2 KB (Mirabox USB limit) with character clear of top-left marksChip. */
async function buildStripJpeg(
  P: DeckPalette,
  dark: boolean,
  characterFile: string | null,
  characterMode: 'mask' | 'colour',
  landscapeFile: string | null,
  landscapeMode: 'mask' | 'photo',
): Promise<string | undefined> {
  if (!characterFile && !landscapeFile) return undefined;
  const primary = P.primary ?? P.run;
  const accent = P.accent ?? P.new;
  const bgSvg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="100">`
    + `<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="${P.zone}"/><stop offset="55%" stop-color="${P.bg}"/><stop offset="100%" stop-color="${P.zone}"/></linearGradient>`
    + `<radialGradient id="g1" cx="28%" cy="55%" r="34%"><stop offset="0%" stop-color="${primary}" stop-opacity="${dark ? 0.22 : 0.14}"/><stop offset="100%" stop-color="${primary}" stop-opacity="0"/></radialGradient>`
    + `<radialGradient id="g2" cx="72%" cy="45%" r="32%"><stop offset="0%" stop-color="${accent}" stop-opacity="${dark ? 0.18 : 0.12}"/><stop offset="100%" stop-color="${accent}" stop-opacity="0"/></radialGradient></defs>`
    + `<rect width="800" height="100" fill="url(#bg)"/><rect width="800" height="100" fill="url(#g1)"/><rect width="800" height="100" fill="url(#g2)"/></svg>`,
  );
  const layers: sharp.OverlayOptions[] = [];
  if (landscapeFile) {
    const landW = characterFile ? 480 : 620;
    const land = await buildFeatheredLandscape(landscapeFile, landW, 100, landscapeMode, P, dark);
    layers.push({ input: land, left: 800 - landW, top: 0 });
  }
  if (characterFile) {
    // x=210 keeps the character completely clear of the top-left marksChip (x=10..~195).
    const sprite = await prepareSprite(characterFile, 84, characterMode, P.fg);
    layers.push({ input: sprite, left: 210, top: 10 });
  }
  const composed = await sharp(bgSvg).composite(layers).png().toBuffer();
  for (const quality of [74, 64, 54, 44]) {
    const jpg = await sharp(composed).jpeg({ quality, mozjpeg: true }).toBuffer();
    if (jpg.length <= MAX_STRIP_BYTES || quality === 44) {
      return `data:image/jpeg;base64,${jpg.toString('base64')}`;
    }
  }
  return undefined;
}

/** Subtle empty-slot tile (112x112 JPEG) when a deck has fewer than 8 active sessions. */
async function buildIdleTileJpeg(P: DeckPalette, dark: boolean, landscapeFile: string | null, characterFile: string | null, characterMode: 'mask' | 'colour'): Promise<string | undefined> {
  if (!landscapeFile && !characterFile) return undefined;
  const bgSvg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="112" height="112"><rect width="112" height="112" fill="${P.bg}"/></svg>`);
  const layers: sharp.OverlayOptions[] = [];
  if (landscapeFile) {
    const soft = await sharp(landscapeFile).resize(112, 112, { fit: 'cover', position: 'attention' }).modulate(dark ? { brightness: 0.45 } : { brightness: 1.08 }).blur(1.2).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const [br, bg, bb] = parseHex(P.bg);
    const out = Buffer.alloc(soft.data.length);
    const veil = dark ? 0.62 : 0.56;
    for (let i = 0; i < soft.data.length; i += 4) {
      out[i] = Math.round(soft.data[i] * (1 - veil) + br * veil);
      out[i + 1] = Math.round(soft.data[i + 1] * (1 - veil) + bg * veil);
      out[i + 2] = Math.round(soft.data[i + 2] * (1 - veil) + bb * veil);
      out[i + 3] = 255;
    }
    layers.push({ input: await sharp(out, { raw: { width: 112, height: 112, channels: 4 } }).png().toBuffer(), left: 0, top: 0 });
  } else if (characterFile) {
    const sprite = await prepareSprite(characterFile, 68, characterMode, P.fg);
    layers.push({ input: sprite, left: 22, top: 22 });
  }
  const jpg = await sharp(bgSvg).composite(layers).jpeg({ quality: 70, mozjpeg: true }).toBuffer();
  return `data:image/jpeg;base64,${jpg.toString('base64')}`;
}

function tryDeckFile(dir: string, pack: ThemePack, rel: string | undefined): string | null {
  if (!rel) return null;
  const folder = packFolder(pack.id, dir);
  const full = path.resolve(folder, rel);
  if (!full.startsWith(path.resolve(folder) + path.sep)) return null;
  return fs.existsSync(full) ? full : null;
}

/** Converts a user-generated 8:1 deck strip asset into a <= 9.2 KB Mirabox-safe JPEG data URI. */
async function encodeCustomStripJpeg(file: string, dark: boolean): Promise<string | undefined> {
  let pipeline = sharp(file).resize(800, 100, { fit: 'cover', position: 'centre' });
  if (dark) pipeline = pipeline.modulate({ brightness: 0.62, saturation: 0.92 });
  const png = await pipeline.png().toBuffer();
  for (const quality of [74, 64, 54, 44]) {
    const jpg = await sharp(png).jpeg({ quality, mozjpeg: true }).toBuffer();
    if (jpg.length <= MAX_STRIP_BYTES || quality === 44) {
      return `data:image/jpeg;base64,${jpg.toString('base64')}`;
    }
  }
  return undefined;
}

/** Converts one of the 4 custom idle tile assets into a 112x112 JPEG data URI. */
async function encodeCustomTileJpeg(file: string, dark: boolean): Promise<string | undefined> {
  let pipeline = sharp(file).resize(112, 112, { fit: 'cover', position: 'centre' });
  if (dark) pipeline = pipeline.modulate({ brightness: 0.62, saturation: 0.92 });
  const jpg = await pipeline.jpeg({ quality: 72, mozjpeg: true }).toBuffer();
  return `data:image/jpeg;base64,${jpg.toString('base64')}`;
}

export async function deriveDeckArt(pack: ThemePack, dir: string, light: DeckPalette, dark: DeckPalette): Promise<DeckThemeArt | undefined> {
  const characterFile = tryArtPath(dir, pack, 'character');
  const landscapeFile = tryArtPath(dir, pack, 'landscape');
  const boatFile = tryArtPath(dir, pack, 'boat');
  const customStripFile = tryDeckFile(dir, pack, pack.deck?.stripArt);
  const customStripNightFile = tryDeckFile(dir, pack, pack.deck?.stripArtNight);
  const customTileFiles = (pack.deck?.idleTiles ?? [])
    .map((rel) => tryDeckFile(dir, pack, rel))
    .filter((f): f is string => Boolean(f));

  if (!characterFile && !landscapeFile && !boatFile && !customStripFile && !customStripNightFile && !customTileFiles.length) return undefined;

  const cacheKey = [
    pack.id, dir,
    light.bg, light.zone, light.primary ?? '', light.accent ?? '',
    dark.bg, dark.zone,
    fileStamp(characterFile), fileStamp(landscapeFile), fileStamp(boatFile),
    fileStamp(customStripFile), fileStamp(customStripNightFile),
    ...customTileFiles.map(fileStamp),
  ].join('|');
  const cached = artCache.get(cacheKey);
  if (cached) return cached;

  const charMode = pack.character?.mode ?? 'colour';
  const landMode = pack.art.landscape?.mode ?? 'photo';
  const [home, homeDark, stripLight, stripDark, autoTileLight, autoTileDark, customTilesLight, customTilesDark, badge] = await Promise.all([
    buildHomeKeyJpeg(light, false, characterFile, charMode, boatFile, landscapeFile).catch(() => undefined),
    buildHomeKeyJpeg(dark, true, characterFile, charMode, boatFile, landscapeFile).catch(() => undefined),
    customStripFile
      ? encodeCustomStripJpeg(customStripFile, false).catch(() => undefined)
      : buildStripJpeg(light, false, characterFile, charMode, landscapeFile, landMode).catch(() => undefined),
    customStripNightFile
      ? encodeCustomStripJpeg(customStripNightFile, false).catch(() => undefined)
      : customStripFile
        ? encodeCustomStripJpeg(customStripFile, true).catch(() => undefined)
        : buildStripJpeg(dark, true, characterFile, charMode, landscapeFile, landMode).catch(() => undefined),
    customTileFiles.length
      ? Promise.resolve(undefined)
      : buildIdleTileJpeg(light, false, landscapeFile, characterFile, charMode).catch(() => undefined),
    customTileFiles.length
      ? Promise.resolve(undefined)
      : buildIdleTileJpeg(dark, true, landscapeFile, characterFile, charMode).catch(() => undefined),
    customTileFiles.length
      ? Promise.all(customTileFiles.map((f) => encodeCustomTileJpeg(f, false).catch(() => undefined)))
      : Promise.resolve([]),
    customTileFiles.length
      ? Promise.all(customTileFiles.map((f) => encodeCustomTileJpeg(f, true).catch(() => undefined)))
      : Promise.resolve([]),
    boatFile ? buildBadgePng(boatFile).catch(() => undefined) : Promise.resolve(undefined),
  ]);

  const tileSlots = ['boat', 'pine', 'peak', 'far', 'rock'] as const;
  const mapTiles = (list: Array<string | undefined>, fallback: string | undefined): Record<string, string> | undefined => {
    const valid = list.filter((x): x is string => Boolean(x));
    if (valid.length) {
      return Object.fromEntries(tileSlots.map((slot, i) => [slot, valid[i % valid.length]]));
    }
    if (fallback) {
      return Object.fromEntries(tileSlots.map((slot) => [slot, fallback]));
    }
    return undefined;
  };
  const keys = mapTiles(customTilesLight, autoTileLight);
  const keysDark = mapTiles(customTilesDark, autoTileDark);

  const art: DeckThemeArt = {
    ...(home ? { home } : {}),
    ...(homeDark ? { homeDark } : {}),
    ...(stripLight ? { strip: [stripLight] } : {}),
    ...(stripDark ? { stripDark: [stripDark] } : {}),
    ...(keys ? { keys } : {}),
    ...(keysDark ? { keysDark } : {}),
    ...(badge ? { badge } : {}),
  };
  if (Object.keys(art).length === 0) return undefined;
  artCache.set(cacheKey, art);
  if (artCache.size > 24) {
    const firstKey = artCache.keys().next().value;
    if (firstKey !== undefined) artCache.delete(firstKey);
  }
  return art;
}

/** Full deck theme for one pack, including auto-derived key/strip/badge art (cached). */
export async function resolveDeckThemeOfPack(pack: ThemePack, dir = themesDir()): Promise<DeckTheme> {
  const base = deckThemeOfPack(pack);
  if (base.sumuk || !base.light || !base.dark) return base;
  const art = await deriveDeckArt(pack, dir, base.light, base.dark);
  return art ? { ...base, art } : base;
}

/** Full deck theme for the active look (`uiStyle` preference), including auto-derived art. */
export async function resolveDeckTheme(look: string | null | undefined, dir = themesDir()): Promise<DeckTheme> {
  const id = look || 'sumuk';
  if (id === 'sumuk' || id === 'warm' || id === 'classic') return deckThemeOf(id, dir);
  try {
    const pack = readPack(id, dir);
    return await resolveDeckThemeOfPack(pack, dir);
  } catch {
    return SUMUK(id);
  }
}

// ── The theme board's deck preview: the plugin's own drawing code, so the preview is the deck ──

let appRoot: string | null = null;
/** The server's app folder (apps/web); the plugin sits beside it in apps/deck. */
export function setDeckAppRoot(root: string): void {
  appRoot = root;
}

type Render = {
  lookOf: (settings: Record<string, unknown>, hour?: number) => unknown;
  renderKey: (row: unknown, o: Record<string, unknown>) => string;
  renderBackKey: (o: Record<string, unknown>) => string;
  renderHomeKey: (counts: Record<string, unknown>, o: Record<string, unknown>) => string;
  renderUsageKey: (value: unknown, o: Record<string, unknown>) => string;
  renderSideKey: (slot: 'top' | 'bottom', o: Record<string, unknown>) => string;
  renderStrip: (strip: unknown, o: Record<string, unknown>) => string[];
  renderVirtualStripKey: (slot: number, totalCols: number, strip: unknown, o: Record<string, unknown>) => string;
  renderInfobar: (strip: unknown, o: Record<string, unknown>) => string;
  renderOverlayKey: (slot: { role: string; row: unknown }, o: Record<string, unknown>) => string;
};
type SummaryHelper = {
  overlayPlan: (strip: unknown, o: { summaryMode: string; slotCount: number; userPicked: boolean }) => { active: boolean; slots: Array<{ role: string; row: unknown }> };
};
let render: Render | null = null;
let summaryHelper: SummaryHelper | null = null;
function plugin(): Render {
  if (render) return render;
  if (!appRoot) throw Object.assign(new Error('deck preview: app root not set'), { statusCode: 503 });
  const file = path.resolve(appRoot, '..', 'deck', 'plugin', 'com.naru.deck.sdPlugin', 'bin', 'render.js');
  render = createRequire(import.meta.url)(file) as Render;
  return render;
}
function summaryMod(): SummaryHelper {
  if (summaryHelper) return summaryHelper;
  if (!appRoot) throw Object.assign(new Error('deck preview: app root not set'), { statusCode: 503 });
  const file = path.resolve(appRoot, '..', 'deck', 'plugin', 'com.naru.deck.sdPlugin', 'bin', 'summary.js');
  summaryHelper = createRequire(import.meta.url)(file) as SummaryHelper;
  return summaryHelper;
}

export type PreviewDeviceId = 'mirabox-n4pro' | 'elgato-mk2' | 'elgato-mini' | 'elgato-neo' | 'elgato-xl';
export type PreviewState = 'idle' | 'banner' | 'detail';

const PREVIEW_DEVICES: Record<PreviewDeviceId, { cols: number; rows: number; density: 'compact' | 'standard'; summaryMode: string; bezelGapRatio: number }> = {
  'mirabox-n4pro': { cols: 5, rows: 2, density: 'standard', summaryMode: 'physical-strip', bezelGapRatio: 0.14 },
  'elgato-mk2': { cols: 5, rows: 3, density: 'compact', summaryMode: 'virtual-strip', bezelGapRatio: 0.2 },
  'elgato-mini': { cols: 3, rows: 2, density: 'compact', summaryMode: 'full-overlay', bezelGapRatio: 0.22 },
  'elgato-neo': { cols: 4, rows: 2, density: 'compact', summaryMode: 'infobar-overlay', bezelGapRatio: 0.2 },
  'elgato-xl': { cols: 8, rows: 4, density: 'standard', summaryMode: 'virtual-strip', bezelGapRatio: 0.18 },
};

export function normalizePreviewDevice(value: unknown): PreviewDeviceId {
  return typeof value === 'string' && value in PREVIEW_DEVICES ? (value as PreviewDeviceId) : 'mirabox-n4pro';
}
export function normalizePreviewState(value: unknown): PreviewState {
  return value === 'banner' || value === 'detail' ? value : 'idle';
}

const MIN = 60_000;
/** Fixed example sessions (not the user's): one of every state the keys draw. */
function sampleRows(now: number, lang: string) {
  const ko = lang !== 'en';
  const at = (minutes: number) => new Date(now - minutes * MIN).toISOString();
  const rows: Array<Record<string, unknown> | null> = [
    { state: 'new', seal: ko ? '맥' : 'M', isHub: true, projectName: ko ? '나루' : 'naru', title: ko ? '설정 화면 다듬기' : 'Tidy the settings', since: at(1) },
    { state: 'wait', waiting: 'question', seal: ko ? '집' : 'H', projectName: ko ? '모바일 앱' : 'mobile-app', title: ko ? '로그인 방식 정하기' : 'Pick a sign-in', since: at(4), waitingDetail: ko ? 'Google 로그인과 이메일 중 무엇으로 할까요?' : 'Google sign-in or email?' },
    { state: 'seen', seal: ko ? '일' : 'W', projectName: ko ? '진료 도우미' : 'studio-app', title: ko ? '작업실 창 키 확인' : 'Check the studio key', since: at(25) },
    { state: 'new', seal: ko ? '집' : 'H', projectName: ko ? '설치 안내' : 'docs', title: ko ? '설치 문서 고치기' : 'Fix the install notes', since: at(40) },
    { state: 'stop', seal: ko ? '솔' : 'S', projectName: ko ? '안드로이드' : 'android', title: ko ? '안드로이드 빌드' : 'Android build', since: at(55) },
    { state: 'limit', seal: ko ? '맥' : 'M', isHub: true, projectName: ko ? '아침 정리' : 'briefing', title: ko ? '아침 정리 보내기' : 'Send the morning notes', since: at(70), schedule: ko ? '내일 09:00' : 'Tomorrow 09:00' },
    { state: 'run', seal: ko ? '맥' : 'M', isHub: true, projectName: ko ? '나루' : 'naru', title: ko ? '사이드바 정렬 고치기' : 'Fix the sidebar order', since: at(6) },
    null,
  ];
  const computer: Record<string, string> = { 맥: 'Mac', M: 'Mac', 집: 'PC', H: 'PC', 일: 'Work', W: 'Work', 솔: 'Studio', S: 'Studio' };
  return rows.map((row, index): (Record<string, unknown> & { state?: string }) | null => (
    row ? { sessionId: `preview-${index}`, computerId: 'preview', computerName: computer[String(row.seal)] ?? 'Mac', turnCount: 3, deckHead: row.title, ...row } : null
  ));
}

/** Example plan usage: three AIs, the shapes they really come in (no 5-hour window, a model window, one 30-day window). */
function sampleUsages(now: number) {
  const at = (hours: number) => new Date(now + hours * 3_600_000).toISOString();
  return [
    { provider: 'claude', name: 'Claude', plan: 'Max', usage: { fiveHour: null, weekly: { usedPct: 34, resetsAt: at(70) }, models: [{ name: 'Fable', usedPct: 12, resetsAt: at(70) }] } },
    { provider: 'gemini', name: 'Gemini', plan: 'AI Ultra', usage: { fiveHour: { usedPct: 74, resetsAt: at(3) }, weekly: { usedPct: 40, resetsAt: at(100) }, models: [{ name: 'Claude & GPT', usedPct: 50, resetsAt: at(30) }] } },
    { provider: 'codex', name: 'Codex', plan: 'Free', usage: { fiveHour: null, weekly: null, models: [{ name: '30d', usedPct: 100, resetsAt: at(300) }] } },
  ];
}

/**
 * The deck as a theme would dress it across supported devices & states (deck-universal §5.3).
 * Uses the exact same plugin renderer (render.js) so preview pixels match physical hardware 1:1.
 */
export function renderDeckPreview(
  theme: DeckTheme,
  {
    night = false,
    usagePage = -1,
    lang = 'ko',
    now = Date.now(),
    device = 'mirabox-n4pro',
    state = 'idle',
  }: { night?: boolean; usagePage?: number; lang?: string; now?: number; device?: PreviewDeviceId; state?: PreviewState } = {},
) {
  const r = plugin();
  const devId = normalizePreviewDevice(device);
  const spec = PREVIEW_DEVICES[devId];
  const st = normalizePreviewState(state);
  const hour = night ? 0 : 12;
  const settings = theme.sumuk ? { style: 'sumuk', ground: 'hanji', nightInk: true, lang } : { style: 'theme', theme, nightInk: true, lang };
  const look = r.lookOf(settings, hour);
  const rows = sampleRows(now, lang);
  const counts = { wait: 1, run: 1, stop: 1, new: 2, today: 8 };
  const finishedRow = rows[0] ?? null;
  const waitingRow = rows.find((row) => row?.state === 'wait') ?? finishedRow;
  const activeRow = st === 'detail' ? waitingRow : finishedRow;
  const stripModel = st === 'banner'
    ? { kind: 'banner', row: finishedRow, remaining: 0.72, more: 1 }
    : st === 'detail'
      ? { kind: 'detail', row: waitingRow, page: 0 }
      : { kind: 'idle', counts, top: waitingRow, marks: { wait: 1, new: 0 }, paintingOffset: 0 };
  const keyOpts = { look, now, density: spec.density };
  const home = r.renderHomeKey({ wait: 1, new: 2, run: 1 }, { look, density: spec.density });
  const usages = sampleUsages(now);

  if (devId === 'mirabox-n4pro') {
    const keys = rows.map((row, index) => r.renderKey(row, {
      ...keyOpts, index,
      selected: st === 'detail' && row === waitingRow,
      dimmed: st === 'detail' && Boolean(row) && row !== waitingRow,
      fresh: st === 'banner' && row === finishedRow,
    }));
    const top = r.renderSideKey('top', { look, counts: { wait: 1, new: 2, run: 1 }, picked: st === 'detail' });
    const bottom = r.renderSideKey('bottom', { look, usage: usages, usagePage, picked: st === 'detail' });
    const strip = r.renderStrip(stripModel, { look, now, idleStrip: 'landscape', joined: true, hour });
    return {
      device: devId,
      cols: spec.cols,
      rows: spec.rows,
      summaryMode: spec.summaryMode,
      keys: [...keys.slice(0, 4), top, ...keys.slice(4, 8), bottom],
      home,
      strip,
      infobar: null as string | null,
      usageKeyIndex: 9,
      usagePages: 3,
    };
  }

  if (devId === 'elgato-mini' || devId === 'elgato-neo') {
    const total = spec.cols * spec.rows;
    const plan = summaryMod().overlayPlan(stripModel, {
      summaryMode: spec.summaryMode,
      slotCount: total,
      userPicked: st === 'detail',
    });
    const keys: string[] = [];
    if (plan.active) {
      for (let i = 0; i < total; i++) {
        keys.push(r.renderOverlayKey(plan.slots[i] ?? { role: 'blank', row: activeRow }, keyOpts));
      }
    } else {
      let seatIdx = 0;
      const seatLimit = total - 1;
      for (let rIdx = 0; rIdx < spec.rows; rIdx++) {
        for (let cIdx = 0; cIdx < spec.cols; cIdx++) {
          if (rIdx === 0 && cIdx === spec.cols - 1) {
            keys.push(r.renderBackKey({ look, density: spec.density }));
          } else if (seatIdx === seatLimit - 1 && rows.filter(Boolean).length > seatLimit) {
            keys.push(r.renderKey(null, { ...keyOpts, index: seatIdx, more: rows.filter(Boolean).length - (seatLimit - 1) }));
            seatIdx++;
          } else {
            const row = rows[seatIdx] ?? null;
            keys.push(r.renderKey(row, { ...keyOpts, index: seatIdx, fresh: st === 'banner' && row === finishedRow }));
            seatIdx++;
          }
        }
      }
    }
    const infobar = devId === 'elgato-neo' ? r.renderInfobar(stripModel, { look, now }) : null;
    return {
      device: devId,
      cols: spec.cols,
      rows: spec.rows,
      summaryMode: spec.summaryMode,
      keys,
      home,
      strip: [] as string[],
      infobar,
      usageKeyIndex: -1,
      usagePages: 3,
    };
  }

  // Mode B virtual-strip devices: MK.2 (5x3 = 15 keys) and XL (8x4 = 32 keys)
  const keys: string[] = [];
  let seatIdx = 0;
  let usageKeyIndex = -1;
  for (let rIdx = 0; rIdx < spec.rows; rIdx++) {
    for (let cIdx = 0; cIdx < spec.cols; cIdx++) {
      const flat = rIdx * spec.cols + cIdx;
      if (rIdx === spec.rows - 1 && cIdx < 5) {
        keys.push(r.renderVirtualStripKey(cIdx, 5, stripModel, { ...keyOpts, bezelGapRatio: spec.bezelGapRatio, idleStrip: 'landscape' }));
      } else if (cIdx === spec.cols - 1 && rIdx === 0) {
        keys.push(r.renderBackKey({ look, density: spec.density }));
      } else if (devId === 'elgato-mk2' && cIdx === 4 && rIdx === 1) {
        usageKeyIndex = flat;
        keys.push(r.renderUsageKey(usages, { look, density: spec.density, usagePage }));
      } else if (devId === 'elgato-xl' && cIdx === 7 && rIdx === 1) {
        keys.push(r.renderSideKey('top', { look, counts: { wait: 1, new: 2, run: 1 }, picked: st === 'detail' }));
      } else if (devId === 'elgato-xl' && cIdx === 7 && rIdx === 2) {
        usageKeyIndex = flat;
        keys.push(r.renderSideKey('bottom', { look, usage: usages, usagePage, picked: st === 'detail' }));
      } else {
        const row = rows[seatIdx] ?? null;
        keys.push(r.renderKey(row, {
          ...keyOpts,
          index: seatIdx,
          selected: st === 'detail' && row === waitingRow,
          dimmed: st === 'detail' && Boolean(row) && row !== waitingRow,
          fresh: st === 'banner' && row === finishedRow,
        }));
        seatIdx++;
      }
    }
  }
  return {
    device: devId,
    cols: spec.cols,
    rows: spec.rows,
    summaryMode: spec.summaryMode,
    keys,
    home,
    strip: [] as string[],
    infobar: null as string | null,
    usageKeyIndex,
    usagePages: 3,
  };
}
