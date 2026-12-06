import { authenticatedFetch } from '@/shared/api';
import { previewDraftId } from '@/shared/uiStyle';
import { readUserPreference, writeUserPreferences } from '@/shared/userSettings';
import { FONT_CATALOG, findFont, fontBytes, fontFamilyName } from '@shared/fontCatalog';
import type { CatalogFont, FontRole } from '@shared/fontCatalog';
import { normalizeLocale } from '@shared/locales';

/**
 * naru (2026-12-01): the fonts the user picked for the body, headings and the brush
 * lettering (Settings › 테마 › 글씨체), over whatever the theme says. A shared
 * preference, so every computer and screen agrees; each computer downloads a font
 * the first time it is needed (server/modules/theme/theme.fonts.ts).
 */
export type FontPick = Partial<Record<FontRole, string>>;
export const FONT_ROLES: FontRole[] = ['body', 'heading', 'brush'];
const VARIABLES: Record<FontRole, string> = { body: '--naru-font-body', heading: '--naru-font-heading', brush: '--naru-font-brush' };

export const readFontPick = (): FontPick => {
  // A theme board preview shows the draft's own fonts, not the user's override.
  if (previewDraftId()) return {};
  const stored = readUserPreference<unknown>('fontChoice', {});
  if (!stored || typeof stored !== 'object') return {};
  const pick: FontPick = {};
  for (const role of FONT_ROLES) {
    const font = findFont((stored as Record<string, unknown>)[role]);
    if (font && font.roles.includes(role)) pick[role] = font.id;
  }
  return pick;
};

/** The user's own picks (Settings › 테마 › 글씨체) even inside a preview — the board warns that they win. */
export const readFontOverride = (): FontPick => {
  const stored = readUserPreference<unknown>('fontChoice', {});
  if (!stored || typeof stored !== 'object') return {};
  const pick: FontPick = {};
  for (const role of FONT_ROLES) {
    const font = findFont((stored as Record<string, unknown>)[role]);
    if (font && font.roles.includes(role)) pick[role] = font.id;
  }
  return pick;
};

/**
 * What each role is called and where it shows (2026-12-02, measured on the screens: '제목'
 * also names the projects in the sidebar; '붓글씨' is the "나루" letters and the first
 * screen's verse, whatever the font looks like — so it is not called 붓글씨 any more).
 */
export const FONT_ROLE_KEYS: Record<FontRole, { labelKey: string; whereKey: string }> = {
  body: { labelKey: 'themeSettings.fontRoles.body.label', whereKey: 'themeSettings.fontRoles.body.where' },
  heading: { labelKey: 'themeSettings.fontRoles.heading.label', whereKey: 'themeSettings.fontRoles.heading.where' },
  brush: { labelKey: 'themeSettings.fontRoles.brush.label', whereKey: 'themeSettings.fontRoles.brush.where' },
};

export const writeFontPick = (pick: FontPick): void => {
  writeUserPreferences({ fontChoice: pick });
};

export const fontsFor = (role: FontRole, lang?: string): CatalogFont[] => {
  const list = FONT_CATALOG.filter((font) => font.roles.includes(role));
  if (!lang) return list;
  const code = normalizeLocale(lang);
  const rank = (font: CatalogFont) => {
    if (!font.preferredLocales?.length) return 1;
    return font.preferredLocales.includes(code) ? 0 : 2;
  };
  return list
    .map((font, index) => ({ font, index }))
    .sort((a, b) => rank(a.font) - rank(b.font) || a.index - b.index)
    .map(({ font }) => font);
};
export const fontSizeLabel = (font: CatalogFont) => {
  const bytes = fontBytes(font);
  return bytes ? `${(bytes / 1024 / 1024).toFixed(bytes > 9.9 * 1024 * 1024 ? 0 : 1)} MB` : '';
};

/** What this computer has downloaded already (empty when the server cannot be reached). */
export async function fetchFontStatus(): Promise<Record<string, boolean>> {
  try {
    const response = await authenticatedFetch('/api/theme/fonts');
    if (!response.ok) return {};
    const body = (await response.json()) as { fonts?: { id: string; installed: boolean }[] };
    return Object.fromEntries((body.fonts ?? []).map((font) => [font.id, font.installed]));
  } catch {
    return {};
  }
}

export async function installCatalogFont(id: string): Promise<void> {
  const response = await authenticatedFetch(`/api/theme/fonts/${encodeURIComponent(id)}/install`, { method: 'POST' });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error || `HTTP ${response.status}`);
  }
}

const loading = new Map<string, Promise<boolean>>();

/**
 * Puts a catalog font in the page (FontFace from the computer's own server, with the
 * login header — a stylesheet url could not carry it). The app's own two fonts are
 * already in index.css. Resolves false when it cannot be loaded.
 */
export function loadCatalogFont(id: string): Promise<boolean> {
  const font = findFont(id);
  if (!font) return Promise.resolve(false);
  if (font.source.kind === 'builtin') return Promise.resolve(true);
  if (loading.has(id)) return loading.get(id)!;
  const source = font.source;
  const run = (async () => {
    try {
      const faces = await Promise.all(source.files.map(async (file) => {
        const response = await authenticatedFetch(`/api/theme/fonts/${encodeURIComponent(font.id)}/${encodeURIComponent(file.file)}`);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        // A variable font (weight 0 in the catalog) covers every weight.
        // A font drawn small (동글) is drawn bigger, so every font reads at the size the screen asks for.
        const descriptors: FontFaceDescriptors & { sizeAdjust?: string } = { weight: file.weight ? String(file.weight) : '100 900', display: 'swap' };
        if (font.size) descriptors.sizeAdjust = `${Math.round(font.size * 100)}%`;
        return new FontFace(fontFamilyName(font), await response.arrayBuffer(), descriptors);
      }));
      for (const face of faces) {
        await face.load();
        document.fonts.add(face);
      }
      return true;
    } catch {
      loading.delete(id);
      return false;
    }
  })();
  loading.set(id, run);
  return run;
}

const familyValue = (font: CatalogFont) => `"${fontFamilyName(font)}", ${font.fallback}`;

/**
 * The picked fonts on the document: each one loaded, then its CSS variable set on
 * `<html>` (inline, so it wins over the theme's stylesheet). A role left on "the
 * theme's" clears its variable. Fonts a theme pack names are loaded too.
 */
export async function applyFontPick(pick: FontPick, packFonts: string[] = [], root: HTMLElement = document.documentElement, packBrush?: string): Promise<void> {
  for (const id of packFonts) void loadCatalogFont(id);
  // The first screen's sentence under the heading is in the brush lettering only with 조선궁서체,
  // the look it was drawn for; any other lettering font is for short words, so the sentence reads
  // in the body font (2026-12-02: 동글 made it a tiny line).
  const brush = pick.brush ?? packBrush;
  if (brush && brush !== 'gungseo') root.style.setProperty('--naru-font-brush-sentence', 'var(--naru-font-body, "Pretendard Variable")');
  else root.style.removeProperty('--naru-font-brush-sentence');
  for (const role of FONT_ROLES) {
    const font = pick[role] ? findFont(pick[role]) : null;
    if (!font) {
      root.style.removeProperty(VARIABLES[role]);
      continue;
    }
    if (await loadCatalogFont(font.id)) root.style.setProperty(VARIABLES[role], familyValue(font));
  }
}
