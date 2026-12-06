import { userDb, userPreferencesDb } from '@/modules/database/index.js';
import {
  DEFAULT_LOCALE,
  matchSupportedLocale,
  normalizeLocale,
  type LocaleCode,
} from '../../../shared/locales.js';
import { hubOrigin, readCachedPreferences, readSeparateAppPreferences } from './preferences.sync.js';

export type ResolveLanguageOptions = {
  /** Explicit override from the current request / WebSocket message, if any. */
  explicit?: unknown;
  /** Desktop app id (`X-Naru-App-Id`), when a desktop app keeps separate preferences. */
  appId?: string | null;
  /** Fallback when neither user preferences nor NARU_DEFAULT_LANGUAGE is set. */
  fallback?: LocaleCode;
  env?: NodeJS.ProcessEnv;
};

function readRawUserLanguage(userId: number | null | undefined, appId?: string | null, env?: NodeJS.ProcessEnv): unknown {
  try {
    // On a non-hub computer, the hub's last synced copy is the authority (including separate app settings).
    if (hubOrigin(env)) {
      const cached = readCachedPreferences(appId);
      if (cached && typeof cached.userLanguage === 'string' && cached.userLanguage.trim()) {
        return cached.userLanguage;
      }
    } else if (appId) {
      // On the hub, honour a desktop app that explicitly opted into separate settings.
      const separate = readSeparateAppPreferences(appId);
      if (separate && typeof separate.userLanguage === 'string' && separate.userLanguage.trim()) {
        return separate.userLanguage;
      }
    }

    const effectiveUserId = Number.isInteger(userId) && (userId as number) > 0
      ? (userId as number)
      : userDb.getFirstUser()?.id ?? null;

    if (effectiveUserId) {
      const prefs = userPreferencesDb.getPreferences(effectiveUserId);
      if (prefs && typeof prefs.userLanguage === 'string' && prefs.userLanguage.trim()) {
        return prefs.userLanguage;
      }
    }
  } catch {
    // Database may not be initialized or reachable in isolated unit tests.
  }

  return null;
}

/**
 * Single server-side source of truth for a user's active naru UI/AI/voice language.
 * Priority: explicit override -> hub/local userPreferencesDb.userLanguage -> NARU_DEFAULT_LANGUAGE -> fallback ('en').
 */
export function resolveUserLanguage(
  userId?: number | null,
  options: ResolveLanguageOptions = {},
): LocaleCode {
  const { explicit, appId, fallback = DEFAULT_LOCALE, env = process.env } = options;

  const fromExplicit = matchSupportedLocale(explicit);
  if (fromExplicit) return fromExplicit;

  const fromPrefs = matchSupportedLocale(readRawUserLanguage(userId, appId, env));
  if (fromPrefs) return fromPrefs;

  const fromEnv = matchSupportedLocale(env.NARU_DEFAULT_LANGUAGE);
  if (fromEnv) return fromEnv;

  return normalizeLocale(fallback, DEFAULT_LOCALE);
}

/** Convenience wrapper for background jobs (briefing, secretary, hub tools) without a request userId. */
export function resolveOwnerLanguage(options: Omit<ResolveLanguageOptions, 'explicit'> = {}): LocaleCode {
  return resolveUserLanguage(null, options);
}
