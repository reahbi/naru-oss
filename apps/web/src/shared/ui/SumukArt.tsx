/**
 * Art for the 수묵 look (shared/uiStyle.ts): the small boat on the flow map, and the
 * ink landscape on the first screen (public/brand-landscape.webp, generated with
 * Gemini on 2026-11-09 and reduced to an ink mask).
 *
 * Theme packs (docs/specs/theming.md §2.3, P0b) bring their own: a landscape drawn
 * the same way (mask) or shown as a photo under a film of the ground colour, a boat
 * in the text colour, and their verses. Without one, a pack uses its base's.
 */
import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';

import { framePreviewId, readChatBackdropChoice } from '@/shared/uiStyle';
import type { ChatBackdrop } from '@/shared/uiStyle';
import { subscribeToUserPreferences } from '@/shared/userSettings';

import { useThemeArt, useThemeWords } from '@/shared/context/UiStyleContext';
import type { ThemeVerse } from '@/shared/context/UiStyleContext';
import { getLocaleMeta, pickLocale, type LocaleMap } from '@shared/locales';
import type { LandscapeAnchor } from '@shared/themeSlots';

/**
 * The first screen's inscriptions, each as a two-line couplet. The screen shows
 * one at a time and takes them in turn (the user, 2026-11-11: two sayings on one
 * screen were one too many). Stored per locale with English as the canonical base.
 */
export type SumukVerse = { readonly key: 'scholar' | 'water'; readonly lines: readonly [string, string] };

export const SUMUK_VERSES_BY_LOCALE: LocaleMap<readonly SumukVerse[]> = {
  en: [
    { key: 'scholar', lines: ['Still water', 'needs no oar'] },
    { key: 'water', lines: ['Flowing water', 'never races ahead'] },
  ],
  ko: [
    { key: 'scholar', lines: ['선비는', '노를 젓지 않는다'] },
    { key: 'water', lines: ['흐르는 물은', '앞을 다투지 않는다'] },
  ],
};

export const SUMUK_VERSES = SUMUK_VERSES_BY_LOCALE.en;

const VERSE_STORAGE_KEY = 'naru-sumuk-verse';
const toBuiltinVerses = (lang: string): ThemeVerse[] =>
  pickLocale(SUMUK_VERSES_BY_LOCALE, lang).map((verse) => ({ key: verse.key, lines: verse.lines, builtin: true }));
const HAS_VERTICAL_SCRIPT = /[\uAC00-\uD7A3\u4E00-\u9FFF\u3040-\u30FF]/;

/**
 * The inscription for this visit to the first screen: the next one after the last
 * visit's. Reading and writing are split so a doubled render (StrictMode) cannot
 * skip a turn.
 */
function useVerseTurn<T>(verses: readonly T[]): T {
  const [turn] = useState(() => {
    try {
      const stored = Number(window.localStorage.getItem(VERSE_STORAGE_KEY));
      return Number.isInteger(stored) && stored >= 0 ? stored : 0;
    } catch {
      return 0;
    }
  });
  const index = turn % verses.length;
  useEffect(() => {
    try {
      window.localStorage.setItem(VERSE_STORAGE_KEY, String((index + 1) % verses.length));
    } catch {
      // Private windows and blocked storage: the first inscription every time.
    }
  }, [index, verses.length]);
  return verses[index];
}

/** The 수묵 inscriptions in turn, in the active language. */
export function useSumukVerse(): SumukVerse {
  const { i18n } = useTranslation();
  return useVerseTurn(pickLocale(SUMUK_VERSES_BY_LOCALE, i18n.language));
}

/** The look's inscription for this visit: a pack's own verses, else the 수묵 ones in the 수묵 voice, else none. */
export function useThemeVerse(): ThemeVerse | null {
  const { i18n } = useTranslation();
  const words = useThemeWords();
  const builtin = toBuiltinVerses(i18n.language);
  const verses = words.verses ?? (words.voice === 'sumuk' ? builtin : null);
  const verse = useVerseTurn(verses ?? builtin);
  return verses ? verse : null;
}

/** The boat as bare shapes centred on 0,0 and about 72 wide, in the current colour. */
export const SumukBoatShapes = () => (
  <g fill="currentColor" stroke="currentColor" strokeLinejoin="round" strokeLinecap="round">
    <path d="M-34 -3 Q0 6 37 -9 Q19 14 -15 13 Q-30 9 -34 -3 Z" strokeWidth={1} />
    <path d="M7 -3 L21 -44" strokeWidth={2.4} fill="none" />
    <path d="M-17 -18 Q-5 -26 8 -18 Q-5 -15 -17 -18 Z" strokeWidth={1} />
    <path d="M-9 -16 Q-3 -13 3 -16 L6 -2 L-11 -2 Z" strokeWidth={1} />
  </g>
);

/** The boat on two strokes of water, for the wordmark; a pack's boat picture, in the text colour, when it has one. */
export const SumukBoat = ({ className = 'h-7 w-10' }: { className?: string }) => {
  const art = useThemeArt();
  if (art.boat) return <span aria-hidden className={`naru-art-boat inline-block bg-current ${className}`} data-naru="theme-boat" />;
  return (
    <svg viewBox="-42 -48 88 76" aria-hidden className={className} xmlns="http://www.w3.org/2000/svg">
      <SumukBoatShapes />
      <path d="M-40 22 C-20 18 4 25 42 19" fill="none" stroke="currentColor" strokeOpacity={0.5} strokeWidth={2.4} strokeLinecap="round" />
    </svg>
  );
};

const ANCHOR_POSITION: Record<LandscapeAnchor, string> = {
  'bottom-right': 'right bottom',
  bottom: 'center bottom',
  right: 'right center',
  center: 'center center',
  'bottom-left': 'left bottom',
};

/**
 * The first screen's ink painting, with its inscription in the empty sky (windows
 * 1300px and wider; narrower ones have no sky to spare, and the first screen writes
 * the same words as its heading instead). The file is
 * ink on transparent, painted through a CSS mask in the text colour, so one image
 * serves day and night. Decoration only: it takes no clicks.
 */
export const SumukLandscape = ({ verse, showVerse = true }: { verse?: ThemeVerse | SumukVerse | null; showVerse?: boolean }) => {
  const { i18n } = useTranslation();
  const { landscape } = useThemeArt();
  const resolvedVerse = verse === undefined ? toBuiltinVerses(i18n.language)[0] : verse;
  const vertical = Boolean(
    resolvedVerse
    && (getLocaleMeta(i18n.language).verticalVerse || HAS_VERTICAL_SCRIPT.test(resolvedVerse.lines.join(''))),
  );
  return (
  <div aria-hidden className="pointer-events-none absolute inset-0 select-none overflow-hidden" data-naru="sumuk-landscape">
    {landscape?.mode === 'photo' ? (
      <>
        {/* A photo fills the screen from its anchor; a film of the ground keeps the text readable (the server sets how thick). */}
        <div className="naru-landscape-photo absolute inset-0" style={{ backgroundPosition: ANCHOR_POSITION[landscape.anchor] } as CSSProperties} data-naru="theme-landscape-photo" />
        <div className="naru-landscape-veil absolute inset-0 bg-background" />
      </>
    ) : landscape ? (
      <div className="naru-landscape absolute bottom-0 right-0 w-full" style={{ aspectRatio: `${landscape.width}/${landscape.height}` }}>
        <div className="naru-landscape-ink absolute inset-0 bg-foreground" />
      </div>
    ) : null}
    {showVerse && resolvedVerse && <div className="absolute left-[max(520px,47%)] top-[clamp(64px,13vh,150px)] hidden flex-col items-center gap-2.5 min-[1300px]:flex">
      <div
        className={vertical
          ? 'font-brush text-[21px] leading-[34px] tracking-[3px] text-foreground/75'
          : 'font-serif text-[20px] italic leading-[30px] tracking-[0.04em] text-foreground/70'}
        style={vertical ? { writingMode: 'vertical-rl' } : undefined}
        data-naru="sumuk-verse"
        data-verse={resolvedVerse.key}
      >
        {resolvedVerse.lines[0]}<br />{resolvedVerse.lines[1]}
      </div>
    </div>}
  </div>
  );
};

/**
 * The chat backdrop setting, kept in step with other screens and computers. Never chosen:
 * a theme with its own chat picture shows it very faintly; otherwise off (2026-12-01).
 */
export function useChatBackdrop(): ChatBackdrop {
  const [choice, setChoice] = useState<ChatBackdrop | null>(readChatBackdropChoice);
  useEffect(() => subscribeToUserPreferences(() => setChoice(readChatBackdropChoice())), []);
  const { chat } = useThemeArt();
  return choice ?? (chat === 'own' ? 'faint' : 'off');
}

/** How strong the picture is behind the chat (opacity), per setting and kind of picture. */
const BACKDROP_OPACITY: Record<Exclude<ChatBackdrop, 'off'>, { own: number; photo: number; mask: number }> = {
  faint: { own: 0.12, photo: 0.07, mask: 0.05 },
  soft: { own: 0.22, photo: 0.14, mask: 0.1 },
};
/** Blurred, so it reads as a tint and never as a second thing to look at. */
const BACKDROP_BLUR: Record<'own' | 'photo' | 'mask', string> = { own: 'blur(10px)', photo: 'blur(6px)', mask: 'blur(1.5px)' };

/**
 * The theme's first-screen picture behind the chat column, when the user turned it on
 * (Settings › 테마 › 대화 화면 배경). A photo fills the column from its anchor; an ink
 * picture sits along the bottom in the text colour, as on the first screen. Takes no
 * clicks and stays behind everything in the column.
 */
export const ChatBackdropLayer = () => {
  const chosen = useChatBackdrop();
  const { landscape, chat } = useThemeArt();
  // The board's own preview shows the slot being chosen, even with the setting off.
  const setting = chosen === 'off' && framePreviewId() ? 'faint' : chosen;
  if (setting === 'off' || chat === 'none') return null;
  if (chat === 'own') {
    return (
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 select-none overflow-hidden" data-naru="chat-backdrop" data-strength={setting} data-picture="own">
        <div className="naru-chat-photo absolute -inset-8" style={{ opacity: BACKDROP_OPACITY[setting].own, filter: BACKDROP_BLUR.own }} />
      </div>
    );
  }
  if (!landscape) return null;
  const opacity = BACKDROP_OPACITY[setting][landscape.mode === 'photo' ? 'photo' : 'mask'];
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 select-none overflow-hidden" data-naru="chat-backdrop" data-strength={setting} data-picture="landscape">
      {landscape.mode === 'photo' ? (
        <div className="naru-landscape-photo absolute -inset-6" style={{ backgroundPosition: ANCHOR_POSITION[landscape.anchor], opacity, filter: BACKDROP_BLUR.photo }} />
      ) : (
        <div className="absolute bottom-0 right-0 w-full" style={{ aspectRatio: `${landscape.width}/${landscape.height}`, opacity: opacity / 0.94 }}>
          <div className="naru-landscape-ink absolute inset-0 bg-foreground" style={{ filter: BACKDROP_BLUR.mask }} />
        </div>
      )}
    </div>
  );
};
