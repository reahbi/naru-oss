/**
 * naru (2026-12-03, docs/specs/i18n.md): single source of truth for supported
 * locales across the web UI, server, AI kit, Electron shell, voice and deck.
 *
 * English (`en`) is the canonical base and fallback. Adding a new language
 * later means appending one entry here and supplying its locale resource packs;
 * core code reads registries through `pickLocale()` rather than binary ko/en
 * conditionals.
 */

export type LocaleMeta = {
  /** Short BCP-47 language tag used as the preference key and folder name. */
  readonly code: string;
  /** English display name (also used in dynamic AI language instructions). */
  readonly label: string;
  /** Native display name shown in the language selector. */
  readonly nativeName: string;
  /** Value for `<html lang="...">`. */
  readonly htmlLang: string;
  /** BCP-47 tag for Intl formatters. */
  readonly bcp47: string;
  /** Language code sent to Whisper STT. */
  readonly sttLanguage: string;
  /** Language code passed to Qwen3-TTS. */
  readonly ttsLangCode: string;
  /** Default TTS voice when the user has not chosen one. */
  readonly defaultTtsVoice: string;
  /** Whether vertical calligraphy (writing-mode: vertical-rl) suits this locale's verses. */
  readonly verticalVerse?: boolean;
};

export const SUPPORTED_LOCALES = [
  {
    code: 'en',
    label: 'English',
    nativeName: 'English',
    htmlLang: 'en',
    bcp47: 'en-US',
    sttLanguage: 'en',
    ttsLangCode: 'english',
    defaultTtsVoice: 'ryan',
    verticalVerse: false,
  },
  {
    code: 'ko',
    label: 'Korean',
    nativeName: '한국어',
    htmlLang: 'ko',
    bcp47: 'ko-KR',
    sttLanguage: 'ko',
    ttsLangCode: 'korean',
    defaultTtsVoice: 'sohee',
    verticalVerse: true,
  },
] as const satisfies readonly LocaleMeta[];

export type LocaleCode = (typeof SUPPORTED_LOCALES)[number]['code'];

export const DEFAULT_LOCALE: LocaleCode = 'en';

/**
 * A locale-keyed resource table where English (`en`) is always required as the
 * canonical fallback and additional languages are optional overrides.
 */
export type LocaleMap<T> = { readonly en: T } & Partial<Record<LocaleCode | (string & {}), T>>;

const SUPPORTED_BY_LOWER = new Map<string, (typeof SUPPORTED_LOCALES)[number]>(
  SUPPORTED_LOCALES.map((entry) => [entry.code.toLowerCase(), entry]),
);

/** Match a single BCP-47 tag (e.g. `ko-KR`, `en_US`) to a supported locale code, or null. */
export function matchSupportedLocale(tag: unknown): LocaleCode | null {
  if (typeof tag !== 'string') return null;
  const cleaned = tag.trim().replace(/_/g, '-').toLowerCase();
  if (!cleaned) return null;
  const exact = SUPPORTED_BY_LOWER.get(cleaned);
  if (exact) return exact.code;
  const base = cleaned.split('-')[0];
  const byBase = SUPPORTED_BY_LOWER.get(base);
  if (byBase) return byBase.code;
  for (const entry of SUPPORTED_LOCALES) {
    if (entry.code.toLowerCase().startsWith(`${base}-`)) return entry.code;
  }
  return null;
}

/** Normalize any stored/requested language tag to a supported locale code. */
export function normalizeLocale(value: unknown, fallback: LocaleCode = DEFAULT_LOCALE): LocaleCode {
  return matchSupportedLocale(value) ?? fallback;
}

/** Pick the first supported locale from an ordered list of preferred browser/OS tags. */
export function detectPreferredLocale(
  preferred: readonly string[],
  fallback: LocaleCode = DEFAULT_LOCALE,
): LocaleCode {
  for (const tag of preferred) {
    const matched = matchSupportedLocale(tag);
    if (matched) return matched;
  }
  return fallback;
}

export function getLocaleMeta(lang: unknown): (typeof SUPPORTED_LOCALES)[number] {
  const code = normalizeLocale(lang);
  return SUPPORTED_BY_LOWER.get(code) ?? SUPPORTED_LOCALES[0];
}

/** Read a locale-keyed value with canonical fallback to English (`en`). */
export function pickLocale<T>(map: LocaleMap<T>, lang: unknown): T {
  const code = normalizeLocale(lang);
  const direct = map[code];
  return direct !== undefined ? direct : map.en;
}
