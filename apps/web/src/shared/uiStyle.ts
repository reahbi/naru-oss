import { authenticatedFetch } from '@/shared/api';
import { BUILTIN_SCENES, SCENE_NAMES, resolveScenes, sceneAttribute } from '@shared/themeSlots';
import type { ArtSlot, PackArtInfo, PackWords, Scenes, ThemeRunner, WordLanguage } from '@shared/themeSlots';
import { readUserPreference, writeUserPreferences } from '@/shared/userSettings';

/**
 * Which look the app wears — Settings → Appearance.
 *
 * `warm` is naru's own (2026-10-30): Pretendard for Korean and Latin alike, a
 * terracotta accent and a warm dark theme. `classic` is stock CloudCLI exactly:
 * Encode Sans and Merriweather from Google Fonts, the blue accent and the
 * neutral grey dark theme. `sumuk` (2026-11-09) is hanji paper, ink and one
 * vermilion seal colour, with a ferry-landing map and first screen. The user asked to keep both and flip between them
 * from settings, so the old look stays one select away instead of one revert.
 *
 * Theme packs (2026-11-30, docs/specs/theming.md): any other value is the id of a
 * pack in the server's themes folder. The server computes its colours from a seed
 * and sends them as CSS keyed on the same attribute; the pack also names a
 * built-in `base` whose screens (first screen, wordmark, flow map…) it borrows.
 *
 * The switch is a `data-naru-ui` attribute on `<html>`, plus `data-naru-base` for
 * the screens. `index.css` holds the built-in tokens under that attribute, so a
 * change is one attribute write and no component re-renders.
 *
 * Stored as the `uiStyle` preference in `auth.db`, so every computer agrees.
 */

export type BuiltinUiStyle = 'warm' | 'classic' | 'sumuk';
/** A built-in look or a theme pack id. */
export type UiStyle = string;

export const UI_STYLES: readonly BuiltinUiStyle[] = ['warm', 'classic', 'sumuk'];

/**
 * A fresh install wears 수묵 (2026-11-28: the user, for the open-source landing). Existing
 * installs keep what they stored; only a computer that never picked a look gets this.
 */
export const DEFAULT_UI_STYLE: BuiltinUiStyle = 'sumuk';

/** The look id a board preview wears (the draft's pack is fetched under it). */
export const PREVIEW_STYLE = 'theme-preview';

/** Same rule as the server's theme ids (server/modules/theme). */
const PACK_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

export const isBuiltinUiStyle = (value: unknown): value is BuiltinUiStyle => UI_STYLES.includes(value as BuiltinUiStyle);

/** Stock CloudCLI's fonts. Loaded only once someone picks the classic look. */
const CLASSIC_FONTS_HREF =
  'https://fonts.googleapis.com/css2?family=Encode+Sans:wght@400;500;600;700&family=Merriweather:ital,wght@0,400;0,700;1,400;1,700&display=swap';
const CLASSIC_FONTS_LINK_ID = 'naru-classic-fonts';
const PACK_STYLE_ID = 'naru-theme-pack';
/** Per-browser copy of the last pack's CSS, so a reload paints it before the server answers. */
const PACK_CACHE_KEY = 'naru-theme-pack-cache';

/** Reads the stored look; anything unknown or missing is the default. Never writes. */
export const readUiStyle = (): UiStyle => {
  if (previewDraftId()) return PREVIEW_STYLE;
  const stored = readUserPreference<unknown>('uiStyle', DEFAULT_UI_STYLE);
  if (isBuiltinUiStyle(stored)) return stored;
  return typeof stored === 'string' && PACK_ID.test(stored) ? stored : DEFAULT_UI_STYLE;
};

/** Called only from a user edit. The look left behind goes on top of the history, in the same write. */
export const writeUiStyle = (style: UiStyle): void => {
  if (previewDraftId()) return;
  const current = readUiStyle();
  if (current === style) return;
  writeUserPreferences({ uiStyle: style, themeHistory: historyAfterLeaving(readThemeHistory(), current) });
};

/** Back to the look worn before the current one; it leaves the history. False when there is none. */
export const undoUiStyle = (): boolean => {
  const [previous, ...rest] = readThemeHistory();
  if (!previous) return false;
  writeUserPreferences({ uiStyle: previous.id, themeHistory: rest });
  return true;
};

/** xterm options for one terminal look, as the server computed them. */
export type PackTerminalColors = { minimumContrastRatio: number; theme: Record<string, string> };

export type PackStyle = {
  id: string;
  name: { ko: string; en: string };
  base: BuiltinUiStyle;
  first: 'light' | 'dark';
  css: string;
  /** null for a pack on its base look's own colours: the page uses that look's terminal. */
  terminal: { light: PackTerminalColors; dark: PackTerminalColors; black: PackTerminalColors } | null;
  /** 'base' (2026-12-01): the pack wears its base look's own colours (index.css under `data-naru-colors`). */
  colors?: 'base' | 'own';
  /** P0b: the layout variants (already merged over the base's by the server). */
  scenes?: Scenes;
  words?: Partial<Record<WordLanguage, PackWords>>;
  /** Catalog fonts the pack names (loaded by the page, shared/fontCatalog.ts). */
  fonts?: { heading?: string; brush?: string; body?: string };
  art?: PackArtInfo;
  /** Optional animated token-velocity runner sprites carried by the pack. */
  runner?: ThemeRunner | null;
  /** True when the pack carries its own app icon tile (served at /icon). */
  icon?: boolean;
  /**
   * Filled in this browser: the pictures as CSS variables (data URLs), and which
   * slots they cover. A screen shows a pack picture only once it is here.
   */
  artCss?: string;
  artSlots?: ArtSlot[];
  /** Filled in this browser: the pack's 256px tile icon as a data URL (for NaruLogo and favicon). */
  iconUrl?: string;
};

export type PackPreview = { background: string; foreground: string; muted: string; primary: string; onPrimary: string; card: string; border: string; river: string };
export type PackSummary = {
  id: string;
  name: { ko: string; en: string };
  base: BuiltinUiStyle;
  first: 'light' | 'dark';
  swatch: string[];
  /** Missing from a server older than P1. */
  preview?: PackPreview;
  scenes?: Scenes;
  /** Real art flags so theme cards can show actual first-screen & character thumbnails. */
  hasLandscape?: boolean;
  landscapeMode?: 'mask' | 'photo';
  hasCharacter?: boolean;
  characterMode?: 'mask' | 'colour';
  /** Comes with naru: shown with the built-in looks. */
  shipped?: boolean;
};

/** Fetches a theme pack's art file with auth headers as an object URL for Settings › Theme cards. */
export async function fetchPackArtUrl(packId: string, slot: 'landscape' | 'character' | 'characterSmall'): Promise<string | null> {
  try {
    const response = await authenticatedFetch(`/api/theme/packs/${encodeURIComponent(packId)}/art/${slot}`);
    if (!response.ok) return null;
    return URL.createObjectURL(await response.blob());
  } catch {
    return null;
  }
}

/**
 * naru (2026-12-01; requirement: optionally a faint picture behind the chat too): the theme's first-screen
 * picture behind the chat, very faint. Off unless the user picks it; text keeps its
 * contrast because the picture stays far below it.
 */
export const CHAT_BACKDROPS = ['off', 'faint', 'soft'] as const;
export type ChatBackdrop = (typeof CHAT_BACKDROPS)[number];
/** What the user picked, or null when they never did (a theme with its own chat picture then shows it faintly). */
export const readChatBackdropChoice = (): ChatBackdrop | null => {
  const stored = readUserPreference<unknown>('chatBackdrop', '');
  return (CHAT_BACKDROPS as readonly unknown[]).includes(stored) ? stored as ChatBackdrop : null;
};
export const readChatBackdrop = (): ChatBackdrop => readChatBackdropChoice() ?? 'off';
export const writeChatBackdrop = (value: ChatBackdrop): void => {
  writeUserPreferences({ chatBackdrop: value });
};

/** naru (2026-12-16): animated token-velocity runner above the composer (default on). */
export const readTokenRunnerEnabled = (): boolean =>
  readUserPreference<unknown>('tokenRunnerEnabled', true) !== false;
export const writeTokenRunnerEnabled = (enabled: boolean): void => {
  // Master toggle in Settings also clears per-scope overrides so it takes effect cleanly everywhere.
  writeUserPreferences({ tokenRunnerEnabled: enabled, tokenRunnerByScope: {} });
};

export const NEW_SESSION_RUNNER_SCOPE = '__new__';

/**
 * naru (token-runner): per-session (and independent new-session) runner visibility.
 * Falls back to the master `tokenRunnerEnabled` preference until toggled in that scope.
 */
export const readSessionRunnerEnabled = (scopeKey: string | null | undefined): boolean => {
  const key = scopeKey || NEW_SESSION_RUNNER_SCOPE;
  const map = readUserPreference<unknown>('tokenRunnerByScope', null);
  if (map && typeof map === 'object' && !Array.isArray(map)) {
    const val = (map as Record<string, unknown>)[key];
    if (typeof val === 'boolean') return val;
  }
  return readTokenRunnerEnabled();
};

export const writeSessionRunnerEnabled = (scopeKey: string | null | undefined, enabled: boolean): void => {
  const key = scopeKey || NEW_SESSION_RUNNER_SCOPE;
  const prev = readUserPreference<unknown>('tokenRunnerByScope', null);
  const base = prev && typeof prev === 'object' && !Array.isArray(prev)
    ? { ...(prev as Record<string, unknown>) }
    : {};
  base[key] = enabled;
  // Cap stored per-session overrides to the 60 most recently updated keys so preferences stay compact.
  const keys = Object.keys(base);
  if (keys.length > 60) {
    for (const oldKey of keys.slice(0, keys.length - 60)) {
      if (oldKey !== NEW_SESSION_RUNNER_SCOPE) delete base[oldKey];
    }
  }
  writeUserPreferences({ tokenRunnerByScope: base });
};

export const readTokenRunnerVariant = (packId: string): string | null => {
  const map = readUserPreference<unknown>('tokenRunnerVariants', null);
  if (!map || typeof map !== 'object' || Array.isArray(map)) return null;
  const val = (map as Record<string, unknown>)[packId];
  return typeof val === 'string' && val.length > 0 ? val : null;
};

export const writeTokenRunnerVariant = (packId: string, variantId: string): void => {
  const prev = readUserPreference<unknown>('tokenRunnerVariants', null);
  const next = prev && typeof prev === 'object' && !Array.isArray(prev)
    ? { ...(prev as Record<string, unknown>), [packId]: variantId }
    : { [packId]: variantId };
  writeUserPreferences({ tokenRunnerVariants: next });
};

const blobToDataUrl = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

const decodeImageUrl = (url: string): Promise<boolean> => {
  if (typeof window === 'undefined' || typeof Image !== 'function') return Promise.resolve(true);
  if (/jsdom/i.test(window.navigator?.userAgent ?? '')) return Promise.resolve(true);
  return new Promise((resolve) => {
    const img = new Image();
    let settled = false;
    const done = (ok: boolean) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(ok);
    };
    const timer = window.setTimeout(() => done(false), 12_000);
    img.decoding = 'async';
    img.onload = () => {
      const finish = () => done(img.naturalWidth > 0 && img.naturalHeight > 0);
      if (typeof img.decode === 'function') {
        img.decode().then(finish, finish);
      } else {
        finish();
      }
    };
    img.onerror = () => done(false);
    img.src = url;
  });
};

const runnerAssetCache = new Map<string, Promise<string | null>>();

/**
 * Fetches and pre-decodes one runner sprite file (static `/...` public URL or
 * authenticated pack asset) and caches its ready-to-paint URL in memory.
 * Resolves to null if fetch or image decoding fails so the UI never paints an empty box.
 */
export function loadRunnerAssetUrl(packId: string, file: string): Promise<string | null> {
  if (file.startsWith('/')) {
    const key = `static|${file}`;
    const hit = runnerAssetCache.get(key);
    if (hit) return hit;
    const pending = decodeImageUrl(file).then((ok) => {
      if (!ok) {
        runnerAssetCache.delete(key);
        return null;
      }
      return file;
    });
    runnerAssetCache.set(key, pending);
    return pending;
  }
  if (!PACK_ID.test(packId)) return Promise.resolve(null);
  const key = `${packBase(packId)}|${file}`;
  const hit = runnerAssetCache.get(key);
  if (hit) return hit;
  const pending = (async () => {
    try {
      const response = await authenticatedFetch(`${packBase(packId)}/runner-asset?path=${encodeURIComponent(file)}`);
      if (!response.ok) return null;
      const blob = await response.blob();
      if (!/^image\/(png|webp)$/.test(blob.type)) return null;
      const dataUrl = await blobToDataUrl(blob);
      const ok = await decodeImageUrl(dataUrl);
      return ok ? dataUrl : null;
    } catch {
      return null;
    }
  })().then((url) => {
    if (!url) runnerAssetCache.delete(key);
    return url;
  });
  runnerAssetCache.set(key, pending);
  return pending;
}

/** A look worn before (newest first), for the history list and undo. */
export type ThemeHistoryEntry = { id: string; at: string };
const HISTORY_LIMIT = 10;

export const readThemeHistory = (): ThemeHistoryEntry[] => {
  const stored = readUserPreference<unknown>('themeHistory', []);
  if (!Array.isArray(stored)) return [];
  return stored
    .filter((entry): entry is ThemeHistoryEntry => Boolean(entry) && typeof entry.id === 'string' && (isBuiltinUiStyle(entry.id) || PACK_ID.test(entry.id)) && typeof entry.at === 'string')
    .slice(0, HISTORY_LIMIT);
};

/** The history after leaving `current` for another look: it goes on top, once. */
export const historyAfterLeaving = (history: ThemeHistoryEntry[], current: UiStyle, now = new Date()): ThemeHistoryEntry[] =>
  [{ id: current, at: now.toISOString() }, ...history.filter((entry) => entry.id !== current)].slice(0, HISTORY_LIMIT);

const isPackStyle = (value: unknown): value is PackStyle => {
  const v = value as PackStyle | null;
  return Boolean(v && typeof v.id === 'string' && typeof v.css === 'string' && isBuiltinUiStyle(v.base)
    && (v.terminal === null ? v.colors === 'base' : Boolean(v.terminal?.light && v.terminal?.dark && v.terminal?.black)));
};

/**
 * naru (theming §3.2): the theme board's preview is this app in an iframe with
 * `?naruThemeDraft=<draft id>` — it wears the draft's composed pack instead of the
 * user's look, writes nothing, and reloads it when the board says so.
 */
export const previewDraftId = (): string | null => framePreviewId() ?? themeTryId();

const DRAFT_ID = /^d[0-9a-f]{10}$/;
/** The board's own preview frame (`?naruThemeDraft=`). */
export const framePreviewId = (): string | null => {
  try {
    const id = new URLSearchParams(window.location.search).get('naruThemeDraft');
    return id && DRAFT_ID.test(id) ? id : null;
  } catch {
    return null;
  }
};

/**
 * "입어 보고 일하기" ("try it on while you work"; 2026-12-01): the whole app wears a board's draft while the user goes on
 * working and the board's AI keeps filling it. Per window (sessionStorage), so a restart
 * or another window is back on the user's own look; nothing is written meanwhile.
 */
const TRY_KEY = 'naru-theme-try';
export const THEME_TRY_EVENT = 'naru-theme-try';
export const themeTryId = (): string | null => {
  try {
    const id = window.sessionStorage.getItem(TRY_KEY);
    return id && DRAFT_ID.test(id) ? id : null;
  } catch {
    return null;
  }
};
export const startThemeTry = (draftId: string): void => {
  if (!DRAFT_ID.test(draftId)) return;
  try { window.sessionStorage.setItem(TRY_KEY, draftId); } catch { /* blocked storage: no try-on */ }
  window.dispatchEvent(new Event(THEME_TRY_EVENT));
};
export const endThemeTry = (): void => {
  try { window.sessionStorage.removeItem(TRY_KEY); } catch { /* nothing kept */ }
  window.dispatchEvent(new Event(THEME_TRY_EVENT));
};
const packBase = (id: string) => {
  const draft = previewDraftId();
  return draft ? `/api/theme/drafts/${draft}` : `/api/theme/packs/${encodeURIComponent(id)}`;
};

/** The pack's computed CSS and terminal colours, or null when this computer does not have it. */
export async function fetchPackStyle(id: string): Promise<PackStyle | null> {
  if (!PACK_ID.test(id)) return null;
  try {
    const response = await authenticatedFetch(`${packBase(id)}/style`);
    if (!response.ok) return null;
    const body: unknown = await response.json();
    return isPackStyle(body) ? body : null;
  } catch {
    return null;
  }
}

/** Variable each picture slot is painted through (index.css falls back to the built-in art). */
const ART_VARIABLES: Record<ArtSlot, string> = {
  landscape: '--naru-art-landscape',
  boat: '--naru-art-boat',
  character: '--naru-art-character',
  characterSmall: '--naru-art-character-small',
  chat: '--naru-art-chat',
};

/**
 * Fetches the pack's pictures (with the login token, so no token ends up in a URL)
 * and returns them as CSS variables on the pack's selector. A picture that fails is
 * left out, and its screen keeps the base's art.
 */
export async function loadPackArt(pack: PackStyle): Promise<Pick<PackStyle, 'artCss' | 'artSlots' | 'iconUrl'>> {
  const art = pack.art ?? {};
  const slots: ArtSlot[] = [];
  if (art.landscape) slots.push('landscape');
  if (art.boat) slots.push('boat');
  if (art.character) slots.push('character', 'characterSmall');
  if (art.chat && 'width' in art.chat) slots.push('chat');
  const loaded: ArtSlot[] = [];
  const lines: string[] = [];
  let iconUrl: string | undefined;
  await Promise.all([
    ...slots.map(async (slot) => {
      try {
        const response = await authenticatedFetch(`${packBase(pack.id)}/art/${slot}`);
        if (!response.ok) return;
        const blob = await response.blob();
        if (!/^image\/(png|webp)$/.test(blob.type)) return;
        const url = await blobToDataUrl(blob);
        if (!/^data:image\/(png|webp);base64,[A-Za-z0-9+/=]+$/.test(url)) return;
        loaded.push(slot);
        lines.push(`  ${ART_VARIABLES[slot]}: url("${url}");`);
      } catch {
        // The base's picture stays.
      }
    }),
    ...(pack.icon ? [(async () => {
      try {
        const response = await authenticatedFetch(`${packBase(pack.id)}/icon`);
        if (!response.ok) return;
        const blob = await response.blob();
        if (blob.type !== 'image/png') return;
        const url = await blobToDataUrl(blob);
        if (/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(url)) iconUrl = url;
      } catch {
        // Fall back to naru's own logo tile and favicon.
      }
    })()] : []),
  ]);
  const artCss = lines.length === 0 ? '' : `:root[data-naru-ui="${pack.id}"] {\n${lines.join('\n')}\n}\n`;
  return { artCss, artSlots: loaded, ...(iconUrl ? { iconUrl } : {}) };
}

export type PackListing = { packs: PackSummary[]; problems: { folder: string; reason: string }[] };

/** The packs this computer has, and folders it could not read (with why). Empty when the server cannot be reached. */
export async function fetchPackListing(): Promise<PackListing> {
  try {
    const response = await authenticatedFetch('/api/theme/packs');
    if (!response.ok) return { packs: [], problems: [] };
    const body = (await response.json()) as Partial<PackListing>;
    return {
      packs: Array.isArray(body.packs) ? body.packs.filter((pack) => PACK_ID.test(pack.id) && isBuiltinUiStyle(pack.base)) : [],
      problems: Array.isArray(body.problems) ? body.problems.filter((p) => typeof p?.folder === 'string' && typeof p?.reason === 'string') : [],
    };
  } catch {
    return { packs: [], problems: [] };
  }
}

/** The packs this computer has (for the look picker). Empty when the server cannot be reached. */
export async function fetchPackList(): Promise<PackSummary[]> {
  try {
    const response = await authenticatedFetch('/api/theme/packs');
    if (!response.ok) return [];
    const body = (await response.json()) as { packs?: PackSummary[] };
    return Array.isArray(body.packs) ? body.packs.filter((pack) => PACK_ID.test(pack.id) && isBuiltinUiStyle(pack.base)) : [];
  } catch {
    return [];
  }
}

export const readCachedPack = (id: string): PackStyle | null => {
  if (previewDraftId()) return null;
  try {
    const cached: unknown = JSON.parse(window.localStorage.getItem(PACK_CACHE_KEY) ?? 'null');
    return isPackStyle(cached) && cached.id === id ? cached : null;
  } catch {
    return null;
  }
};

/** Pictures over this size are not kept for the instant first paint (localStorage is ~5 MB). */
const CACHED_ART_LIMIT = 2_500_000;

export const writeCachedPack = (pack: PackStyle): void => {
  if (previewDraftId()) return;
  const kept = (pack.artCss?.length ?? 0) > CACHED_ART_LIMIT ? { ...pack, artCss: undefined, artSlots: undefined } : pack;
  try {
    window.localStorage.setItem(PACK_CACHE_KEY, JSON.stringify(kept));
  } catch {
    // Blocked storage only costs the instant first paint.
  }
};

/** Puts a pack's CSS in the page (one style element, replaced on each pack), or removes it. */
export const installPackCss = (css: string | null): void => {
  const existing = document.getElementById(PACK_STYLE_ID);
  if (css === null) {
    existing?.remove();
    return;
  }
  const element = existing ?? Object.assign(document.createElement('style'), { id: PACK_STYLE_ID });
  if (element.textContent !== css) element.textContent = css;
  if (!existing) document.head.appendChild(element);
};

/**
 * The browser and window bar colour (`theme-color`, theming P1): the page's own
 * ground, read back after the look and day/night are on, instead of a fixed white
 * and #141414.
 */
/** `40 26% 95%` (how index.css writes tokens) → `#f6f3ef`; null for anything else. */
export const hslTripletToHex = (triplet: string): string | null => {
  const match = triplet.trim().match(/^(-?[\d.]+)\s+([\d.]+)%\s+([\d.]+)%$/);
  if (!match) return null;
  const h = Number(match[1]);
  const sat = Number(match[2]) / 100;
  const l = Number(match[3]) / 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = sat * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return `#${[0, 8, 4].map((n) => Math.round(f(n) * 255).toString(16).padStart(2, '0')).join('')}`;
};

export const syncThemeColor = (): void => {
  const meta = document.querySelector('meta[name="theme-color"]');
  const tile = document.querySelector('meta[name="msapplication-TileColor"]');
  // From the token itself, not the body's painted colour, which can still be the old look's at this moment.
  const ground = hslTripletToHex(getComputedStyle(document.documentElement).getPropertyValue('--background'));
  if (!ground) return;
  if (meta && meta.getAttribute('content') !== ground) meta.setAttribute('content', ground);
  if (tile && tile.getAttribute('content') !== ground) tile.setAttribute('content', ground);
};

/**
 * Browser tab favicon (docs/specs/theming.md §5.7): wears the active pack's icon tile
 * when it has one (e.g. 냥이 코딩), and restores naru's own 수묵 icon otherwise.
 */
export const syncThemeFavicon = (iconUrl: string | null): void => {
  const links = document.querySelectorAll<HTMLLinkElement>('link[rel="icon"]');
  for (const link of links) {
    if (!link.dataset.naruOrigHref) {
      link.dataset.naruOrigHref = link.getAttribute('href') ?? '';
      link.dataset.naruOrigType = link.getAttribute('type') ?? '';
    }
    if (iconUrl) {
      if (link.getAttribute('href') !== iconUrl) link.setAttribute('href', iconUrl);
      if (link.getAttribute('type') !== 'image/png') link.setAttribute('type', 'image/png');
    } else {
      const origHref = link.dataset.naruOrigHref;
      const origType = link.dataset.naruOrigType;
      if (origHref && link.getAttribute('href') !== origHref) link.setAttribute('href', origHref);
      if (origType && link.getAttribute('type') !== origType) link.setAttribute('type', origType);
    }
  }
};

/** A pack's scenes, also for a copy cached before the server sent them (P0a). */
export const packScenes = (pack: PackStyle): Scenes => resolveScenes(pack.base, pack.scenes);

/**
 * Puts the look on the document: the colours (`data-naru-ui`), the built-in look
 * it borrows from (`data-naru-base`) and its scenes (`data-naru-scene-*`, the
 * layout variants index.css keys on). The classic look's fonts come from Google Fonts as
 * stock CloudCLI loaded them; the link is added on first use and left in place,
 * so switching back and forth does not refetch them.
 */
export const applyUiStyle = (
  style: UiStyle,
  root: HTMLElement = document.documentElement,
  base: BuiltinUiStyle = isBuiltinUiStyle(style) ? style : DEFAULT_UI_STYLE,
  scenes: Scenes = BUILTIN_SCENES[base],
  colorsFromBase = false,
): void => {
  root.dataset.naruUi = style;
  root.dataset.naruBase = base;
  // A copy of a built-in look keeps that look's hand-tuned colours (index.css) until its colours are changed.
  if (colorsFromBase) root.dataset.naruColors = base; else delete root.dataset.naruColors;
  for (const name of SCENE_NAMES) root.setAttribute(sceneAttribute(name), scenes[name]);
  if (base !== 'classic' || document.getElementById(CLASSIC_FONTS_LINK_ID)) {
    return;
  }
  const link = document.createElement('link');
  link.id = CLASSIC_FONTS_LINK_ID;
  link.rel = 'stylesheet';
  link.href = CLASSIC_FONTS_HREF;
  document.head.appendChild(link);
};
