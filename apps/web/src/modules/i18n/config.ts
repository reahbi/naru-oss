/**
 * i18n Configuration
 *
 * Configures i18next for internationalization support.
 * Features:
 * - Lazy-loading of translation namespaces
 * - Language detection from localStorage
 * - Fallback to English for missing translations
 * - Development mode warnings for missing keys
 */

import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';

// Import translation resources
import enCommon from '@/modules/i18n/locales/en/common.json';
import enSettings from '@/modules/i18n/locales/en/settings.json';
import enAuth from '@/modules/i18n/locales/en/auth.json';
import enSidebar from '@/modules/i18n/locales/en/sidebar.json';
import enChat from '@/modules/i18n/locales/en/chat.json';
import enCodeEditor from '@/modules/i18n/locales/en/codeEditor.json';
// oxlint-disable-next-line importx/order
import enTasks from '@/modules/i18n/locales/en/tasks.json';
// oxlint-disable-next-line importx/order
import enGit from '@/modules/i18n/locales/en/git.json';



import koCommon from '@/modules/i18n/locales/ko/common.json';
import koSettings from '@/modules/i18n/locales/ko/settings.json';
import koAuth from '@/modules/i18n/locales/ko/auth.json';
import koSidebar from '@/modules/i18n/locales/ko/sidebar.json';
import koChat from '@/modules/i18n/locales/ko/chat.json';
import koCodeEditor from '@/modules/i18n/locales/ko/codeEditor.json';
// oxlint-disable-next-line importx/order
import koTasks from '@/modules/i18n/locales/ko/tasks.json';
import koGit from '@/modules/i18n/locales/ko/git.json';










// Import supported languages configuration
import { languages } from '@/modules/i18n/languages';
import { DEFAULT_LOCALE, detectPreferredLocale, getLocaleMeta, normalizeLocale } from '@shared/locales';
import {
  readUserPreference,
  subscribeToUserPreferences,
  writeUserPreference,
} from '@/shared/userSettings';

const syncDocumentLanguage = (lng: string) => {
  const meta = getLocaleMeta(lng);
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = meta.htmlLang;
  }
  const desktopBridge = typeof window !== 'undefined'
    ? (window as unknown as { naruDesktop?: { setLanguage?: (code: string) => void } }).naruDesktop
    : undefined;
  try {
    desktopBridge?.setLanguage?.(meta.code);
  } catch {
    // Ignore when running outside Electron or on an older preload bridge.
  }
};

// The chosen language lives in auth.db so it follows the user between devices.
// It is read synchronously from the preference mirror because i18n has to be
// configured at module load, long before any request could resolve.
const getSavedLanguage = (): string => {
  const saved = readUserPreference<string | null>('userLanguage', null);
  // Validate that the saved language is supported (stale removed locales fall back cleanly).
  if (saved && languages.some(lang => lang.value === saved)) {
    return saved;
  }
  return firstVisitLanguage();
};

/**
 * naru (2026-12-03, docs/specs/i18n.md D1): a first visit follows the
 * browser's language when naru speaks it (e.g. Korean → `ko`), and defaults to
 * English (`en`) otherwise. Anything the user picks is stored and wins from then on.
 */
export const firstVisitLanguage = (
  preferred: readonly string[] = typeof navigator === 'undefined'
    ? []
    : (navigator.languages?.length ? navigator.languages : [navigator.language]),
): string => detectPreferredLocale(preferred, DEFAULT_LOCALE);

/**
 * naru (startup-speed S7, 2026-12-02): Korean (the default) and English (the
 * fallback) are bundled; the other 13 languages are fetched when one is chosen.
 * All 15 used to be in every first screen (~0.8 MB). i18next loads a missing
 * language before it switches to it, and React suspends meanwhile, so nothing
 * shows in English on the way.
 */
const lazyLocales = import.meta.glob(['./locales/*/*.json', '!./locales/en/*.json', '!./locales/ko/*.json']);
const lazyLocaleBackend = {
  type: 'backend' as const,
  init() {},
  read(language: string, namespace: string, callback: (error: unknown, data: unknown) => void) {
    const load = lazyLocales[`./locales/${language}/${namespace}.json`];
    if (!load) {
      callback(null, {});
      return;
    }
    load().then(
      (module) => callback(null, (module as { default?: unknown }).default ?? module),
      (error: unknown) => callback(error, null),
    );
  },
};

// Initialize i18next
i18n
  .use(lazyLocaleBackend)
  .use(initReactI18next) // Pass i18n instance to react-i18next
  .init({
    // Bundled languages are used as they are; any other is read through the backend.
    partialBundledLanguages: true,
    // Resources containing all translations
    resources: {
      en: {
        common: enCommon,
        settings: enSettings,
        auth: enAuth,
        sidebar: enSidebar,
        chat: enChat,
        codeEditor: enCodeEditor,
        tasks: enTasks,
git: enGit,
      },
      ko: {
        common: koCommon,
        settings: koSettings,
        auth: koAuth,
        sidebar: koSidebar,
        chat: koChat,
        codeEditor: koCodeEditor,
        tasks: koTasks,
        git: koGit,
      },
    },

    // Default language
    lng: getSavedLanguage(),

    // Fallback language when a translation is missing
    fallbackLng: 'en',

    // Enable debug mode in development (logs missing keys to console)
    debug: false,

    // Namespaces - load only what's needed
    ns: ['common', 'settings', 'auth', 'sidebar', 'chat', 'codeEditor', 'tasks', 'git'],
    defaultNS: 'common',

    // Key separator for nested keys (default: '.')
    keySeparator: '.',

    // Namespace separator (default: ':')
    nsSeparator: ':',

    // Save missing translations (disabled - requires manual review)
    saveMissing: false,

    // Interpolation settings
    interpolation: {
      escapeValue: false, // React already escapes values
    },

    // React-specific settings
    react: {
      useSuspense: true, // Use Suspense for lazy-loading
      bindI18n: 'languageChanged', // Re-render on language change
      bindI18nStore: false, // Don't re-render on resource changes
    },
  });

// Save language preference when it changes and mirror it to `<html lang>` + Electron.
syncDocumentLanguage(i18n.language || DEFAULT_LOCALE);
i18n.on('languageChanged', (lng: string) => {
  const normalized = normalizeLocale(lng);
  writeUserPreference('userLanguage', normalized);
  syncDocumentLanguage(normalized);
});

// A language chosen on another device arrives with the hydrated preferences,
// after i18n was already initialized with whatever the mirror held.
subscribeToUserPreferences(() => {
  const saved = readUserPreference<string | null>('userLanguage', null);
  if (saved && saved !== i18n.language && languages.some(lang => lang.value === saved)) {
    void i18n.changeLanguage(saved);
  }
});

/**
 * naru (startup-speed S7): settles once the first language is ready to use.
 * With a backend i18next may finish initializing a tick later, and a language
 * that is not bundled arrives over the network; main.tsx renders after this.
 */
export const i18nReady: Promise<void> = new Promise((resolve) => {
  if (i18n.isInitialized) {
    resolve();
    return;
  }
  i18n.on('initialized', () => resolve());
  // Never hold the app back for a translation that cannot load: it falls back to English.
  setTimeout(resolve, 5000);
});

export default i18n;
