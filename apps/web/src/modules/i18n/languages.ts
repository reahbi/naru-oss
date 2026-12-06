/**
 * Supported Languages Configuration
 *
 * Derived from `@shared/locales` so web UI, server, AI kit, Electron, voice
 * and deck share one canonical language registry (docs/specs/i18n.md).
 */

import { SUPPORTED_LOCALES, matchSupportedLocale } from '@shared/locales';

export type Language = {
  value: string;
  label: string;
  nativeName: string;
};

export const languages: Language[] = SUPPORTED_LOCALES.map((entry) => ({
  value: entry.code,
  label: entry.label,
  nativeName: entry.nativeName,
}));

/** Get language object by value, or undefined when it is not supported. */
export const getLanguage = (value: string): Language | undefined => {
  const code = matchSupportedLocale(value);
  return code ? languages.find((lang) => lang.value === code) : undefined;
};

/** Get all supported language codes. */
export const getLanguageValues = (): string[] => {
  return languages.map((lang) => lang.value);
};

/** Check whether a language code is supported. */
export const isLanguageSupported = (value: string): boolean => {
  return matchSupportedLocale(value) !== null;
};
