/**
 * naru (docs/specs/theming.md §1, §7): theme packs on disk and the CSS they become.
 *
 * A pack is a folder `<themes dir>/<id>/theme.json`. Only data: the schema is
 * checked strictly, colours are computed from the seed (theme.colors.ts), and
 * this file writes the CSS — a pack never carries CSS or code of its own.
 *
 * P0a (2026-11-30) reads `base`, `seed`, `overrides` and `fonts.heading`; P0b adds
 * `scenes`, `art`, `character`, `words` and `fonts.brush` (shared/themeSlots.ts holds
 * the allowed values). `icon` and `credits` are accepted for later phases.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  ART_FILE, BUILTIN_LOOKS, FONT_CHOICES, LANDSCAPE_ANCHORS, RETIRED_SCENES, SCENE_NAMES, VERSE_LIMITS, WORD_KEYS, WORD_LANGUAGES, isSceneValue, resolveScenes,
} from '../../../shared/themeSlots.js';
import type { BuiltinLook, FontChoice, LandscapeAnchor, PackWords, Scenes, WordKey, WordLanguage } from '../../../shared/themeSlots.js';
import { COLOR_TOKENS, PALETTE_FAMILIES, PALETTE_STEPS, computeThemeColors, hslTriplet, isHex, rgbChannels } from './theme.colors.js';
import type { Side, SideColors, ThemeColors, ThemeOverrides, ThemeSeed } from './theme.colors.js';
import type { PackArtInfo, RunnerStrip, RunnerVariant, ThemeRunner } from '../../../shared/themeSlots.js';
import { SHIPPED_PACKS, isShippedPackId } from '../../../shared/shippedThemes.js';
import { findFont, fontFamilyName } from '../../../shared/fontCatalog.js';
import { BUILTIN_THEMES } from '../../../shared/builtinThemes.js';
import { findApplicationRoot, getModuleDirectory } from '../../shared/utils.js';

export { BUILTIN_LOOKS };
export type { BuiltinLook };

export const THEME_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

const HEADING_FONTS: Record<FontChoice, string> = {
  gungseo: '"Chosun Gungseo", "Apple SD Gothic Neo", "Malgun Gothic", serif',
  pretendard: '"Pretendard Variable", -apple-system, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif',
};
/** The brush lettering (wordmark, verses): one family name, the fallback is `serif` (tailwind `font-brush`). */
const BRUSH_FONTS: Record<FontChoice, string> = {
  gungseo: '"Chosun Gungseo"',
  pretendard: '"Pretendard Variable"',
};

const LATER_SECTIONS = ['icon', 'credits', 'deck', 'runner'] as const;
const TOP_KEYS = new Set(['id', 'name', 'base', 'seed', 'colors', 'overrides', 'fonts', 'scenes', 'art', 'character', 'words', ...LATER_SECTIONS]);
// Packs are strictly data-only: code/markup top-level fields are always refused.
const FORBIDDEN_CODE_KEYS = new Set(['css', 'style', 'styles', 'js', 'javascript', 'script', 'scripts', 'html', 'code']);

export type DeckPackSection = {
  idleBackground?: 'tiles' | 'mosaic' | 'solid';
  stripArt?: string;
  stripArtNight?: string;
  idleTiles?: string[];
  stripMode?: 'art' | 'count' | 'clock';
  appButtonStyle?: 'theme-card' | 'native';
  keyCorners?: 'inherit' | 'square' | 'soft' | 'round';
  stampStyle?: 'inherit' | 'seal' | 'badge';
  nightDark?: boolean;
};

export type ThemePack = {
  id: string;
  name: { ko: string; en: string };
  base: BuiltinLook;
  seed: ThemeSeed;
  overrides: ThemeOverrides;
  fonts: { heading?: string; brush?: string; body?: string };
  /**
   * 'base' (2026-12-01): the pack wears its base look's own hand-tuned colours (index.css,
   * `data-naru-colors`) — a copy of 수묵 to edit looks exactly like 수묵 until a colour is
   * changed. The seed is still there: it is what a colour change starts from.
   */
  colors?: 'base';
  /** Only the scenes the pack names; the rest are its base's (resolveScenes). */
  scenes: Partial<Scenes>;
  art: {
    landscape?: { file: string; mode: 'mask' | 'photo'; anchor: LandscapeAnchor };
    boat?: { file: string };
    /** Behind the chat, blurred and faint (2026-12-01). `none`: nothing there. Missing: the first-screen picture. */
    chat?: { file: string } | { none: true };
  };
  character?: { file: string; small?: string; mode: 'mask' | 'colour' };
  words: Partial<Record<WordLanguage, PackWords>>;
  /** Optional deck-specific overrides & custom generated art (deck-universal §5.2; webp/png only). */
  deck?: DeckPackSection;
  /** Optional animated token runner sprites (token-runner). */
  runner?: ThemeRunner;
};

export type PackSummary = {
  id: string;
  name: { ko: string; en: string };
  base: BuiltinLook;
  first: Side;
  /** ground · primary · accent of the first side, for a swatch strip. */
  swatch: string[];
  /** The first side as computed (after contrast correction), for a small picture of the theme (P1 theme tab). */
  preview: { background: string; foreground: string; muted: string; primary: string; onPrimary: string; card: string; border: string; river: string };
  /** The layout it uses, so the card can say "수묵 배치" or not. */
  scenes: Scenes;
  /** Real art flags so Settings › Theme cards can show actual first-screen & character thumbnails. */
  hasLandscape?: boolean;
  landscapeMode?: 'mask' | 'photo';
  hasCharacter?: boolean;
  characterMode?: 'mask' | 'colour';
  /** Comes with naru (shared/shippedThemes.ts): on every computer already, never copied. */
  shipped?: boolean;
};

export const themesDir = (env: NodeJS.ProcessEnv = process.env) =>
  env.NARU_THEMES_DIR ? path.resolve(env.NARU_THEMES_DIR) : path.join(os.homedir(), '.naru', 'themes');

/** Bundled pictures for shipped packs (`server/modules/theme/shipped/<id>`), from source or dist-server. */
export const shippedPackDir = (id: string) =>
  path.join(findApplicationRoot(getModuleDirectory(import.meta.url)), 'server', 'modules', 'theme', 'shipped', id);

/**
 * Where a pack's files live: the bundled folder for a shipped pack, else the user's themes folder.
 * 2026-12-06: a shipped pack is never read from the themes folder. Editing one makes a copy under a
 * new id ("내 …", theme.drafts.ts), so a folder there with a shipped id is a leftover from before the
 * pack shipped (냥이 코딩 made on the board on 12-02, shipped on 12-03) — and it hid the shipped
 * pack's newer pictures: the paw in place of the boat, and on a computer whose copy had no
 * character, the app icon.
 */
export function packFolder(id: string, dir = themesDir()): string {
  if (isShippedPackId(id)) return shippedPackDir(id);
  return path.join(dir, id);
}

/** Raw JSON of a pack (needed for fields validated later, such as `icon`), from disk or SHIPPED_PACKS. */
export function readPackRaw(id: string, dir = themesDir()): Record<string, unknown> | null {
  if (!THEME_ID.test(id)) return null;
  const shipped = SHIPPED_PACKS.find((raw) => raw.id === id);
  if (shipped) return shipped; // never a leftover copy in the themes folder (packFolder)
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(path.join(dir, id, 'theme.json'), 'utf8'));
    if (isRecord(parsed)) return parsed;
  } catch {
    // No pack there.
  }
  return null;
}

/** A theme board's own chat runs in `<themes>/.drafts/<id>`: lists of projects and sessions leave those out. */
export const isThemeDraftPath = (projectPath: string | null | undefined, env: NodeJS.ProcessEnv = process.env) => {
  if (!projectPath) return false;
  const drafts = path.join(themesDir(env), '.drafts') + path.sep;
  return path.resolve(projectPath).startsWith(drafts) || path.resolve(projectPath) + path.sep === drafts;
};

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const shortText = (value: unknown, max = 40) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;

/** Throws with a plain reason; returns the pack with defaults filled. */
export function validatePack(raw: unknown, folderId?: string, options: { builtin?: boolean } = {}): ThemePack {
  if (!isRecord(raw)) throw new Error('theme.json is not an object');
  for (const key of Object.keys(raw)) {
    if (TOP_KEYS.has(key)) continue;
    if (FORBIDDEN_CODE_KEYS.has(key.toLowerCase())) throw new Error(`unknown field "${key}"`);
    // D3-pre forward-compatibility: ignore unknown data sections from newer naru versions with a warning
    // so older computers keep loading synced packs instead of dropping the whole theme.
    if (!isRecord(raw[key]) && !Array.isArray(raw[key])) throw new Error(`unknown field "${key}"`);
    console.warn(`[theme] ignoring unknown top-level section "${key}" in pack "${String(raw.id || folderId || '?')}"`);
  }
  const { id, name, base, seed, overrides = {}, fonts = {} } = raw;
  if (typeof id !== 'string' || !THEME_ID.test(id)) throw new Error('id must be lower-case letters, digits and "-" (max 40)');
  if (!options.builtin && (BUILTIN_LOOKS as readonly string[]).includes(id)) throw new Error(`id "${id}" is a built-in look`);
  if (folderId !== undefined && id !== folderId) throw new Error(`id "${id}" does not match its folder "${folderId}"`);
  if (!isRecord(name) || !shortText(name.ko) || !shortText(name.en)) throw new Error('name needs ko and en (1-40 characters)');
  if (typeof base !== 'string' || !(BUILTIN_LOOKS as readonly string[]).includes(base)) throw new Error('base must be warm, classic or sumuk');

  if (!isRecord(seed)) throw new Error('seed is missing');
  for (const key of ['ground', 'ink', 'primary', 'accent'] as const) if (!isHex(seed[key])) throw new Error(`seed.${key} must be #rrggbb`);
  const first = seed.first ?? 'light';
  const corners = seed.corners ?? 'soft';
  const surface = seed.surface ?? 'paper';
  if (first !== 'light' && first !== 'dark') throw new Error('seed.first must be light or dark');
  if (!['square', 'soft', 'round'].includes(corners as string)) throw new Error('seed.corners must be square, soft or round');
  if (surface !== 'paper' && surface !== 'glass') throw new Error('seed.surface must be paper or glass');
  for (const key of Object.keys(seed)) if (!['ground', 'ink', 'primary', 'accent', 'first', 'corners', 'surface'].includes(key)) throw new Error(`unknown seed field "${key}"`);

  if (!isRecord(overrides)) throw new Error('overrides must be an object');
  for (const [side, values] of Object.entries(overrides)) {
    if (side !== 'light' && side !== 'dark') throw new Error(`overrides.${side}: only light and dark`);
    if (!isRecord(values)) throw new Error(`overrides.${side} must be an object`);
    for (const [token, value] of Object.entries(values)) {
      if (!(COLOR_TOKENS as readonly string[]).includes(token)) throw new Error(`overrides.${side}.${token} is not a colour token`);
      if (!isHex(value)) throw new Error(`overrides.${side}.${token} must be #rrggbb`);
    }
  }

  if (!isRecord(fonts)) throw new Error('fonts must be an object');
  for (const key of Object.keys(fonts)) if (key !== 'heading' && key !== 'brush' && key !== 'body') throw new Error(`unknown fonts field "${key}"`);
  for (const key of ['heading', 'brush', 'body'] as const) {
    // naru's two fonts, or any catalog font that suits the role (shared/fontCatalog.ts, downloaded on use).
    const catalog = findFont(fonts[key]);
    // The body takes only fonts made for long text (no brush face, even naru's own).
    const named = key !== 'body' && (FONT_CHOICES as readonly string[]).includes(String(fonts[key]));
    if (fonts[key] !== undefined && !named && !(catalog && catalog.roles.includes(key))) {
      throw new Error(`fonts.${key} must be one of ${FONT_CHOICES.join(', ')} or a ${key} font from naru's font list`);
    }
  }
  if (raw.colors !== undefined && raw.colors !== 'base') throw new Error('colors may only be "base" (the base look\'s own colours)');

  for (const key of LATER_SECTIONS) if (raw[key] !== undefined && !isRecord(raw[key]) && !Array.isArray(raw[key])) throw new Error(`${key} must be an object`);

  const scenes = checkScenes(raw.scenes);
  const art = checkArt(raw.art);
  const character = checkCharacter(raw.character);
  const words = checkWords(raw.words);
  const deck = checkDeck(raw.deck);
  const runner = checkRunner(raw.runner);

  return {
    id,
    name: { ko: (name.ko as string).trim(), en: (name.en as string).trim() },
    base: base as BuiltinLook,
    seed: { ground: seed.ground as string, ink: seed.ink as string, primary: seed.primary as string, accent: seed.accent as string, first, corners: corners as ThemeSeed['corners'], surface },
    overrides: overrides as ThemeOverrides,
    fonts: {
      ...(fonts.heading ? { heading: String(fonts.heading) } : {}),
      ...(fonts.brush ? { brush: String(fonts.brush) } : {}),
      ...(fonts.body ? { body: String(fonts.body) } : {}),
    },
    ...(raw.colors === 'base' ? { colors: 'base' as const } : {}),
    scenes,
    art,
    ...(character ? { character } : {}),
    words,
    ...(deck ? { deck } : {}),
    ...(runner ? { runner } : {}),
  };
}

const artFileOf = (value: unknown, where: string): string => {
  if (typeof value !== 'string' || !ART_FILE.test(value)) throw new Error(`${where} must be art/<name>.webp or .png (lower case)`);
  return value;
};

const DECK_KEYS = new Set(['idleBackground', 'stripArt', 'stripArtNight', 'idleTiles', 'stripMode', 'appButtonStyle', 'keyCorners', 'stampStyle', 'nightDark']);
function checkDeck(raw: unknown): DeckPackSection | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) throw new Error('deck must be an object');
  const out: DeckPackSection = {};
  for (const key of Object.keys(raw)) {
    if (!DECK_KEYS.has(key)) throw new Error(`unknown deck field "${key}"`);
  }
  if (raw.idleBackground !== undefined) {
    if (!['tiles', 'mosaic', 'solid'].includes(String(raw.idleBackground))) throw new Error('deck.idleBackground must be tiles, mosaic or solid');
    out.idleBackground = raw.idleBackground as DeckPackSection['idleBackground'];
  }
  if (raw.stripArt !== undefined) out.stripArt = artFileOf(raw.stripArt, 'deck.stripArt');
  if (raw.stripArtNight !== undefined) out.stripArtNight = artFileOf(raw.stripArtNight, 'deck.stripArtNight');
  if (raw.idleTiles !== undefined) {
    if (!Array.isArray(raw.idleTiles) || raw.idleTiles.length > 4) throw new Error('deck.idleTiles must be an array of at most 4 art files');
    out.idleTiles = raw.idleTiles.map((item, i) => artFileOf(item, `deck.idleTiles[${i}]`));
  }
  if (raw.stripMode !== undefined) {
    if (!['art', 'count', 'clock'].includes(String(raw.stripMode))) throw new Error('deck.stripMode must be art, count or clock');
    out.stripMode = raw.stripMode as DeckPackSection['stripMode'];
  }
  if (raw.appButtonStyle !== undefined) {
    if (!['theme-card', 'native'].includes(String(raw.appButtonStyle))) throw new Error('deck.appButtonStyle must be theme-card or native');
    out.appButtonStyle = raw.appButtonStyle as DeckPackSection['appButtonStyle'];
  }
  if (raw.keyCorners !== undefined) {
    if (!['inherit', 'square', 'soft', 'round'].includes(String(raw.keyCorners))) throw new Error('deck.keyCorners must be inherit, square, soft or round');
    out.keyCorners = raw.keyCorners as DeckPackSection['keyCorners'];
  }
  if (raw.stampStyle !== undefined) {
    if (!['inherit', 'seal', 'badge'].includes(String(raw.stampStyle))) throw new Error('deck.stampStyle must be inherit, seal or badge');
    out.stampStyle = raw.stampStyle as DeckPackSection['stampStyle'];
  }
  if (raw.nightDark !== undefined) {
    if (typeof raw.nightDark !== 'boolean') throw new Error('deck.nightDark must be a boolean');
    out.nightDark = raw.nightDark;
  }
  return Object.keys(out).length ? out : undefined;
}

const RUNNER_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
function checkRunnerStrip(raw: unknown, where: string): RunnerStrip {
  if (!isRecord(raw)) throw new Error(`${where} must be an object`);
  const file = artFileOf(raw.file, `${where}.file`);
  const frames = Number(raw.frames);
  const frameWidth = Number(raw.frameWidth);
  const frameHeight = Number(raw.frameHeight);
  if (!Number.isInteger(frames) || frames < 1 || frames > 32) throw new Error(`${where}.frames must be an integer 1-32`);
  if (!Number.isInteger(frameWidth) || frameWidth < 16 || frameWidth > 1024) throw new Error(`${where}.frameWidth must be 16-1024`);
  if (!Number.isInteger(frameHeight) || frameHeight < 16 || frameHeight > 1024) throw new Error(`${where}.frameHeight must be 16-1024`);
  return { file, frames, frameWidth, frameHeight };
}

function checkRunner(raw: unknown): ThemeRunner | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isRecord(raw)) throw new Error('runner must be an object');
  if (!Array.isArray(raw.variants) || raw.variants.length === 0 || raw.variants.length > 8) {
    throw new Error('runner.variants must be an array of 1-8 variants');
  }
  const seen = new Set<string>();
  const variants: RunnerVariant[] = raw.variants.map((item, idx) => {
    const where = `runner.variants[${idx}]`;
    if (!isRecord(item)) throw new Error(`${where} must be an object`);
    if (typeof item.id !== 'string' || !RUNNER_ID.test(item.id)) throw new Error(`${where}.id must be lower-case letters, digits and "-"`);
    if (seen.has(item.id)) throw new Error(`duplicate runner variant id "${item.id}"`);
    seen.add(item.id);
    if (!isRecord(item.label) || !shortText(item.label.ko, 30) || !shortText(item.label.en, 30)) {
      throw new Error(`${where}.label needs ko and en (1-30 characters)`);
    }
    const run = checkRunnerStrip(item.run, `${where}.run`);
    const turbo = item.turbo !== undefined && item.turbo !== null ? checkRunnerStrip(item.turbo, `${where}.turbo`) : undefined;
    let idle: RunnerVariant['idle'];
    if (item.idle !== undefined && item.idle !== null) {
      if (!isRecord(item.idle)) throw new Error(`${where}.idle must be an object`);
      const file = artFileOf(item.idle.file, `${where}.idle.file`);
      const frameWidth = Number(item.idle.frameWidth);
      const frameHeight = Number(item.idle.frameHeight);
      if (!Number.isInteger(frameWidth) || frameWidth < 16 || frameWidth > 1024) throw new Error(`${where}.idle.frameWidth must be 16-1024`);
      if (!Number.isInteger(frameHeight) || frameHeight < 16 || frameHeight > 1024) throw new Error(`${where}.idle.frameHeight must be 16-1024`);
      idle = { file, frameWidth, frameHeight };
    }
    return {
      id: item.id,
      label: { ko: (item.label.ko as string).trim(), en: (item.label.en as string).trim() },
      run,
      ...(turbo ? { turbo } : {}),
      ...(idle ? { idle } : {}),
      ...(item.pixelated === true ? { pixelated: true } : {}),
      ...(item.inkMask === true ? { inkMask: true } : {}),
    };
  });
  let defaultVariant: string | undefined;
  if (raw.defaultVariant !== undefined) {
    if (typeof raw.defaultVariant !== 'string' || !seen.has(raw.defaultVariant)) {
      throw new Error('runner.defaultVariant must match one of runner.variants');
    }
    defaultVariant = raw.defaultVariant;
  }
  return { ...(defaultVariant ? { defaultVariant } : {}), variants };
}

function checkScenes(raw: unknown): Partial<Scenes> {
  if (raw === undefined) return {};
  if (!isRecord(raw)) throw new Error('scenes must be an object');
  const scenes: Partial<Record<string, string>> = {};
  for (const [name, value] of Object.entries(raw)) {
    if (RETIRED_SCENES.includes(name)) continue; // e.g. `rail` in a pack made before 2026-12-06
    if (!(SCENE_NAMES as string[]).includes(name)) throw new Error(`unknown scene "${name}"`);
    if (!isSceneValue(name as keyof Scenes, value)) throw new Error(`scenes.${name}: "${String(value)}" is not one of its choices`);
    scenes[name] = value as string;
  }
  return scenes as Partial<Scenes>;
}

function checkArt(raw: unknown): ThemePack['art'] {
  if (raw === undefined) return {};
  if (!isRecord(raw)) throw new Error('art must be an object');
  const art: ThemePack['art'] = {};
  for (const [slot, value] of Object.entries(raw)) {
    if (!isRecord(value)) throw new Error(`art.${slot} must be an object`);
    if (slot === 'landscape') {
      for (const key of Object.keys(value)) if (!['file', 'mode', 'anchor'].includes(key)) throw new Error(`unknown art.landscape field "${key}"`);
      const mode = value.mode ?? 'mask';
      const anchor = value.anchor ?? 'bottom-right';
      if (mode !== 'mask' && mode !== 'photo') throw new Error('art.landscape.mode must be mask or photo');
      if (!(LANDSCAPE_ANCHORS as readonly string[]).includes(anchor as string)) throw new Error(`art.landscape.anchor must be one of ${LANDSCAPE_ANCHORS.join(', ')}`);
      art.landscape = { file: artFileOf(value.file, 'art.landscape.file'), mode, anchor: anchor as LandscapeAnchor };
    } else if (slot === 'boat') {
      for (const key of Object.keys(value)) if (key !== 'file') throw new Error(`unknown art.boat field "${key}"`);
      art.boat = { file: artFileOf(value.file, 'art.boat.file') };
    } else if (slot === 'chat') {
      for (const key of Object.keys(value)) if (key !== 'file' && key !== 'none') throw new Error(`unknown art.chat field "${key}"`);
      if (value.none === true && value.file === undefined) art.chat = { none: true };
      else art.chat = { file: artFileOf(value.file, 'art.chat.file') };
    } else {
      throw new Error(`unknown art slot "${slot}"`);
    }
  }
  return art;
}

function checkCharacter(raw: unknown): ThemePack['character'] {
  if (raw === undefined || raw === null) return undefined;
  if (!isRecord(raw)) throw new Error('character must be an object');
  for (const key of Object.keys(raw)) if (!['file', 'small', 'mode', 'poses'].includes(key)) throw new Error(`unknown character field "${key}"`);
  const mode = raw.mode ?? 'mask';
  if (mode !== 'mask' && mode !== 'colour') throw new Error('character.mode must be mask or colour');
  // Poses come with the board (P3); accepted as files now so a pack written for later still loads.
  if (raw.poses !== undefined) {
    if (!isRecord(raw.poses)) throw new Error('character.poses must be an object');
    for (const [pose, file] of Object.entries(raw.poses)) {
      if (!['waiting', 'working', 'done'].includes(pose)) throw new Error(`unknown pose "${pose}"`);
      if (file !== null) artFileOf(file, `character.poses.${pose}`);
    }
  }
  return {
    file: artFileOf(raw.file, 'character.file'),
    ...(raw.small !== undefined && raw.small !== null ? { small: artFileOf(raw.small, 'character.small') } : {}),
    mode,
  };
}

function checkWords(raw: unknown): ThemePack['words'] {
  if (raw === undefined) return {};
  if (!isRecord(raw)) throw new Error('words must be an object');
  const words: ThemePack['words'] = {};
  for (const [language, entries] of Object.entries(raw)) {
    if (!(WORD_LANGUAGES as readonly string[]).includes(language)) throw new Error(`words.${language}: only ${WORD_LANGUAGES.join(' and ')}`);
    if (!isRecord(entries)) throw new Error(`words.${language} must be an object`);
    const out: PackWords = {};
    for (const [key, value] of Object.entries(entries)) {
      if (key === 'verses') {
        if (!Array.isArray(value) || value.length > VERSE_LIMITS.count) throw new Error(`words.${language}.verses: up to ${VERSE_LIMITS.count} verses`);
        out.verses = value.map((verse, index) => {
          if (!Array.isArray(verse) || verse.length !== 2 || !verse.every((line) => shortText(line, VERSE_LIMITS.line))) {
            throw new Error(`words.${language}.verses[${index}]: two lines of 1-${VERSE_LIMITS.line} characters`);
          }
          return [verse[0].trim(), verse[1].trim()] as [string, string];
        });
        continue;
      }
      if (!Object.hasOwn(WORD_KEYS, key)) throw new Error(`words.${language}.${key} is not a word slot`);
      const max = WORD_KEYS[key as WordKey];
      if (!shortText(value, max)) throw new Error(`words.${language}.${key}: 1-${max} characters`);
      if (key === 'flowQuietCount' && !(value as string).includes('{{count}}')) throw new Error(`words.${language}.flowQuietCount must contain {{count}}`);
      if (/[<>]/.test(value as string)) throw new Error(`words.${language}.${key}: no < or >`);
      out[key as WordKey] = (value as string).trim();
    }
    words[language as WordLanguage] = out;
  }
  return words;
}

export type PackListing = { packs: PackSummary[]; problems: { folder: string; reason: string }[] };

function summarize(pack: ThemePack, shipped = false): PackSummary {
  const side = computeThemeColors(pack.seed, pack.overrides)[pack.seed.first];
  return {
    id: pack.id, name: pack.name, base: pack.base, first: pack.seed.first, swatch: [pack.seed.ground, pack.seed.primary, pack.seed.accent],
    preview: pack.colors === 'base' ? BUILTIN_THEMES[pack.base].preview : {
      background: side.tokens.background, foreground: side.tokens.foreground, muted: side.tokens['muted-foreground'], primary: side.tokens.primary,
      onPrimary: side.tokens['primary-foreground'], card: side.tokens.card, border: side.tokens.border, river: side.river,
    },
    scenes: resolveScenes(pack.base, pack.scenes),
    ...(pack.art.landscape ? { hasLandscape: true, landscapeMode: pack.art.landscape.mode } : {}),
    ...(pack.character ? { hasCharacter: true, characterMode: pack.character.mode } : {}),
    ...(shipped ? { shipped: true } : {}),
  };
}

/** Deletes a user-created custom theme pack from disk. Built-in and shipped packs are never deleted. */
export function deleteCustomPack(id: string, dir = themesDir()): void {
  if (!THEME_ID.test(id)) throw Object.assign(new Error('bad theme id'), { statusCode: 400 });
  if ((BUILTIN_LOOKS as readonly string[]).includes(id) || isShippedPackId(id)) {
    throw Object.assign(new Error('built-in themes cannot be deleted'), { statusCode: 400 });
  }
  const folder = path.join(dir, id);
  if (!fs.existsSync(folder)) throw Object.assign(new Error('no such theme'), { statusCode: 404 });
  fs.rmSync(folder, { recursive: true, force: true });
}

/** The packs that come with naru, checked like any other. */
export const shippedPacks = (): ThemePack[] => SHIPPED_PACKS.map((raw) => validatePack(raw));
const shippedOrder = (id: string) => {
  const index = SHIPPED_PACKS.findIndex((raw) => raw.id === id);
  return index === -1 ? Number.MAX_SAFE_INTEGER : index;
};

export function listPacks(dir = themesDir()): PackListing {
  const listing: PackListing = { packs: [], problems: [] };
  const addShipped = () => {
    for (const pack of shippedPacks()) if (!listing.packs.some((entry) => entry.id === pack.id)) listing.packs.push(summarize(pack, true));
    listing.packs.sort((a, b) =>
      Number(Boolean(b.shipped)) - Number(Boolean(a.shipped))
      || (a.shipped && b.shipped ? shippedOrder(a.id) - shippedOrder(b.id) : a.name.ko.localeCompare(b.name.ko, 'ko')));
  };
  let folders: fs.Dirent[];
  try {
    folders = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    addShipped();
    return listing; // no themes folder yet: the built-in looks and the shipped packs
  }
  for (const entry of folders) {
    // A shipped id there is a leftover copy (packFolder); the shipped pack itself is added below.
    if (!entry.isDirectory() || !THEME_ID.test(entry.name) || isShippedPackId(entry.name)) continue;
    try {
      const pack = readPack(entry.name, dir);
      listing.packs.push(summarize(pack));
    } catch (error) {
      listing.problems.push({ folder: entry.name, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  addShipped();
  return listing;
}

export function readPack(id: string, dir = themesDir()): ThemePack {
  if (!THEME_ID.test(id)) throw new Error('bad theme id');
  const shipped = SHIPPED_PACKS.find((raw) => raw.id === id);
  if (shipped) return validatePack(shipped); // never a leftover copy in the themes folder (packFolder)
  const file = path.join(dir, id, 'theme.json');
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    throw new Error('no theme.json');
  }
  if (text.length > 256 * 1024) throw new Error('theme.json is larger than 256 KB');
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('theme.json is not valid JSON');
  }
  return validatePack(raw, id);
}

function sideBlock(colors: SideColors): string[] {
  const lines = COLOR_TOKENS.map((token) => `--${token}: ${hslTriplet(colors.tokens[token])};`);
  for (const [key, value] of Object.entries(colors.nav)) lines.push(`--${key}: ${value};`);
  lines.push(`--sumuk-river: ${rgbChannels(colors.river)};`);
  lines.push(`--naru-session-current: ${rgbChannels(colors.deco.sessionCurrent)};`);
  lines.push(`--naru-river-glint: ${rgbChannels(colors.deco.riverGlint)};`);
  return lines;
}

const ANSI_NAMES = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
  'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite'] as const;

export type XtermColors = { minimumContrastRatio: number; theme: Record<string, string> };

const xterm = (side: SideColors, dark: boolean, background = side.terminal.background): XtermColors => {
  const t = side.terminal;
  const theme: Record<string, string> = {
    background, foreground: t.foreground, cursor: t.cursor, cursorAccent: background,
    selectionBackground: `hsl(${t.selection})`, selectionForeground: t.foreground,
  };
  t.ansi.forEach((hex, index) => { theme[ANSI_NAMES[index]] = hex; });
  // Day: darken a CLI's hard-coded bright colours (as the stock light palette does); night: leave them.
  return { minimumContrastRatio: dark ? 1 : 4.5, theme };
};

/** The Shell tab's three looks (auto follows day/night; black and paper are pinned), as xterm options. */
export const packTerminal = (colors: ThemeColors) => ({
  light: xterm(colors.light, false),
  dark: xterm(colors.dark, true),
  black: xterm(colors.dark, true, colors.palette.ink[10]),
});

/** The pack's CSS: two blocks keyed on `data-naru-ui`, nothing else. */
export function packCss(pack: ThemePack, colors: ThemeColors = computeThemeColors(pack.seed, pack.overrides), art: PackArtInfo = {}): string {
  const selector = `:root[data-naru-ui="${pack.id}"]`;
  const own = pack.colors !== 'base';
  // A pack on its base look's colours writes none of its own (index.css has them under data-naru-colors).
  const light = own ? sideBlock(colors.light) : [];
  if (own) for (const [key, value] of Object.entries(colors.shape)) light.push(`--${key === 'radius' ? 'radius' : `naru-${key}`}: ${value};`);
  const family = (id: string, table: Record<string, string>) => {
    if (table[id]) return table[id];
    const font = findFont(id);
    return font ? `"${fontFamilyName(font)}", ${font.fallback}` : null;
  };
  const heading = pack.fonts.heading ? family(pack.fonts.heading, HEADING_FONTS) : null;
  const brush = pack.fonts.brush ? family(pack.fonts.brush, BRUSH_FONTS) : null;
  const body = pack.fonts.body ? family(pack.fonts.body, { pretendard: '"Pretendard Variable"' }) : null;
  if (heading) light.push(`--naru-font-heading: ${heading};`);
  if (body) light.push(`--naru-font-body: ${body};`);
  if (brush) light.push(`--naru-font-brush: ${brush};`);
  if (art.landscape?.mode === 'photo') light.push(`--naru-art-veil: ${art.landscape.veil.light};`);
  if (own) {
    for (const family of PALETTE_FAMILIES) {
      colors.palette[family].forEach((hex, index) => light.push(`--sumuk-${family}-${PALETTE_STEPS[index]}: ${rgbChannels(hex)};`));
    }
    light.push(`--sumuk-white: ${rgbChannels(colors.white)};`);
  }
  const dark = own ? sideBlock(colors.dark) : [];
  if (art.landscape?.mode === 'photo') dark.push(`--naru-art-veil: ${art.landscape.veil.dark};`);
  const indent = (lines: string[]) => lines.map((line) => `  ${line}`).join('\n');
  return `/* naru theme pack "${pack.id}" — computed from its seed */\n${selector} {\n${indent(light)}\n}\n${selector}.dark {\n${indent(dark)}\n}\n`;
}
