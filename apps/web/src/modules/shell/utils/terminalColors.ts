import type { ITerminalOptions } from '@xterm/xterm';

import { readUserPreference, writeUserPreference } from '@/shared/userSettings';

// The options that follow the app's look. They are applied when the terminal is
// created and re-applied to the open terminal on every change, so the pty behind
// it keeps running. xterm answers OSC 10/11 colour queries from `theme`, which
// is what TUIs that probe the terminal at startup (Codex, Claude Code's "auto"
// theme) read to choose a light or dark look.
export type TerminalColorOptions = Pick<ITerminalOptions, 'theme' | 'minimumContrastRatio'>;

/**
 * naru: which colours the Shell tab's terminal wears — the header's colour
 * button. `auto` follows the app (day → light, night → dark); `black` and
 * `paper` pin the terminal dark or light whatever the app is in.
 */
export type ShellTerminalLook = 'auto' | 'black' | 'paper';

export const SHELL_TERMINAL_LOOKS: readonly ShellTerminalLook[] = ['auto', 'black', 'paper'];

export const DEFAULT_SHELL_TERMINAL_LOOK: ShellTerminalLook = 'auto';

/** Reads the stored look; anything unknown or missing is the default. Never writes. */
export const readShellTerminalLook = (): ShellTerminalLook => {
  const stored = readUserPreference<unknown>('shellTerminalLook', DEFAULT_SHELL_TERMINAL_LOOK);
  return SHELL_TERMINAL_LOOKS.includes(stored as ShellTerminalLook)
    ? (stored as ShellTerminalLook)
    : DEFAULT_SHELL_TERMINAL_LOOK;
};

/** Called only from a user edit. Stored in `auth.db`, so every computer agrees. */
export const writeShellTerminalLook = (look: ShellTerminalLook): void => {
  writeUserPreference('shellTerminalLook', look);
};

/** The look the colour button moves to next. */
export const nextShellTerminalLook = (look: ShellTerminalLook): ShellTerminalLook =>
  SHELL_TERMINAL_LOOKS[(SHELL_TERMINAL_LOOKS.indexOf(look) + 1) % SHELL_TERMINAL_LOOKS.length];

/** Whether the terminal is drawn dark: the scheme a CLI started in it is told. */
export const isShellTerminalDark = (look: ShellTerminalLook, isDarkMode: boolean): boolean =>
  look === 'auto' ? isDarkMode : look === 'black';

const DARK_TERMINAL_COLORS: TerminalColorOptions = {
  // xterm's default: leave the colours programs ask for untouched.
  minimumContrastRatio: 1,
  // Keep the runtime theme keys used by the previous JSX implementation.
  theme: {
    background: '#1e1e1e',
    foreground: '#d4d4d4',
    cursor: '#ffffff',
    cursorAccent: '#1e1e1e',
    selectionBackground: '#264f78',
    selectionForeground: '#ffffff',
    black: '#000000',
    red: '#cd3131',
    green: '#0dbc79',
    yellow: '#e5e510',
    blue: '#2472c8',
    magenta: '#bc3fbc',
    cyan: '#11a8cd',
    white: '#e5e5e5',
    brightBlack: '#666666',
    brightRed: '#f14c4c',
    brightGreen: '#23d18b',
    brightYellow: '#f5f543',
    brightBlue: '#3b8eea',
    brightMagenta: '#d670d6',
    brightCyan: '#29b8db',
    brightWhite: '#ffffff',
    extendedAnsi: [
      '#000000',
      '#800000',
      '#008000',
      '#808000',
      '#000080',
      '#800080',
      '#008080',
      '#c0c0c0',
      '#808080',
      '#ff0000',
      '#00ff00',
      '#ffff00',
      '#0000ff',
      '#ff00ff',
      '#00ffff',
      '#ffffff',
    ],
  },
};

const LIGHT_TERMINAL_COLORS: TerminalColorOptions = {
  // Many CLIs hard-code truecolor accents picked for a dark background (bright
  // yellow, white, cyan). WCAG AA contrast (VS Code's terminal default) makes
  // xterm darken just those cells on white instead of leaving them unreadable.
  minimumContrastRatio: 4.5,
  // Based on GitHub's Primer light palette. The bright variants are darker than
  // Primer's, because xterm draws bold text in them: every colour except the two
  // whites keeps at least 4.5:1 against the white background.
  theme: {
    background: '#ffffff',
    foreground: '#1f2328',
    cursor: '#1f2328',
    cursorAccent: '#ffffff',
    selectionBackground: '#add6ff',
    selectionForeground: '#1f2328',
    black: '#24292f',
    red: '#cf222e',
    green: '#116329',
    yellow: '#9a6700',
    blue: '#0969da',
    magenta: '#8250df',
    cyan: '#1b7c83',
    white: '#6e7781',
    brightBlack: '#57606a',
    brightRed: '#a40e26',
    brightGreen: '#1a7f37',
    brightYellow: '#7d4e00',
    brightBlue: '#0550ae',
    brightMagenta: '#6639ba',
    brightCyan: '#0e6d73',
    brightWhite: '#8c959f',
  },
};

/*
 * 수묵 (shared/uiStyle.ts): the terminal is the same sheet as the tab around it.
 * The backgrounds are the look's `--card` token (index.css), so no box shows
 * where the terminal starts; the sixteen colours are the look's ink, 쪽빛,
 * 팥색, 치자 and 청록 at a strength that still reads as text.
 */

/** `--card` of the 수묵 day theme, hsl(42 50% 96%). */
const SUMUK_PAPER_BACKGROUND = '#faf7f0';
/** `--card` of the 수묵 night theme, hsl(40 10% 12%). */
const SUMUK_INK_BACKGROUND = '#22201c';
/** The darkest ink of the look (`--sumuk-ink-950`): the pinned black terminal. */
const SUMUK_BLACK_BACKGROUND = '#11100e';

const SUMUK_PAPER_TERMINAL_COLORS: TerminalColorOptions = {
  // As in the stock light palette: darken a CLI's hard-coded bright accents.
  minimumContrastRatio: 4.5,
  // Every colour except the two whites keeps at least 4.5:1 against the paper.
  theme: {
    background: SUMUK_PAPER_BACKGROUND,
    foreground: '#1c1a17',
    cursor: '#26231f',
    cursorAccent: SUMUK_PAPER_BACKGROUND,
    selectionBackground: '#dcd3bd',
    selectionForeground: '#1c1a17',
    black: '#26231f',
    red: '#a2392b',
    green: '#225f48',
    yellow: '#80590c',
    blue: '#2b5877',
    magenta: '#6d4a78',
    cyan: '#1f6b6b',
    white: '#7c7468',
    brightBlack: '#665f55',
    brightRed: '#8a2a1e',
    brightGreen: '#1c4c3a',
    brightYellow: '#6b4a0b',
    brightBlue: '#234a64',
    brightMagenta: '#573a61',
    brightCyan: '#185656',
    brightWhite: '#a79f90',
  },
};

const sumukDarkTerminalColors = (background: string): TerminalColorOptions => ({
  minimumContrastRatio: 1,
  theme: {
    background,
    foreground: '#ece5d4',
    cursor: '#ece5d4',
    cursorAccent: background,
    selectionBackground: '#4a443a',
    selectionForeground: '#faf7f0',
    black: '#1c1a17',
    red: '#d9806e',
    green: '#6dbe9a',
    yellow: '#d6a94a',
    blue: '#7fafd0',
    magenta: '#b59ac0',
    cyan: '#7cc0bb',
    white: '#d8d0bf',
    brightBlack: '#8f8677',
    brightRed: '#eba08f',
    brightGreen: '#93d6b6',
    brightYellow: '#e8c878',
    brightBlue: '#a3c8e2',
    brightMagenta: '#cdb6d6',
    brightCyan: '#a2d8d3',
    brightWhite: '#faf7f0',
  },
});

const SUMUK_INK_TERMINAL_COLORS = sumukDarkTerminalColors(SUMUK_INK_BACKGROUND);
const SUMUK_BLACK_TERMINAL_COLORS = sumukDarkTerminalColors(SUMUK_BLACK_BACKGROUND);

type TerminalColorInput = {
  /** The app wears the 수묵 look (shared/uiStyle.ts). */
  isSumuk: boolean;
  /** A theme pack's own terminal colours (server-computed), which win over the built-in palettes. */
  pack?: { light: TerminalColorOptions; dark: TerminalColorOptions; black: TerminalColorOptions } | null;
  look: ShellTerminalLook;
  isDarkMode: boolean;
};

/**
 * The colours of the Shell tab's terminal. The stock palettes are kept for the
 * other looks; only 수묵 has its own.
 */
export const getTerminalColors = ({ isSumuk, pack, look, isDarkMode }: TerminalColorInput): TerminalColorOptions => {
  const isDark = isShellTerminalDark(look, isDarkMode);
  if (pack) {
    if (!isDark) return pack.light;
    return look === 'black' ? pack.black : pack.dark;
  }
  if (!isSumuk) {
    return isDark ? DARK_TERMINAL_COLORS : LIGHT_TERMINAL_COLORS;
  }
  if (!isDark) {
    return SUMUK_PAPER_TERMINAL_COLORS;
  }
  return look === 'black' ? SUMUK_BLACK_TERMINAL_COLORS : SUMUK_INK_TERMINAL_COLORS;
};
