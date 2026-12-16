import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import {
  DEFAULT_UI_STYLE,
  PREVIEW_STYLE,
  THEME_TRY_EVENT,
  applyUiStyle,
  fetchPackStyle,
  framePreviewId,
  installPackCss,
  isBuiltinUiStyle,
  syncThemeColor,
  syncThemeFavicon,
  loadPackArt,
  packScenes,
  readCachedPack,
  readUiStyle,
  writeCachedPack,
  writeUiStyle,
} from '@/shared/uiStyle';
import type { BuiltinUiStyle, PackStyle, UiStyle } from '@/shared/uiStyle';
import { subscribeToUserPreferences } from '@/shared/userSettings';
import { applyFontPick, readFontPick } from '@/shared/fontChoice';
import { BUILTIN_THEMES } from '@shared/builtinThemes';
import { BUILTIN_SCENES } from '@shared/themeSlots';
import type { LandscapeAnchor, PackWords, Scenes, ThemeRunner, WordKey } from '@shared/themeSlots';

type UiStyleContextValue = {
  uiStyle: UiStyle;
  setUiStyle: (style: UiStyle) => void;
  /** The built-in look whose screens are on (the look itself, or a pack's base). */
  base: BuiltinUiStyle;
  /** The theme pack in use, or null for a built-in look. */
  pack: PackStyle | null;
  /** The layout variants on (docs/specs/theming.md §2.6). */
  scenes: Scenes;
};

const UiStyleContext = createContext<UiStyleContextValue | null>(null);

/**
 * Mounted once by App; owns the app's look (naru's or stock CloudCLI's) and
 * keeps the matching attribute on `<html>`. Same shape as
 * ChatAppearanceProvider: one owner, applied before paint, and kept in step
 * with a change made in another tab or on another computer.
 *
 * A theme pack (docs/specs/theming.md) is fetched from the server; until it
 * arrives the last copy this browser saw is painted, so a reload does not flash
 * another look. A pack this computer does not have falls back to the default
 * look without touching the stored choice.
 */
export const UiStyleProvider = ({ children }: { children: ReactNode }) => {
  const [uiStyle, setUiStyleState] = useState<UiStyle>(readUiStyle);
  const [pack, setPack] = useState<PackStyle | null>(() => (isBuiltinUiStyle(uiStyle) ? null : readCachedPack(uiStyle)));
  const [missing, setMissing] = useState<string | null>(null);
  const [previewRound, setPreviewRound] = useState(0);

  useLayoutEffect(() => {
    if (isBuiltinUiStyle(uiStyle)) {
      setPack(null);
      setMissing(null);
      installPackCss(null);
      applyUiStyle(uiStyle);
      return undefined;
    }
    const cached = readCachedPack(uiStyle);
    if (cached) {
      installPackCss(cached.css + (cached.artCss ?? ''));
      applyUiStyle(cached.id, document.documentElement, cached.base, packScenes(cached), cached.colors === 'base');
      setPack(cached);
    }
    let cancelled = false;
    void fetchPackStyle(uiStyle).then((answer) => {
      if (cancelled) return;
      // A board preview: the draft's pack, worn under the preview id.
      const fresh = answer && uiStyle === PREVIEW_STYLE ? { ...answer, id: PREVIEW_STYLE, css: answer.css.split(`data-naru-ui="${answer.id}"`).join(`data-naru-ui="${PREVIEW_STYLE}"`) } : answer;
      if (!fresh) {
        if (!cached) {
          setMissing(uiStyle);
          setPack(null);
          installPackCss(null);
          applyUiStyle(DEFAULT_UI_STYLE);
        }
        return;
      }
      // Colours and scenes now; the pictures follow (the cached ones stay up meanwhile).
      const interim: PackStyle = cached?.artCss || cached?.iconUrl ? { ...fresh, artCss: cached.artCss, artSlots: cached.artSlots, iconUrl: cached.iconUrl } : fresh;
      installPackCss(interim.css + (interim.artCss ?? ''));
      applyUiStyle(fresh.id, document.documentElement, fresh.base, packScenes(fresh), fresh.colors === 'base');
      setMissing(null);
      setPack(interim);
      void loadPackArt(fresh).then((art) => {
        if (cancelled) return;
        const complete: PackStyle = { ...fresh, ...art };
        writeCachedPack(complete);
        installPackCss(complete.css + (complete.artCss ?? ''));
        setPack(complete);
      });
    });
    return () => {
      cancelled = true;
    };
  }, [uiStyle, previewRound]);

  // The board asks its preview to wear the draft again after each change.
  useLayoutEffect(() => {
    if (uiStyle !== PREVIEW_STYLE) return undefined;
    const onMessage = (event: MessageEvent) => {
      if (event.origin === window.location.origin && (event.data as { type?: string } | null)?.type === 'naru-theme-draft-refresh') setPreviewRound((n) => n + 1);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [uiStyle]);

  // The window bar colour follows the ground: after a look change, a pack's CSS, or day/night (ThemeContext's class).
  useLayoutEffect(() => {
    let lastDesktopLook = '';
    const pushDesktopLook = () => {
      const desktopBridge = typeof window !== 'undefined'
        ? (window as unknown as { naruDesktop?: { setLook?: (payload: unknown) => void } }).naruDesktop
        : undefined;
      if (!desktopBridge?.setLook) return;
      const root = document.documentElement;
      const css = getComputedStyle(root);
      const v = (name: string) => css.getPropertyValue(name).trim();
      const payload = {
        themeId: root.dataset.naruUi || '',
        dark: root.classList.contains('dark'),
        colors: {
          background: v('--background'),
          border: v('--border'),
          foreground: v('--foreground'),
          muted: v('--muted-foreground'),
          card: v('--card'),
          primary: v('--primary'),
          onPrimary: v('--primary-foreground'),
        },
      };
      const serialized = JSON.stringify(payload);
      if (serialized === lastDesktopLook) return;
      lastDesktopLook = serialized;
      try {
        desktopBridge.setLook(payload);
      } catch {
        // Older desktop preload without setLook: Electron falls back to load/focus sync.
      }
    };
    const sync = () => {
      syncThemeColor();
      pushDesktopLook();
    };
    sync();
    const observer = new MutationObserver(() => {
      sync();
      requestAnimationFrame(sync);
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-naru-ui'] });
    const style = document.getElementById('naru-theme-pack');
    if (style) observer.observe(style, { childList: true, characterData: true, subtree: true });
    return () => observer.disconnect();
  }, [pack]);

  // Fonts (2026-12-01): the user's picks over the theme's, and any catalog font the pack names.
  const [fontPick, setFontPick] = useState(readFontPick);
  useLayoutEffect(() => subscribeToUserPreferences(() => setFontPick(readFontPick())), []);
  useLayoutEffect(() => {
    void applyFontPick(fontPick, Object.values(pack?.fonts ?? {}).filter((id): id is string => typeof id === 'string'), document.documentElement, pack?.fonts?.brush);
  }, [fontPick, pack]);

  useLayoutEffect(() => subscribeToUserPreferences(() => {
    setUiStyleState(readUiStyle());
  }), []);

  // Trying a board's draft on, or taking it off (uiStyle.ts startThemeTry · endThemeTry).
  useLayoutEffect(() => {
    const onTry = () => {
      setUiStyleState(readUiStyle());
      setPreviewRound((n) => n + 1);
      setFontPick(readFontPick());
    };
    window.addEventListener(THEME_TRY_EVENT, onTry);
    return () => window.removeEventListener(THEME_TRY_EVENT, onTry);
  }, []);

  const setUiStyle = useCallback((style: UiStyle) => {
    setUiStyleState(style);
    writeUiStyle(style);
  }, []);

  const base: BuiltinUiStyle = isBuiltinUiStyle(uiStyle) ? uiStyle : (pack?.id === uiStyle ? pack.base : DEFAULT_UI_STYLE);
  const activePack = pack?.id === uiStyle && missing !== uiStyle ? pack : null;

  // Browser tab favicon follows the theme's icon (skipped inside the board preview iframe).
  useLayoutEffect(() => {
    if (framePreviewId()) return;
    syncThemeFavicon(activePack?.iconUrl ?? null);
  }, [activePack?.iconUrl]);

  const scenes = activePack ? packScenes(activePack) : BUILTIN_SCENES[base];
  const value = useMemo<UiStyleContextValue>(() => ({ uiStyle, setUiStyle, base, pack: activePack, scenes }), [uiStyle, setUiStyle, base, activePack, scenes]);

  return <UiStyleContext.Provider value={value}>{children}</UiStyleContext.Provider>;
};

/** Reads the app's look and the setter for it. */
export const useUiStyle = (): UiStyleContextValue => {
  const context = useContext(UiStyleContext);
  if (!context) {
    throw new Error('useUiStyle must be used within a UiStyleProvider');
  }
  return context;
};

/**
 * Whether the 수묵 colours are on: the 수묵 look, or a theme pack built on it. For
 * colour only (the terminal); a layout asks `useScenes()`.
 * False outside the provider, so a screen can ask without requiring one.
 */
export const useIsSumuk = (): boolean => useContext(UiStyleContext)?.base === 'sumuk';

/** The theme pack in use, or null. */
export const useThemePack = (): PackStyle | null => useContext(UiStyleContext)?.pack ?? null;

export type ActiveThemeRunner = { id: string; runner: ThemeRunner };

/** Active theme's token-speed runner (from a theme pack, or from a built-in look such as 수묵). */
export const useThemeRunner = (): ActiveThemeRunner | null => {
  const context = useContext(UiStyleContext);
  const packId = context?.pack?.id ?? null;
  const packRunner = context?.pack?.runner ?? null;
  const uiStyle = context?.uiStyle ?? null;
  const builtinRunner = !context?.pack && uiStyle && isBuiltinUiStyle(uiStyle)
    ? BUILTIN_THEMES[uiStyle]?.runner ?? null
    : null;
  return useMemo(() => {
    if (packId && packRunner) return { id: packId, runner: packRunner };
    if (uiStyle && builtinRunner) return { id: uiStyle, runner: builtinRunner };
    return null;
  }, [packId, packRunner, uiStyle, builtinRunner]);
};

/** The active theme's custom 256px app tile icon (data URL), or null to keep naru's default 수묵 icon. */
export const useThemeIcon = (): string | null => useContext(UiStyleContext)?.pack?.iconUrl ?? null;

/** The layout variants on. Outside the provider: the plain ones (as `useIsSumuk()` was false there). */
export const useScenes = (): Scenes => useContext(UiStyleContext)?.scenes ?? BUILTIN_SCENES.warm;

export type ThemeArt = {
  /** The first screen's picture, or null for none. `url` is set for a built-in file; a pack's comes through a CSS variable. */
  landscape: { mode: 'mask' | 'photo'; anchor: LandscapeAnchor; width: number; height: number } | null;
  /** True when the pack's boat replaces the drawn one. */
  boat: boolean;
  /** How the character is painted: through the text colour (mask) or as drawn (colour). */
  character: 'mask' | 'colour';
  /** Behind the chat: the theme's own picture, the first-screen picture, or nothing (2026-12-01). */
  chat: 'own' | 'landscape' | 'none';
};

/**
 * The pictures the screens paint. A pack picture counts only once this browser has
 * it (loadPackArt); until then, or without one, it is the base look's.
 */
export const useThemeArt = (): ThemeArt => {
  const context = useContext(UiStyleContext);
  const base = context?.base ?? 'warm';
  const builtin = BUILTIN_THEMES[base];
  const pack = context?.pack;
  const has = (slot: 'landscape' | 'boat' | 'character' | 'chat') => Boolean(pack?.artSlots?.includes(slot));
  return useMemo(() => {
    const landscape = has('landscape') && pack?.art?.landscape
      ? pack.art.landscape
      : builtin.art.landscape;
    return {
      landscape: landscape ? { mode: landscape.mode, anchor: landscape.anchor, width: landscape.width, height: landscape.height } : null,
      boat: has('boat'),
      character: has('character') && pack?.art?.character ? pack.art.character.mode : 'mask',
      chat: pack?.art?.chat && 'none' in pack.art.chat ? 'none' : has('chat') ? 'own' : 'landscape',
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pack, builtin]);
};

export type ThemeVerse = { key: string; lines: readonly [string, string]; /** A built-in verse has a translated heading under mainContent.sumukVerse.<key>. */ builtin: boolean };

export type ThemeWords = {
  /** Which built-in words a screen falls back to. */
  voice: 'sumuk' | 'plain';
  /** The pack's word for this slot in the current language, or undefined. */
  word: (key: WordKey, values?: Record<string, string | number>) => string | undefined;
  /** The pack's verses for the current language, or null to use the voice's. */
  verses: ThemeVerse[] | null;
};

/** The words a screen writes (§2.4): a pack's own (ko, or en for every other language), else its base's. */
export const useThemeWords = (): ThemeWords => {
  const context = useContext(UiStyleContext);
  const { i18n } = useTranslation();
  const language = String(i18n?.language ?? 'ko').startsWith('ko') ? 'ko' : 'en';
  const words: PackWords | undefined = context?.pack?.words?.[language];
  const voice = BUILTIN_THEMES[context?.base ?? 'warm'].words;
  return useMemo(() => ({
    voice,
    word: (key, values) => {
      const text = words?.[key];
      if (!text) return undefined;
      return values ? text.replace(/\{\{(\w+)\}\}/g, (match, name: string) => (name in values ? String(values[name]) : match)) : text;
    },
    verses: words?.verses?.length ? words.verses.map((lines, index) => ({ key: `pack-${index}`, lines, builtin: false })) : null,
  }), [voice, words]);
};
