import { createRequire } from 'node:module';
import {
  DEFAULT_LOCALE,
  normalizeLocale,
  type LocaleCode,
  type LocaleMap,
} from '../../../shared/locales.js';

const require = createRequire(import.meta.url);
const en = require('./en.json') as Record<string, string>;
const ko = require('./ko.json') as Record<string, string>;

/**
 * Extensible server message dictionary (`en` canonical base + per-locale packs).
 * Adding a future language only requires registering it in `shared/locales.ts`
 * and adding its JSON file here.
 */
export const SERVER_MESSAGES: LocaleMap<Record<string, string>> = {
  en,
  ko,
};

export function tr(
  lang: unknown,
  key: string,
  vars?: Record<string, string | number | null | undefined>,
): string {
  const code: LocaleCode = normalizeLocale(lang, DEFAULT_LOCALE);
  const template = SERVER_MESSAGES[code]?.[key] ?? SERVER_MESSAGES[DEFAULT_LOCALE]?.[key] ?? key;
  if (!vars) return template;
  return template.replace(/\{\{(\w+)\}\}/g, (_, name: string) => {
    const value = vars[name];
    return value === undefined || value === null ? '' : String(value);
  });
}
