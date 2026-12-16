/**
 * naru (docs/specs/theming.md §1, P0b): the three built-in looks written as theme packs.
 *
 * Everything a pack can say about a look is here — seed, scenes, fonts, pictures,
 * character, words — so the screens read a built-in look and a pack the same way,
 * and the board (P3) can start a new theme from any of them. Two exceptions, both
 * so the built-in looks stay exactly as they were:
 *  - colours: the hand-tuned tokens in index.css are used, not the seed. The seed
 *    is what a new theme copied from this look starts from.
 *  - words: the 수묵 words are translated into every language naru has, so they stay
 *    in i18n (`words: 'sumuk'`); a pack writes its own in ko and en.
 * The pictures are files the app ships in public/, not pack folders.
 */
import type { BuiltinLook, LandscapeAnchor, Scenes, ThemeRunner } from './themeSlots.js';
import { BUILTIN_SCENES } from './themeSlots.js';

export type BuiltinTheme = {
  id: BuiltinLook;
  name: { ko: string; en: string };
  seed: { ground: string; ink: string; primary: string; accent: string; first: 'light' | 'dark'; corners: 'square' | 'soft' | 'round'; surface: 'paper' | 'glass' };
  scenes: Scenes;
  fonts: { heading: 'gungseo' | 'pretendard'; brush: 'gungseo' | 'pretendard' };
  /** App files (public/). The boat with no file is the drawn one (SumukBoat). */
  art: { landscape: { url: string; mode: 'mask'; anchor: LandscapeAnchor; width: number; height: number } | null };
  character: { url: string; mode: 'mask' } | null;
  /** Which built-in set of words the screens use. */
  words: 'sumuk' | 'plain';
  /** Day tokens from index.css, for the theme tab's small picture of the look. */
  preview: { background: string; foreground: string; muted: string; primary: string; onPrimary: string; card: string; border: string; river: string };
  /** Built-in animated token-speed runner sprites served from public/. */
  runner?: ThemeRunner;
};

export const BUILTIN_THEMES: Record<BuiltinLook, BuiltinTheme> = {
  sumuk: {
    id: 'sumuk',
    name: { ko: '수묵', en: 'Ink wash' },
    seed: { ground: '#f4f0e7', ink: '#1f1d1a', primary: '#292724', accent: '#7ca8ba', first: 'light', corners: 'soft', surface: 'paper' },
    scenes: BUILTIN_SCENES.sumuk,
    fonts: { heading: 'gungseo', brush: 'gungseo' },
    art: { landscape: { url: '/brand-landscape.webp', mode: 'mask', anchor: 'bottom-right', width: 1024, height: 572 } },
    character: { url: '/brand-mark.png', mode: 'mask' },
    words: 'sumuk',
    preview: { background: '#f4f0e7', foreground: '#1f1d1a', muted: '#676056', primary: '#292724', onPrimary: '#f4f0e7', card: '#faf7f0', border: '#d8d0c0', river: '#7ca8ba' },
    runner: {
      defaultVariant: 'scholar-boat',
      variants: [
        {
          id: 'scholar-boat',
          label: { ko: '선비 나룻배', en: 'Scholar Boat' },
          inkMask: true,
          idle: { file: '/runners/sumuk/scholar-idle.webp', frameWidth: 180, frameHeight: 132 },
          run: { file: '/runners/sumuk/scholar-glide.webp', frames: 6, frameWidth: 180, frameHeight: 132 },
          turbo: { file: '/runners/sumuk/scholar-turbo.webp', frames: 6, frameWidth: 180, frameHeight: 132 },
        },
        {
          id: 'ink-horse',
          label: { ko: '먹물 천리마', en: 'Ink-Wash Horse' },
          inkMask: true,
          run: { file: '/runners/sumuk/horse-gallop.webp', frames: 6, frameWidth: 180, frameHeight: 132 },
        },
        {
          id: 'ink-crane',
          label: { ko: '단정학', en: 'Red-Crowned Crane' },
          run: { file: '/runners/sumuk/crane-flight.webp', frames: 6, frameWidth: 180, frameHeight: 132 },
        },
      ],
    },
  },
  warm: {
    id: 'warm',
    name: { ko: '따뜻한 화면', en: 'Warm' },
    seed: { ground: '#f6f3ef', ink: '#231f1a', primary: '#b6542b', accent: '#4f7f86', first: 'light', corners: 'round', surface: 'glass' },
    scenes: BUILTIN_SCENES.warm,
    fonts: { heading: 'pretendard', brush: 'gungseo' },
    art: { landscape: null },
    character: null,
    words: 'plain',
    preview: { background: '#f6f3ef', foreground: '#231f1a', muted: '#746d63', primary: '#b6542b', onPrimary: '#fdfdfc', card: '#fdfdfc', border: '#e1ddd6', river: '#b6542b' },
  },
  classic: {
    id: 'classic',
    name: { ko: '단순한 화면', en: 'Classic' },
    seed: { ground: '#f7f6f3', ink: '#0d0b08', primary: '#2563eb', accent: '#7c8aa5', first: 'light', corners: 'soft', surface: 'glass' },
    scenes: BUILTIN_SCENES.classic,
    fonts: { heading: 'pretendard', brush: 'gungseo' },
    art: { landscape: null },
    character: null,
    words: 'plain',
    preview: { background: '#f7f6f3', foreground: '#0d0b08', muted: '#76726b', primary: '#2563eb', onPrimary: '#f8fafc', card: '#ffffff', border: '#e2e0d9', river: '#2563eb' },
  },
};

/**
 * The built-in look as theme.json, for a copy to start from (P3) and for the test
 * that holds the format to it. Pictures become the pack's own files.
 */
export function builtinAsPack(look: BuiltinLook) {
  const theme = BUILTIN_THEMES[look];
  return {
    id: theme.id,
    name: theme.name,
    base: theme.id,
    seed: theme.seed,
    scenes: theme.scenes,
    fonts: theme.fonts,
    ...(theme.art.landscape ? { art: { landscape: { file: 'art/landscape.webp', mode: theme.art.landscape.mode, anchor: theme.art.landscape.anchor } } } : {}),
    ...(theme.character ? { character: { file: 'art/character.png', mode: theme.character.mode } } : {}),
  };
}
