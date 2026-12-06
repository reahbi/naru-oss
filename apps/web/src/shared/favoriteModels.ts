import { useSyncExternalStore } from 'react';

import { readUserPreference, subscribeToUserPreferences, writeUserPreference } from '@/shared/userSettings';

/**
 * naru (2026-12-03): the models the user starred as "자주 찾는 모델", per
 * provider, in the order they were starred. Kept with the user's other
 * settings so every computer's screen (and the phone app) lists the same ones
 * at the top of the model picker.
 */
export type FavoriteModels = Record<string, string[]>;

const EMPTY: FavoriteModels = {};

function normalize(value: unknown): FavoriteModels {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return EMPTY;
  const result: FavoriteModels = {};
  for (const [provider, models] of Object.entries(value as Record<string, unknown>)) {
    if (!Array.isArray(models)) continue;
    const kept = [...new Set(models.filter((model): model is string => typeof model === 'string' && model.length > 0))];
    if (kept.length > 0) result[provider] = kept;
  }
  return result;
}

// Cached on the raw preference value so useSyncExternalStore sees a stable
// snapshot until the preference itself changes.
let cachedRaw: unknown;
let cachedValue: FavoriteModels = EMPTY;

export function readFavoriteModels(): FavoriteModels {
  const raw = readUserPreference<unknown>('favoriteModels', EMPTY);
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    cachedValue = normalize(raw);
  }
  return cachedValue;
}

export function isFavoriteModel(favorites: FavoriteModels, provider: string, model: string): boolean {
  return favorites[provider]?.includes(model) ?? false;
}

/** Stars or unstars one model; a newly starred model goes to the end of its provider's list. */
export function toggleFavoriteModel(provider: string, model: string): void {
  const current = readFavoriteModels();
  const list = current[provider] ?? [];
  const nextList = list.includes(model) ? list.filter((entry) => entry !== model) : [...list, model];
  const next: FavoriteModels = { ...current };
  if (nextList.length > 0) {
    next[provider] = nextList;
  } else {
    delete next[provider];
  }
  writeUserPreference('favoriteModels', next);
}

/** The starred models, re-rendering when they change here or on another screen. */
export function useFavoriteModels(): FavoriteModels {
  return useSyncExternalStore(subscribeToUserPreferences, readFavoriteModels, readFavoriteModels);
}
