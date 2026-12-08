import { useSyncExternalStore } from 'react';

import { readUserPreference, subscribeToUserPreferences, writeUserPreference } from '@/shared/userSettings';

/**
 * naru (2026-12-07): where the user set each AI model to compact (summarise) a
 * conversation, in tokens, picked in the context meter's panel. Kept with the
 * user's other settings so every screen shows the same point, and sent with
 * each turn (`autoCompactAt`) so the computer running it compacts there:
 * Claude through its compaction window, Codex through
 * `model_auto_compact_token_limit`. Keyed `provider:model`.
 *
 * Not Gemini: `agy acp`, which naru runs, ignores AGY_CLI_AUTO_COMPACT_OVERRIDE
 * and compacts near 512K (google-antigravity/antigravity-cli#1812, open on
 * 2026-12-07). The server still passes a pick on, so adding 'gemini' here is
 * all it takes once agy honours it.
 */
export type AutoCompactOverrides = Record<string, number>;

/** The AIs whose compaction point can be moved. */
export const AUTO_COMPACT_ADJUSTABLE = ['claude', 'codex'] as const;

const EMPTY: AutoCompactOverrides = {};

export function autoCompactKey(provider: string, model: string | null | undefined): string | null {
  const id = String(model ?? '').trim();
  return id ? `${provider}:${id}` : null;
}

export function canAdjustAutoCompact(provider: string | null | undefined): boolean {
  return (AUTO_COMPACT_ADJUSTABLE as readonly string[]).includes(String(provider ?? ''));
}

function normalize(value: unknown): AutoCompactOverrides {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return EMPTY;
  const result: AutoCompactOverrides = {};
  for (const [key, tokens] of Object.entries(value as Record<string, unknown>)) {
    const parsed = Number(tokens);
    if (key.includes(':') && Number.isFinite(parsed) && parsed > 0) result[key] = Math.round(parsed);
  }
  return result;
}

let cachedRaw: unknown;
let cachedValue: AutoCompactOverrides = EMPTY;

export function readAutoCompactOverrides(): AutoCompactOverrides {
  const raw = readUserPreference<unknown>('autoCompactOverrides', EMPTY);
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    cachedValue = normalize(raw);
  }
  return cachedValue;
}

/** The picked point for this AI and model, or null for the AI's own default. */
export function readAutoCompactOverride(provider: string, model: string | null | undefined): number | null {
  if (!canAdjustAutoCompact(provider)) return null;
  const key = autoCompactKey(provider, model);
  return key ? readAutoCompactOverrides()[key] ?? null : null;
}

/** Sets the point (tokens), or with null goes back to the AI's own default. */
export function writeAutoCompactOverride(provider: string, model: string | null | undefined, tokens: number | null): void {
  const key = autoCompactKey(provider, model);
  if (!key || !canAdjustAutoCompact(provider)) return;
  const next: AutoCompactOverrides = { ...readAutoCompactOverrides() };
  if (tokens && tokens > 0) next[key] = Math.round(tokens);
  else delete next[key];
  writeUserPreference('autoCompactOverrides', next);
}

/**
 * What a turn carries: the picked point, or 0 ("the AI's default") so a pick
 * the user cleared is cleared on the computer too. Undefined for an AI that
 * cannot be adjusted, so nothing is sent.
 */
export function autoCompactSendOption(provider: string, model: string | null | undefined): number | undefined {
  if (!canAdjustAutoCompact(provider) || !autoCompactKey(provider, model)) return undefined;
  return readAutoCompactOverride(provider, model) ?? 0;
}

/** The picks, re-rendering when they change here or on another screen. */
export function useAutoCompactOverrides(): AutoCompactOverrides {
  return useSyncExternalStore(subscribeToUserPreferences, readAutoCompactOverrides, readAutoCompactOverrides);
}
