/**
 * naru (docs/specs/theming.md §1.1): a theme's colours from four seeds.
 *
 * The AI (or a person) picks ground, ink, primary and accent plus three choices;
 * this file computes every colour the app reads — the 19 meaning tokens for day
 * and night, the nav-bar glass, the raw palette behind `bg-blue-500`-style
 * classes (7 families × 11 steps + white + river), the terminal's 16 colours —
 * and pulls text colours until each pair reaches WCAG AA. Nothing here trusts
 * the seeds to be readable.
 */

export type Hex = `#${string}`;
export type Side = 'light' | 'dark';

export type ThemeSeed = {
  ground: string;
  ink: string;
  primary: string;
  accent: string;
  /** The side the seeds describe; the other side is derived. */
  first: Side;
  corners: 'square' | 'soft' | 'round';
  surface: 'paper' | 'glass';
};

export type ThemeOverrides = Partial<Record<Side, Partial<Record<ColorToken, string>>>>;

export const COLOR_TOKENS = [
  'background', 'foreground', 'card', 'card-foreground', 'popover', 'popover-foreground',
  'primary', 'primary-foreground', 'secondary', 'secondary-foreground', 'muted', 'muted-foreground',
  'accent', 'accent-foreground', 'destructive', 'destructive-foreground', 'border', 'input', 'ring',
] as const;
export type ColorToken = (typeof COLOR_TOKENS)[number];

export const PALETTE_FAMILIES = ['ink', 'blue', 'green', 'red', 'orange', 'amber', 'plum'] as const;
export type PaletteFamily = (typeof PALETTE_FAMILIES)[number];
export const PALETTE_STEPS = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950] as const;

export type SideColors = {
  tokens: Record<ColorToken, Hex>;
  /** HSL triplets with alpha, as index.css writes them (`40 26% 95% / 0.7`). */
  nav: Record<string, string>;
  river: Hex;
  /** Colour decorations (§1.1): the open session's row, and the light on the night river. */
  deco: { sessionCurrent: Hex; riverGlint: Hex };
  terminal: { background: Hex; foreground: Hex; cursor: Hex; selection: string; ansi: Hex[] };
};

export type ThemeColors = {
  light: SideColors;
  dark: SideColors;
  palette: Record<PaletteFamily, Hex[]>;
  white: Hex;
  shape: Record<'radius' | 'radius-xl' | 'radius-2xl' | 'radius-3xl', string>;
  /** Contrast ratios after correction, for the board and tests. */
  checks: Record<Side, Record<string, number>>;
};

// ── colour maths ────────────────────────────────────────────────────────────
type Rgb = [number, number, number];
type Hsl = [number, number, number];

const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));

export const isHex = (value: unknown): value is Hex => typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value);

const hexToRgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as Rgb;
const rgbToHex = ([r, g, b]: Rgb): Hex => `#${[r, g, b].map((v) => Math.round(clamp(v) * 255).toString(16).padStart(2, '0')).join('')}` as Hex;

const rgbToHsl = ([r, g, b]: Rgb): Hsl => {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
};

const hslToRgb = ([h, s, l]: Hsl): Rgb => {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0), f(8), f(4)];
};

export const toHsl = (hex: string): Hsl => rgbToHsl(hexToRgb(hex));
export const fromHsl = (h: number, s: number, l: number): Hex => rgbToHex(hslToRgb([((h % 360) + 360) % 360, clamp(s), clamp(l)]));

const luminance = (hex: string) => {
  const lin = (v: number) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = hexToRgb(hex).map(lin);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

export const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

export const mix = (a: string, b: string, t: number): Hex => {
  const [ra, ga, ba] = hexToRgb(a);
  const [rb, gb, bb] = hexToRgb(b);
  return rgbToHex([ra + (rb - ra) * t, ga + (gb - ga) * t, ba + (bb - ba) * t]);
};

/** Moves `color`'s lightness away from `against` until the pair reaches `ratio`. */
export function readableOn(color: string, against: string, ratio: number): Hex {
  if (contrast(color, against) >= ratio) return color as Hex;
  const [h, s, l] = toHsl(color);
  const up = luminance(against) < 0.18;
  for (let step = 1; step <= 100; step++) {
    const next = fromHsl(h, s, clamp(l + (up ? step : -step) / 100));
    if (contrast(next, against) >= ratio) return next;
  }
  return up ? '#ffffff' : '#000000';
}

/** The better of two candidates on `ground`, pulled to `ratio` if neither reaches it. */
const bestOn = (ground: string, ratio: number, ...candidates: string[]): Hex => {
  const best = candidates.reduce((a, b) => (contrast(a, ground) >= contrast(b, ground) ? a : b));
  return readableOn(best, ground, ratio);
};

/** HSL triplet the way index.css writes tokens (`43 37% 93%`), so `hsl(var(--x))` and `hsl(var(--x) / 0.5)` both work. */
export const hslTriplet = (hex: string) => {
  const [h, s, l] = toHsl(hex);
  return `${Math.round(h)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%`;
};

export const rgbChannels = (hex: string) => hexToRgb(hex).map((v) => Math.round(v * 255)).join(' ');

// ── the other side ──────────────────────────────────────────────────────────
/** Seeds for the side the user did not describe: same hues, lightness flipped. */
function flipSeeds(seed: ThemeSeed): Pick<ThemeSeed, 'ground' | 'ink' | 'primary' | 'accent'> {
  const toLight = seed.first === 'dark';
  const [gh, gs] = toHsl(seed.ground);
  const [ih, is] = toHsl(seed.ink);
  const ground = fromHsl(gh, Math.min(gs, 0.35), toLight ? 0.955 : 0.085);
  const ink = fromHsl(ih, Math.min(is, 0.3), toLight ? 0.12 : 0.9);
  const shift = (hex: string) => {
    const [h, s, l] = toHsl(hex);
    // A bright neon on night ground turns into a deeper version of itself on paper, and back.
    return fromHsl(h, s, toLight ? Math.min(l, 0.45) : Math.max(l, 0.62));
  };
  return { ground, ink, primary: shift(seed.primary), accent: shift(seed.accent) };
}

// ── one side ────────────────────────────────────────────────────────────────
function buildSide(side: Side, s: Pick<ThemeSeed, 'ground' | 'ink' | 'primary' | 'accent'>, surface: ThemeSeed['surface']): { colors: SideColors; checks: Record<string, number> } {
  const dark = side === 'dark';
  // A night ground must be dark enough (and a day ground light enough) for body text to reach 7:1.
  const [gh, gs, gl] = toHsl(s.ground);
  const background = (dark ? (gl > 0.2 ? fromHsl(gh, gs, 0.2) : s.ground) : (gl < 0.86 ? fromHsl(gh, gs, 0.86) : s.ground)) as Hex;
  const lift = dark ? 0.05 : 0;
  const card = dark ? mix(background, s.ink, 0.045) : mix(background, '#ffffff', 0.55);
  const secondary = mix(background, s.ink, dark ? 0.08 : 0.07);
  const accentBg = mix(background, s.ink, dark ? 0.12 : 0.1);
  const border = mix(background, s.ink, dark ? 0.13 + lift / 5 : 0.13);
  const input = mix(background, s.ink, dark ? 0.18 : 0.17);

  // Text: the darkest of the grounds it sits on decides.
  const grounds = [background, card, secondary, accentBg];
  const pull = (color: string, ratio: number) => grounds.reduce<Hex>((c, g) => readableOn(c, g, ratio), color as Hex);
  const foreground = pull(s.ink, 7);
  const muted = pull(mix(s.ink, background, 0.38), 4.5);

  // Buttons keep their hue; the label is whichever of ground / ink / white / black reads best.
  const primary = readableOn(s.primary, background, 1.4) as Hex;
  const primaryFg = bestOn(primary, 4.5, background, foreground, '#ffffff', '#111111');
  const destructiveBase = dark ? fromHsl(4, 0.62, 0.5) : fromHsl(4, 0.66, 0.46);
  const destructiveFg = bestOn(destructiveBase, 4.5, '#ffffff', background, '#111111');
  const destructive = contrast(destructiveFg, destructiveBase) >= 4.5 ? destructiveBase : readableOn(destructiveBase, destructiveFg, 4.5);

  const tokens: Record<ColorToken, Hex> = {
    background, foreground, card, 'card-foreground': foreground, popover: card, 'popover-foreground': foreground,
    primary, 'primary-foreground': primaryFg, secondary, 'secondary-foreground': foreground,
    muted: secondary, 'muted-foreground': muted, accent: accentBg, 'accent-foreground': foreground,
    destructive, 'destructive-foreground': destructiveFg, border, input, ring: primary,
  };

  const glass = surface === 'glass';
  const nav: Record<string, string> = {
    'nav-glass-bg': `${hslTriplet(background)} / ${glass ? 0.72 : 1}`,
    'nav-glass-blur': glass ? '20px' : '0px',
    'nav-glass-saturate': glass ? '1.6' : '1',
    'nav-tab-glow': `${hslTriplet(primary)} / ${glass ? 0.16 : 0}`,
    'nav-tab-ring': `${hslTriplet(primary)} / ${glass ? 0.1 : 0}`,
    'nav-float-shadow': `0 0% 0% / ${dark ? 0.35 : 0.06}`,
    'nav-float-ring': `${hslTriplet(border)} / ${glass ? 0.5 : 0.8}`,
    'nav-divider-color': `${hslTriplet(border)} / ${glass ? 0.45 : 0.8}`,
    'nav-input-bg': `${hslTriplet(secondary)} / ${glass ? 0.5 : 0.6}`,
    'nav-input-focus-ring': `${hslTriplet(primary)} / ${glass ? 0.2 : 0.25}`,
  };

  const river = readableOn(mix(s.accent, background, 0.25), background, 2.2);
  // The open session stands out from the list; its text (foreground) still reads on it.
  const sessionCurrent = readableOn(mix(background, foreground, dark ? 0.16 : 0.2), foreground, 5.5);
  const riverGlint = mix(river, '#ffffff', dark ? 0.45 : 0.6);

  // Terminal: the panel is the card; each colour readable on it.
  const ansiHue = { red: 4, green: 145, yellow: 42, blue: 215, magenta: 320, cyan: 185 };
  const tone = (h: number, sat: number) => readableOn(fromHsl(h, sat, dark ? 0.62 : 0.4), card, 3);
  const bright = (h: number, sat: number) => readableOn(fromHsl(h, sat, dark ? 0.72 : 0.33), card, 3);
  const ansi: Hex[] = [
    dark ? mix(card, '#000000', 0.4) : mix(foreground, card, 0.1),
    tone(ansiHue.red, 0.6), tone(ansiHue.green, 0.45), tone(ansiHue.yellow, 0.7), tone(ansiHue.blue, 0.55),
    tone(ansiHue.magenta, 0.45), tone(ansiHue.cyan, 0.5), dark ? mix(foreground, card, 0.15) : mix(card, foreground, 0.35),
    readableOn(mix(card, foreground, 0.45), card, 3), bright(ansiHue.red, 0.7), bright(ansiHue.green, 0.5), bright(ansiHue.yellow, 0.8),
    bright(ansiHue.blue, 0.6), bright(ansiHue.magenta, 0.5), bright(ansiHue.cyan, 0.55), dark ? foreground : mix(foreground, card, 0.05),
  ];

  const checks = {
    'foreground/background': contrast(foreground, background),
    'foreground/card': contrast(foreground, card),
    'muted-foreground/background': contrast(muted, background),
    'muted-foreground/card': contrast(muted, card),
    'muted-foreground/secondary': contrast(muted, secondary),
    'primary-foreground/primary': contrast(primaryFg, primary),
    'destructive-foreground/destructive': contrast(destructiveFg, destructive),
    'accent-foreground/accent': contrast(foreground, accentBg),
  };

  return {
    colors: {
      tokens, nav, river, deco: { sessionCurrent, riverGlint },
      terminal: { background: card, foreground, cursor: primary, selection: `${hslTriplet(primary)} / 0.3`, ansi },
    },
    checks,
  };
}

// ── palette ─────────────────────────────────────────────────────────────────
const RAMP_L = [0.97, 0.94, 0.87, 0.78, 0.66, 0.55, 0.46, 0.38, 0.3, 0.22, 0.14];

const ramp = (h: number, s: number): Hex[] => RAMP_L.map((l, i) => fromHsl(h, s * (i === 0 || i === 10 ? 0.7 : 1), l));

/** Hue of `hex` if it falls in [from, to] degrees (wrapping), so the theme can lend its colour to a family. */
const hueIn = (hex: string, from: number, to: number, minSat = 0.25) => {
  const [h, s] = toHsl(hex);
  if (s < minSat) return null;
  return (from <= to ? h >= from && h <= to : h >= from || h <= to) ? h : null;
};

function buildPalette(seed: ThemeSeed): Record<PaletteFamily, Hex[]> {
  const [gh, gs] = toHsl(seed.ground);
  const lend = (from: number, to: number, fallback: number) =>
    hueIn(seed.accent, from, to) ?? hueIn(seed.primary, from, to) ?? fallback;
  return {
    // Ink: the ground's own hue, kept quiet so grey stays grey.
    ink: ramp(gh, Math.min(gs, 0.14)),
    // Status families keep their meaning; the theme may only nudge the hue within it.
    blue: ramp(lend(175, 250, 215), 0.55),
    green: ramp(lend(95, 170, 150), 0.42),
    red: ramp(lend(350, 15, 4), 0.62),
    orange: ramp(lend(16, 34, 24), 0.75),
    amber: ramp(lend(35, 55, 40), 0.8),
    plum: ramp(lend(260, 345, 290), 0.45),
  };
}

const SHAPES: Record<ThemeSeed['corners'], ThemeColors['shape']> = {
  square: { radius: '0.25rem', 'radius-xl': '0.25rem', 'radius-2xl': '0.3rem', 'radius-3xl': '0.375rem' },
  soft: { radius: '0.5rem', 'radius-xl': '0.5rem', 'radius-2xl': '0.75rem', 'radius-3xl': '1rem' },
  round: { radius: '0.75rem', 'radius-xl': '0.75rem', 'radius-2xl': '1rem', 'radius-3xl': '1.5rem' },
};

// ── whole theme ─────────────────────────────────────────────────────────────
export function computeThemeColors(seed: ThemeSeed, overrides: ThemeOverrides = {}): ThemeColors {
  const firstSeeds = { ground: seed.ground, ink: seed.ink, primary: seed.primary, accent: seed.accent };
  const other = flipSeeds(seed);
  const sides = {
    [seed.first]: buildSide(seed.first, firstSeeds, seed.surface),
    [seed.first === 'dark' ? 'light' : 'dark']: buildSide(seed.first === 'dark' ? 'light' : 'dark', other, seed.surface),
  } as Record<Side, ReturnType<typeof buildSide>>;

  // A colour the user asked for by name wins, but its text partner is pulled back to AA.
  for (const side of ['light', 'dark'] as Side[]) {
    const tokens = sides[side].colors.tokens;
    for (const [token, value] of Object.entries(overrides[side] ?? {})) {
      if (isHex(value) && (COLOR_TOKENS as readonly string[]).includes(token)) tokens[token as ColorToken] = value;
    }
    const pairs: [ColorToken, ColorToken, number][] = [
      ['foreground', 'background', 7], ['card-foreground', 'card', 4.5], ['popover-foreground', 'popover', 4.5],
      ['muted-foreground', 'background', 4.5], ['muted-foreground', 'card', 4.5], ['primary-foreground', 'primary', 4.5],
      ['secondary-foreground', 'secondary', 4.5], ['accent-foreground', 'accent', 4.5], ['destructive-foreground', 'destructive', 4.5],
    ];
    for (const [fg, bg, ratio] of pairs) tokens[fg] = readableOn(tokens[fg], tokens[bg], ratio);
    sides[side].checks = Object.fromEntries(pairs.map(([fg, bg]) => [`${fg}/${bg}`, contrast(tokens[fg], tokens[bg])]));
    // The open session's row, after any override: its text is the foreground.
    const deco = sides[side].colors.deco;
    deco.sessionCurrent = readableOn(deco.sessionCurrent, tokens.foreground, 5.5);
    sides[side].checks['foreground/session-current'] = contrast(tokens.foreground, deco.sessionCurrent);
  }

  const lightGround = sides.light.colors.tokens.background;
  return {
    light: sides.light.colors,
    dark: sides.dark.colors,
    palette: buildPalette(seed),
    white: mix(lightGround, '#ffffff', 0.6),
    shape: SHAPES[seed.corners],
    checks: { light: sides.light.checks, dark: sides.dark.checks },
  };
}
