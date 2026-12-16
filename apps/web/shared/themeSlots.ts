/**
 * naru (docs/specs/theming.md §2.3–§2.6, P0b): the theme slots both sides agree on —
 * the scenes a pack may pick, what each built-in look picks, the words a pack may
 * write, and the picture slots. The server checks packs against these; the screens
 * read the same table, so a built-in look and a pack go through one path.
 *
 * A scene picks one of the layout variants the code already has. A pack cannot make
 * a new layout (§2.6).
 */

export const BUILTIN_LOOKS = ['warm', 'classic', 'sumuk'] as const;
export type BuiltinLook = (typeof BUILTIN_LOOKS)[number];

export const SCENE_CHOICES = {
  /** landscape: text on the left, the picture bottom right, a verse in the sky · centered: one card in the middle. */
  firstScreen: ['landscape', 'centered'],
  /** brush: "나루" in brush lettering with the character · tile: the logo tile and the name. */
  wordmark: ['brush', 'tile'],
  /** river: the river, tributaries, boats and computer seals · list: plain lists. */
  flowMap: ['river', 'list'],
  /** stroke: a brush-stroke underline under the active tab · pill: a raised pill. */
  tabs: ['stroke', 'pill'],
  /** mono: provider logos in grey · colour: as their makers draw them. */
  providerLogo: ['mono', 'colour'],
} as const;

export type SceneName = keyof typeof SCENE_CHOICES;
export type Scenes = { [K in SceneName]: (typeof SCENE_CHOICES)[K][number] };
export const SCENE_NAMES = Object.keys(SCENE_CHOICES) as SceneName[];

const INK_SCENES: Scenes = { firstScreen: 'landscape', wordmark: 'brush', flowMap: 'river', tabs: 'stroke', providerLogo: 'mono' };
const PLAIN_SCENES: Scenes = { firstScreen: 'centered', wordmark: 'brush', flowMap: 'list', tabs: 'pill', providerLogo: 'colour' };
/** Scenes that no longer draw anything; a pack that still names one keeps working. `rail`: the desktop app's computer rail, gone 2026-12-06. */
export const RETIRED_SCENES: readonly string[] = ['rail'];

/** What each built-in look picks; a pack starts from its base's row. */
export const BUILTIN_SCENES: Record<BuiltinLook, Scenes> = { sumuk: INK_SCENES, warm: PLAIN_SCENES, classic: PLAIN_SCENES };

export const isSceneValue = <K extends SceneName>(name: K, value: unknown): value is Scenes[K] =>
  (SCENE_CHOICES[name] as readonly string[]).includes(value as string);

/** A pack's scenes over its base's. Unknown names and values are dropped. */
export function resolveScenes(base: BuiltinLook, partial?: Partial<Record<string, unknown>> | null): Scenes {
  const scenes = { ...BUILTIN_SCENES[base] };
  for (const name of SCENE_NAMES) {
    const value = partial?.[name];
    if (isSceneValue(name, value)) (scenes as Record<SceneName, string>)[name] = value;
  }
  return scenes;
}

/** `firstScreen` → `data-naru-scene-first-screen` on `<html>`. */
export const sceneAttribute = (name: SceneName) => `data-naru-scene-${name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;

/**
 * The words a pack may write (§2.4), per language. Menus, settings and errors are
 * not here: they never change. Without a pack's word, a screen uses its base's.
 */
export const WORD_KEYS = {
  /** First screen, under the heading. */
  emptyDescription: 60,
  /** First screen, over the recent list. */
  listLabel: 20,
  /** First screen, when nothing is under way. */
  quiet: 60,
  /** A new chat's heading. */
  chatEmptyTitle: 30,
  /** Flow panel: the running sessions' heading. */
  flowOnRiver: 16,
  /** Flow panel: after the day, "· <journal>". */
  flowJournal: 16,
  /** Flow header: nothing is moving. */
  flowQuiet: 12,
  /** Flow map: the folded quiet sessions, with {{count}}. */
  flowQuietCount: 24,
} as const;
export type WordKey = keyof typeof WORD_KEYS;
/** Each verse is two short lines, written top to bottom in the first screen's sky. */
export const VERSE_LIMITS = { count: 6, line: 16 } as const;
export const WORD_LANGUAGES = ['ko', 'en'] as const;
export type WordLanguage = (typeof WORD_LANGUAGES)[number];
export type PackWords = { verses?: [string, string][] } & Partial<Record<WordKey, string>>;

/** Picture slots a screen reads (§2.3). Poses come with the board (P3). */
export const ART_SLOTS = ['landscape', 'boat', 'character', 'characterSmall', 'chat'] as const;
export type ArtSlot = (typeof ART_SLOTS)[number];
/** A picture inside the pack folder: art/ or icon/, webp or png, no climbing out. */
export const ART_FILE = /^(art|icon)\/[a-z0-9][a-z0-9._-]{0,60}\.(webp|png)$/;
export const ART_MAX_BYTES = 3 * 1024 * 1024;
export const LANDSCAPE_ANCHORS = ['bottom-right', 'bottom', 'right', 'center', 'bottom-left'] as const;
export type LandscapeAnchor = (typeof LANDSCAPE_ANCHORS)[number];

/** What the style answer says about a pack's pictures (the files themselves come one by one). */
export type PackArtInfo = {
  landscape?: { mode: 'mask' | 'photo'; anchor: LandscapeAnchor; width: number; height: number; veil: { light: number; dark: number } };
  boat?: { width: number; height: number };
  character?: { mode: 'mask' | 'colour'; small: boolean };
  /** The chat's own backdrop (2026-12-01): a picture, or none at all. Missing = the first-screen picture. */
  chat?: { width: number; height: number } | { none: true };
};

/**
 * naru (token-runner): animated sprite-strip definition carried by a theme pack.
 * Each strip is a horizontal row of `frames` equally sized frames (`frameWidth` × `frameHeight`).
 */
export type RunnerStrip = {
  file: string;
  frames: number;
  frameWidth: number;
  frameHeight: number;
};

export type RunnerVariant = {
  id: string;
  label: { ko: string; en: string };
  /** Primary looping run strip (walk → trot). */
  run: RunnerStrip;
  /** Optional high-speed sprint strip (e.g. zoomies >= 66 tok/s). */
  turbo?: RunnerStrip;
  /** Optional static resting image (0 tok/s idle state). */
  idle?: { file: string; frameWidth: number; frameHeight: number };
  /** Crisp nearest-neighbor rendering for pixel-art runners. */
  pixelated?: boolean;
  /** Render monochrome ink-wash sprite via CSS mask + theme foreground ink (adapts to light & dark automatically). */
  inkMask?: boolean;
};

export type ThemeRunner = {
  defaultVariant?: string;
  variants: RunnerVariant[];
};

/** Brush and heading fonts a pack may pick: only the ones naru carries. */
export const FONT_CHOICES = ['gungseo', 'pretendard'] as const;
export type FontChoice = (typeof FONT_CHOICES)[number];
