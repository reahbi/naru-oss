/**
 * naru: the point each AI compacts a conversation at.
 *
 * The composer's context gauge measures a session against the token count
 * where its AI will compact (summarise) the conversation, not against the
 * model's raw window: a 1M Claude window compacts at 967K, a Codex window at
 * 90% of itself or the configured limit, whichever is lower. Showing the raw
 * window made the gauge read "room left" past the point the session would
 * actually be cut down.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import TOML from '@iarna/toml';

import { codexHome } from '@/modules/providers/list/codex/codex-home.js';
import { splitAgyModelEffort } from '@/modules/providers/list/gemini/gemini-models.provider.js';
import type { AnyRecord } from '@/shared/types.js';

/**
 * Room Claude Code keeps free below the window: up to 20K for the summary's
 * own output plus a 13K buffer. Measured with `get_context_usage` on
 * 2026-12-06 (CLI 0.3.321): a 1M window answered `autoCompactThreshold` 967K
 * and an `autocompact_buffer` row of 33K.
 */
export const CLAUDE_AUTOCOMPACT_BUFFER_TOKENS = 33_000;
const CLAUDE_SUMMARY_OUTPUT_TOKENS = 20_000;

function positive(value: unknown): number | null {
  const parsed = typeof value === 'string' ? Number.parseInt(value, 10) : Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function envFlag(value: string | undefined): boolean {
  return Boolean(value) && !['0', 'false', 'no', 'off'].includes(String(value).trim().toLowerCase());
}

/**
 * Where Claude Code compacts a session with the given window, as far as the
 * server's environment tells. A running session answers this exactly
 * (`getContextUsage().autoCompactThreshold`, which also sees settings and
 * `/autocompact`); this is the stand-in until it has, and after a restart.
 */
export function claudeAutoCompactThreshold(contextWindow: number, env: NodeJS.ProcessEnv = process.env): number {
  if (!(contextWindow > 0)) return contextWindow;
  if (envFlag(env.DISABLE_AUTO_COMPACT) || envFlag(env.DISABLE_COMPACT)) return contextWindow;
  const window = Math.min(contextWindow, positive(env.CLAUDE_CODE_AUTO_COMPACT_WINDOW) ?? contextWindow);
  if (window <= CLAUDE_AUTOCOMPACT_BUFFER_TOKENS * 2) return window;
  let threshold = window - CLAUDE_AUTOCOMPACT_BUFFER_TOKENS;
  const pct = Number(env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE);
  if (Number.isFinite(pct) && pct > 0 && pct <= 100) {
    threshold = Math.min(threshold, Math.floor((window - CLAUDE_SUMMARY_OUTPUT_TOKENS) * (pct / 100)));
  }
  return threshold;
}

/**
 * A Claude session's window guessed from its model id, for when no turn has
 * reported one since the server started. A `[1m]` variant is 1M, and so is
 * every Claude 5 model: `result.modelUsage[...].contextWindow` read 1,000,000
 * for Haiku, Sonnet and Opus 5.5 on 2026-12-06, and the bare aliases resolve
 * to those. Anything else stays unknown (the CONTEXT_WINDOW fallback).
 */
export function claudeContextWindowFromModel(model: string | null | undefined): number | undefined {
  const id = String(model ?? '').trim().toLowerCase();
  if (!id) return undefined;
  if (id.includes('[1m]')) return 1_000_000;
  if (/^(opus|sonnet|haiku|fable)$/.test(id) || /^claude-(opus|sonnet|haiku|fable)-5(\b|-)/.test(id)) {
    return 1_000_000;
  }
  return undefined;
}

type CachedFile<T> = { mtimeMs: number; value: T };
const fileCache = new Map<string, CachedFile<unknown>>();

/** Parses a small config file once per change; a missing or broken file is null. */
function readCached<T>(filePath: string, parse: (text: string) => T): T | null {
  try {
    const { mtimeMs } = fs.statSync(filePath);
    const cached = fileCache.get(filePath) as CachedFile<T> | undefined;
    if (cached && cached.mtimeMs === mtimeMs) return cached.value;
    const value = parse(fs.readFileSync(filePath, 'utf8'));
    fileCache.set(filePath, { mtimeMs, value });
    return value;
  } catch {
    return null;
  }
}

/** `config.toml`, with the active `profile`'s values laid over the top level, as Codex reads it. */
function codexConfig(env: NodeJS.ProcessEnv): AnyRecord {
  const config = readCached(path.join(codexHome(env), 'config.toml'), (text) => TOML.parse(text) as AnyRecord) ?? {};
  const profileName = typeof config.profile === 'string' ? config.profile : null;
  const profile = profileName && config.profiles && typeof config.profiles === 'object'
    ? (config.profiles as AnyRecord)[profileName]
    : null;
  return profile && typeof profile === 'object' ? { ...config, ...(profile as AnyRecord) } : config;
}

/** The model's entry in Codex's own model catalog cache, when it has one. */
function codexCatalogModel(model: string | null | undefined, env: NodeJS.ProcessEnv): AnyRecord | null {
  if (!model) return null;
  const catalog = readCached(path.join(codexHome(env), 'models_cache.json'), (text) => JSON.parse(text) as AnyRecord);
  const models = Array.isArray(catalog?.models) ? catalog.models as AnyRecord[] : [];
  return models.find((entry) => entry?.slug === model) ?? null;
}

/**
 * Where Codex compacts a session, following `ModelInfo::auto_compact_token_limit`
 * (codex-rs/protocol/src/openai_models.rs): the configured or catalog limit,
 * never above 90% of the model's resolved window.
 *
 * `reportedWindow` is the `model_context_window` Codex streams, which is the
 * resolved window less its reserved headroom (`effective_context_window_percent`,
 * 95 by default), so the resolved window is worked back from it when given.
 * Returns the reported window unchanged when nothing better is known.
 */
export function codexAutoCompactLimit(
  model: string | null | undefined,
  reportedWindow: number | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
  override: number | null | undefined = getAutoCompactOverride('codex', model),
): number {
  const config = codexConfig(env);
  const entry = codexCatalogModel(model, env);
  const pct = positive(entry?.effective_context_window_percent) ?? 95;
  const configuredWindow = positive(config.model_context_window);
  const catalogMax = positive(entry?.max_context_window);
  const reported = positive(reportedWindow);
  const resolvedWindow = reported
    ? Math.round((reported * 100) / pct)
    : configuredWindow
      ? Math.min(configuredWindow, catalogMax ?? configuredWindow)
      : positive(entry?.context_window) ?? catalogMax;
  if (!resolvedWindow) return reported ?? 0;
  const windowLimit = Math.floor((resolvedWindow * 9) / 10);
  // naru: the user's pick from the meter's panel goes to Codex as this same setting.
  const configuredLimit = positive(override)
    ?? positive(config.model_auto_compact_token_limit)
    ?? positive(entry?.auto_compact_token_limit);
  return configuredLimit ? Math.min(configuredLimit, windowLimit) : windowLimit;
}

/**
 * `agy` silently clamps `AGY_CLI_AUTO_COMPACT_OVERRIDE` at 75% of the model
 * window (e.g. 786,432 on a 1,048,576 window) in both `agy -p` and `agy acp`
 * (measured on agy 1.6.1, google-antigravity/antigravity-cli#2028).
 */
export const AGY_MAX_AUTO_COMPACT_RATIO = 0.75;

/**
 * Where Antigravity CLI (`agy`) compacts, when `AGY_CLI_AUTO_COMPACT_OVERRIDE`
 * says (a token count, `800K` / `0.5M`, or `80%` of the window, clamped at 75%
 * of the window as agy enforces). Without it agy compacts at its server
 * default (~512K on 1M models).
 */
export function agyAutoCompactLimit(
  contextWindow: number,
  env: NodeJS.ProcessEnv = process.env,
): { limit: number; known: boolean } {
  const raw = String(env.AGY_CLI_AUTO_COMPACT_OVERRIDE ?? '').trim();
  const match = /^(\d+(?:\.\d+)?)\s*(%|k|m)?$/i.exec(raw);
  if (!match || !(contextWindow > 0)) return { limit: contextWindow, known: false };
  const amount = Number(match[1]);
  const unit = (match[2] ?? '').toLowerCase();
  const tokens = unit === '%'
    ? (contextWindow * amount) / 100
    : amount * (unit === 'm' ? 1_000_000 : unit === 'k' ? 1_000 : 1);
  const cap = Math.floor(contextWindow * AGY_MAX_AUTO_COMPACT_RATIO);
  const limit = Math.floor(Math.min(tokens, cap));
  return limit > 0 ? { limit, known: true } : { limit: contextWindow, known: false };
}

/**
 * Where `agy acp` compacts when no override is set: the server default
 * (measured 512,000 on Gemini 4 Neon / Carbon). `agy 1.6.0+` honours
 * `AGY_CLI_AUTO_COMPACT_OVERRIDE` in `agy acp` up to 75% of the window
 * (measured on agy 1.6.1 on 2026-12-22: 200K -> 200,000; 950K -> 786,432).
 * When no override is set, this default is an estimate.
 */
export const AGY_ACP_DEFAULT_COMPACT_TOKENS = 512_000;

/** The gauge's limit for an agy session: the server default, never above the window. */
export function agyAcpAutoCompactAt(contextWindow: number): number {
  return contextWindow > 0 ? Math.min(AGY_ACP_DEFAULT_COMPACT_TOKENS, contextWindow) : 0;
}

/** Test hook: forget parsed config files and the loaded overrides. */
export function resetAutoCompactLimitCache(): void {
  fileCache.clear();
  overrides = null;
}

/*
 * naru (2026-12-07): the compaction point the user picked per AI and model,
 * from the context meter's panel. The screen keeps the pick with the user's
 * settings and sends it with each turn (`autoCompactAt`); the computer that
 * runs the turn keeps the last one here, beside its database, so a turn sent
 * from the phone or started by the server compacts at the same point.
 */

/** The AIs whose compaction point naru can move, and how. */
export const AUTO_COMPACT_ADJUSTABLE_PROVIDERS = ['claude', 'codex', 'gemini'] as const;
export type AutoCompactProvider = typeof AUTO_COMPACT_ADJUSTABLE_PROVIDERS[number];

/** Claude Code takes a window of 100K to 1M (`autoCompactWindow`); it compacts 33K below it. */
export const CLAUDE_AUTOCOMPACT_WINDOW_MIN = 100_000;
export const CLAUDE_AUTOCOMPACT_WINDOW_MAX = 1_000_000;

const OVERRIDES_FILE = 'autocompact-overrides.json';
let overrides: Map<string, number> | null = null;

function overridesPath(env: NodeJS.ProcessEnv = process.env): string {
  const databasePath = env.DATABASE_PATH || path.join(os.homedir(), '.cloudcli', 'auth.db');
  return path.join(path.dirname(databasePath), OVERRIDES_FILE);
}

function overrideKey(provider: string, model: string | null | undefined): string | null {
  const id = String(model ?? '').trim();
  return id && (AUTO_COMPACT_ADJUSTABLE_PROVIDERS as readonly string[]).includes(provider) ? `${provider}:${id}` : null;
}

function loadOverrides(): Map<string, number> {
  if (overrides) return overrides;
  overrides = new Map();
  try {
    const stored = JSON.parse(fs.readFileSync(overridesPath(), 'utf8')) as AnyRecord;
    for (const [key, value] of Object.entries(stored?.overrides ?? {})) {
      const tokens = positive(value);
      if (tokens) overrides.set(key, tokens);
    }
  } catch {
    // No file yet: every AI compacts where it would on its own.
  }
  return overrides;
}

/** The compaction point (tokens) the user picked for this AI and model, if any. */
export function getAutoCompactOverride(provider: string, model: string | null | undefined): number | undefined {
  const key = overrideKey(provider, model);
  if (!key) return undefined;
  const map = loadOverrides();
  const direct = map.get(key);
  if (direct !== undefined) return direct;
  // agy transcript rows record effort-suffixed model ids (`gemini-4-neon-high`),
  // while the composer stores overrides under the base model (`gemini-4-neon`).
  if (provider === 'gemini' && typeof model === 'string') {
    const split = splitAgyModelEffort(model);
    if (split) {
      const baseKey = overrideKey(provider, split.base);
      if (baseKey) return map.get(baseKey);
    }
  }
  return undefined;
}

/** Keeps (or, with null or 0, forgets) the user's pick. Returns whether anything changed. */
export function setAutoCompactOverride(provider: string, model: string | null | undefined, tokens: number | null): boolean {
  const key = overrideKey(provider, model);
  if (!key) return false;
  const map = loadOverrides();
  const value = positive(tokens);
  if ((map.get(key) ?? null) === (value ?? null)) return false;
  if (value) map.set(key, value);
  else map.delete(key);
  try {
    const filePath = overridesPath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify({ overrides: Object.fromEntries(map) }, null, 2));
  } catch {
    // Memory still has it until the server restarts.
  }
  return true;
}

/**
 * Records the pick a turn carries: `autoCompactAt` is a token count, or 0 for
 * "the AI's own default". A turn without the field (the phone, a scheduled
 * run) leaves the kept pick alone.
 */
export function recordAutoCompactOverrideFromTurn(provider: string, options: AnyRecord | null | undefined): void {
  if (!options || !('autoCompactAt' in options)) return;
  const raw = Number(options.autoCompactAt);
  if (!Number.isFinite(raw) || raw < 0) return;
  setAutoCompactOverride(provider, typeof options.model === 'string' ? options.model : null, raw > 0 ? Math.round(raw) : null);
}

/** The `CLAUDE_CODE_AUTO_COMPACT_WINDOW` that makes Claude Code compact at `threshold`. */
export function claudeAutoCompactWindowFor(threshold: number): number {
  return Math.max(
    CLAUDE_AUTOCOMPACT_WINDOW_MIN,
    Math.min(CLAUDE_AUTOCOMPACT_WINDOW_MAX, Math.round(threshold) + CLAUDE_AUTOCOMPACT_BUFFER_TOKENS),
  );
}

/** The env an agy run (and its meter) reads, with the user's pick for this model laid over it. */
export function withAgyAutoCompactOverride(
  model: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const override = getAutoCompactOverride('gemini', model);
  return override ? { ...env, AGY_CLI_AUTO_COMPACT_OVERRIDE: String(override) } : env;
}

/**
 * Sets the run env so Claude Code compacts at the user's pick for this model.
 * A gateway run already carries a window kept under the gateway's request limit:
 * the pick may lower it, never raise it past that.
 */
export function applyClaudeAutoCompactOverride(model: string | null | undefined, env: Record<string, string | undefined>): void {
  const override = getAutoCompactOverride('claude', model);
  if (!override) return;
  const wanted = claudeAutoCompactWindowFor(override);
  const existing = positive(env.CLAUDE_CODE_AUTO_COMPACT_WINDOW);
  env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = String(existing && env.ANTHROPIC_BASE_URL ? Math.min(existing, wanted) : wanted);
}
