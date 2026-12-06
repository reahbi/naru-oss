import defaultColors from 'tailwindcss/colors';

// naru: the raw palette (`bg-blue-500` …) goes through a variable that only the
// 수묵 look sets (index.css). Unset, it falls back to Tailwind's own colour, so the
// other looks are unchanged and no component has to know about the theme.
const SUMUK_GROUPS = {
  // Yellow is favourites and row tints: ink here. Status colour is amber.
  ink: ['gray', 'slate', 'zinc', 'neutral', 'stone', 'yellow'],
  blue: ['blue', 'sky', 'indigo', 'cyan'],
  green: ['green', 'emerald', 'teal', 'lime'],
  red: ['red', 'rose'],
  orange: ['orange'],
  amber: ['amber'],
  plum: ['purple', 'violet', 'fuchsia', 'pink'],
};

const toChannels = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(' ');

const sumukPalette = Object.fromEntries(
  Object.entries(SUMUK_GROUPS).flatMap(([group, families]) =>
    families.map((family) => [
      family,
      Object.fromEntries(
        Object.entries(defaultColors[family]).map(([shade, hex]) => [
          shade,
          `rgb(var(--sumuk-${group}-${shade}, ${toChannels(hex)}) / <alpha-value>)`,
        ]),
      ),
    ]),
  ),
);

/** @type {import('tailwindcss').Config} */
export default {
  darkMode: ["class"],
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    container: {
      center: true,
      padding: "2rem",
      screens: {
        "2xl": "1400px",
      },
    },
    extend: {
      fontFamily: {
        // One family for the whole app, Korean included (see the @font-face in
        // index.css). `serif` stays as a name because the chat transcript and a
        // few headings use it, but it now resolves to the same family so a
        // screen never mixes two typefaces.
        // naru (2026-12-01): a body font the user picked (Settings › 테마 › 글씨체) comes first.
        sans: ['var(--naru-font-body, "Pretendard Variable")', '-apple-system', 'BlinkMacSystemFont', '"Apple SD Gothic Neo"', '"Malgun Gothic"', '"Segoe UI"', 'Roboto', 'sans-serif'],
        serif: ['var(--naru-font-body, "Pretendard Variable")', '-apple-system', '"Apple SD Gothic Neo"', '"Malgun Gothic"', '"Segoe UI"', 'sans-serif'],
        // Only the 수묵 look sets this; everywhere else a heading keeps the body face.
        heading: ['var(--naru-font-heading, inherit)'],
        brush: ['var(--naru-font-brush, "Chosun Gungseo")', 'serif'],
        // naru (2026-12-02): the first screen's sentence — the brush lettering only with 조선궁서체 (fontChoice.ts applyFontPick).
        'brush-sentence': ['var(--naru-font-brush-sentence, var(--naru-font-brush, "Chosun Gungseo"))', 'serif'],
      },
      colors: {
        ...sumukPalette,
        white: "rgb(var(--sumuk-white, 255 255 255) / <alpha-value>)",
        border: "hsl(var(--border))",
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        primary: {
          DEFAULT: "hsl(var(--primary))",
          foreground: "hsl(var(--primary-foreground))",
        },
        secondary: {
          DEFAULT: "hsl(var(--secondary))",
          foreground: "hsl(var(--secondary-foreground))",
        },
        destructive: {
          DEFAULT: "hsl(var(--destructive))",
          foreground: "hsl(var(--destructive-foreground))",
        },
        muted: {
          DEFAULT: "hsl(var(--muted))",
          foreground: "hsl(var(--muted-foreground))",
        },
        accent: {
          DEFAULT: "hsl(var(--accent))",
          foreground: "hsl(var(--accent-foreground))",
        },
        popover: {
          DEFAULT: "hsl(var(--popover))",
          foreground: "hsl(var(--popover-foreground))",
        },
        card: {
          DEFAULT: "hsl(var(--card))",
          foreground: "hsl(var(--card-foreground))",
        },
      },
      borderRadius: {
        lg: "var(--radius)",
        md: "calc(var(--radius) - 2px)",
        sm: "calc(var(--radius) - 4px)",
        xl: "var(--naru-radius-xl, 0.75rem)",
        "2xl": "var(--naru-radius-2xl, 1rem)",
        "3xl": "var(--naru-radius-3xl, 1.5rem)",
      },
      spacing: {
        'safe-area-inset-bottom': 'env(safe-area-inset-bottom)',
        'mobile-nav': 'var(--mobile-nav-total)',
      },
      keyframes: {
        shimmer: {
          '0%': { backgroundPosition: '200% 0' },
          '100%': { backgroundPosition: '-200% 0' },
        },
        'dialog-overlay-show': {
          from: { opacity: '0' },
          to: { opacity: '1' },
        },
        'dialog-content-show': {
          from: { opacity: '0', transform: 'translate(-50%, -48%) scale(0.96)' },
          to: { opacity: '1', transform: 'translate(-50%, -50%) scale(1)' },
        },
        'bottom-sheet-content-show': {
          from: { opacity: '0', transform: 'translateY(100%)' },
          to: { opacity: '1', transform: 'translateY(0)' },
        },
      },
      animation: {
        shimmer: 'shimmer 2s linear infinite',
        'dialog-overlay-show': 'dialog-overlay-show 150ms ease-out',
        'dialog-content-show': 'dialog-content-show 150ms ease-out',
        'bottom-sheet-content-show': 'bottom-sheet-content-show 220ms cubic-bezier(0.22, 1, 0.36, 1)',
      },
    },
  },
  plugins: [require('@tailwindcss/typography')],
}
