import os from 'node:os';

import { query } from '@anthropic-ai/claude-agent-sdk';

import { GATEWAY_ROUTE } from '@/modules/providers/list/claude/claude-gateway.js';
import { resolveOwnerLanguage } from '@/modules/user/user-language.js';
import { resolveClaudeCodeExecutablePath } from '@/shared/claude-cli-path.js';

import { summaryLanguage } from './summary-language.js';
import { SUMMARY_SCHEMA, summarySystemPrompt } from './summarizer.prompt.js';

/**
 * naru (M10, docs/specs/flow.md §6.3): one summary call, outside any
 * conversation. Same path as the plan-usage probe: the subscription login,
 * no settings, nothing persisted, a temporary working folder, no tools and a
 * short system prompt of its own (not Claude Code's).
 *
 * Measured 2026-11-02 on a 6-turn input (2,238 characters): ~9 s and
 * US$0.0013 with `effort: 'low'`; the default effort thought for ~2,000
 * tokens and took 11–16 s at US$0.0018–0.0022. `thinking: disabled` alone did
 * not stop it.
 *
 * Multi-AI (2026-12-03): when `auxProvider` resolves to `'gemini'` (explicitly
 * or via `'auto'` when Claude is unavailable), runs through Gemini (`agy acp`,
 * default `gemini-4-neon-low`, overridable with `FLOW_SUMMARY_GEMINI_MODEL`)
 * with strict JSON schema prompting and defensive JSON extraction.
 */

export const SUMMARY_MODEL = 'claude-haiku-5-5';
export const FLOW_SUMMARY_GEMINI_MODEL = 'gemini-4-neon-low';
/** Codex for summaries (handoff-summary.md §5): the light model every plan has. `FLOW_SUMMARY_CODEX_MODEL` overrides. */
export const FLOW_SUMMARY_CODEX_MODEL = 'gpt-6-luna';
const TIMEOUT_MS = 120_000;

/** `subscription` · gateway are Claude; `gemini` · `codex` the other AIs. Only the first three are a setting; `codex` is a run's route. */
export type SummaryRoute = 'subscription' | typeof GATEWAY_ROUTE | 'gemini' | 'codex';

export type SummaryUsage = {
  ms: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  costUsd: number;
  route: SummaryRoute;
};

export type SummaryModelResult = { output: unknown; usage: SummaryUsage };

/** What to ask: the system prompt and the JSON schema of the answer. Defaults to the turn summary. */
export type ModelJob = { system: string; schema: Record<string, unknown> };

export type SummaryModel = (prompt: string, route: SummaryRoute, job?: ModelJob) => Promise<SummaryModelResult>;

export type GeminiSummaryRunner = (input: {
  system: string;
  prompt: string;
  model: string;
  timeoutMs: number;
}) => Promise<{
  text: string;
  usage?: { input?: number; output?: number; cacheRead?: number } | null;
}>;

export type SummaryModelOptions = {
  /** The run env for the gateway route, or null when this computer has no gateway. */
  gatewayEnv?: () => NodeJS.ProcessEnv | null;
  /** Effective auxiliary provider. Defaults to 'claude'. Asked again after a failure (the failed AI may be set aside). */
  provider?: () => 'claude' | 'gemini' | 'codex';
  /** Raw auxProvider mode. Defaults to 'auto'. */
  auxMode?: () => 'auto' | 'claude' | 'gemini' | 'codex';
  /** Gemini runner (shared background resident brain or test stub). */
  geminiRun?: GeminiSummaryRunner;
  /** Codex runner (a one-off `codex exec`, or test stub). Same shape as the Gemini one. */
  codexRun?: GeminiSummaryRunner;
  /** Records how each AI did (aux-health); tests leave it out. */
  health?: { failure(provider: string, error: unknown): void; success(provider: string): void };
  /** The language the default prompt and the format reminders are written in. Defaults to the owner's. */
  language?: () => unknown;
};

/** Builds a strict JSON-only system prompt with the target JSON Schema for Gemini. */
export function buildGeminiSummarySystem(system: string, schema: Record<string, unknown>, lang: unknown): string {
  return `${system}

${summaryLanguage(lang).jsonOnly}

JSON Schema:
${JSON.stringify(schema)}`;
}

/** Finds the first balanced `{ ... }` JSON object slice in text, respecting strings and escapes. */
function findBalancedJsonObject(text: string): string | null {
  const start = text.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

function tryParseJsonObject(candidate: string): Record<string, unknown> | null {
  const trimmed = candidate.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    // Minor repair: trailing commas before } or ]
    try {
      const repaired = trimmed.replace(/,\s*([}\]])/g, '$1');
      const parsed = JSON.parse(repaired) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  return null;
}

/** Extracts a JSON object defensively from plain JSON, fenced code blocks, or surrounded text. */
export function extractJsonFromModelText(raw: string): Record<string, unknown> | null {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  const direct = tryParseJsonObject(text);
  if (direct) return direct;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  if (fenced?.[1]) {
    const fromFence = tryParseJsonObject(fenced[1]);
    if (fromFence) return fromFence;
  }
  const balanced = findBalancedJsonObject(text);
  if (balanced) return tryParseJsonObject(balanced);
  return null;
}

async function runGeminiSummary(
  runner: GeminiSummaryRunner,
  prompt: string,
  job: ModelJob | undefined,
  startedAt: number,
  lang: unknown,
  ai: 'gemini' | 'codex' = 'gemini',
): Promise<SummaryModelResult> {
  const model = ai === 'codex'
    ? process.env.FLOW_SUMMARY_CODEX_MODEL?.trim() || FLOW_SUMMARY_CODEX_MODEL
    : process.env.FLOW_SUMMARY_GEMINI_MODEL?.trim() || FLOW_SUMMARY_GEMINI_MODEL;
  const baseSystem = job?.system ?? summarySystemPrompt(lang);
  const schema = job?.schema ?? (SUMMARY_SCHEMA as unknown as Record<string, unknown>);
  const system = buildGeminiSummarySystem(baseSystem, schema, lang);

  let lastRes = await runner({ system, prompt, model, timeoutMs: TIMEOUT_MS });
  let parsed = extractJsonFromModelText(lastRes.text);
  if (!parsed) {
    // One defensive retry with stricter formatting reminder when JSON parsing fails.
    const retryPrompt = `${prompt}\n\n${summaryLanguage(lang).jsonRetry}`;
    lastRes = await runner({ system, prompt: retryPrompt, model, timeoutMs: TIMEOUT_MS });
    parsed = extractJsonFromModelText(lastRes.text);
  }
  if (!parsed) {
    throw new Error(`${ai} summary returned unparseable JSON`);
  }
  return {
    output: parsed,
    usage: {
      ms: Date.now() - startedAt,
      inputTokens: lastRes.usage?.input ?? 0,
      outputTokens: lastRes.usage?.output ?? 0,
      cacheReadTokens: lastRes.usage?.cacheRead ?? 0,
      costUsd: 0,
      route: ai,
    },
  };
}

/**
 * Builds the model call. Accepts either a legacy gateway-env function or a
 * `SummaryModelOptions` object enabling Gemini fallback/selection.
 */
export function createSummaryModel(
  gatewayEnvOrOptions: (() => NodeJS.ProcessEnv | null) | SummaryModelOptions = () => null,
): SummaryModel {
  const opts: SummaryModelOptions = typeof gatewayEnvOrOptions === 'function'
    ? { gatewayEnv: gatewayEnvOrOptions }
    : gatewayEnvOrOptions;
  const gatewayEnv = opts.gatewayEnv ?? (() => null);
  const language = opts.language ?? (() => resolveOwnerLanguage());

  /** Which AI runs this call: a route naming Gemini wins, a working gateway stays Claude in auto, otherwise the aux AI. */
  const pick = (route: SummaryRoute): 'claude' | 'gemini' | 'codex' => {
    if (route === 'gemini' || route === 'codex') return route;
    const auxMode = opts.auxMode?.() ?? 'auto';
    if (route === GATEWAY_ROUTE && auxMode === 'auto' && gatewayEnv() !== null) return 'claude';
    return opts.provider?.() ?? 'claude';
  };

  const runWith = async (ai: 'claude' | 'gemini' | 'codex', prompt: string, route: SummaryRoute, job: ModelJob | undefined): Promise<SummaryModelResult> => {
    const startedAt = Date.now();
    if (ai === 'gemini') {
      if (!opts.geminiRun) throw new Error('Gemini summary runner is not configured');
      return runGeminiSummary(opts.geminiRun, prompt, job, startedAt, language(), 'gemini');
    }
    if (ai === 'codex') {
      if (!opts.codexRun) throw new Error('Codex summary runner is not configured');
      return runGeminiSummary(opts.codexRun, prompt, job, startedAt, language(), 'codex');
    }
    return runClaude(prompt, route === 'gemini' || route === 'codex' ? 'subscription' : route, job, startedAt);
  };

  // handoff-summary.md §5: a failure is recorded (a plan or limit error sets that AI aside); in auto,
  // when that moves the choice to another AI, the same call runs there once.
  return async (prompt, route, job) => {
    const ai = pick(route);
    try {
      const result = await runWith(ai, prompt, route, job);
      opts.health?.success(ai);
      return result;
    } catch (error) {
      opts.health?.failure(ai, error);
      if (route === 'gemini' || route === 'codex' || (opts.auxMode?.() ?? 'auto') !== 'auto') throw error;
      const next = pick(route === GATEWAY_ROUTE ? 'subscription' : route);
      if (next === ai) throw error;
      console.warn(`[flow] summary on ${ai} failed, trying ${next}:`, error instanceof Error ? error.message : error);
      const result = await runWith(next, prompt, route, job);
      opts.health?.success(next);
      return result;
    }
  };

  async function runClaude(prompt: string, route: SummaryRoute, job: ModelJob | undefined, startedAt: number): Promise<SummaryModelResult> {
    const env = route === GATEWAY_ROUTE ? gatewayEnv() : { ...process.env };
    if (!env) throw new Error('the gateway is not configured');
    const executable = resolveClaudeCodeExecutablePath(process.env.CLAUDE_CLI_PATH);
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
    try {
      const run = query({
        prompt,
        options: {
          cwd: os.tmpdir(),
          env,
          settingSources: [],
          persistSession: false,
          tools: [],
          maxTurns: 3,
          model: SUMMARY_MODEL,
          effort: 'low',
          thinking: { type: 'disabled' },
          systemPrompt: job?.system ?? summarySystemPrompt(language()),
          outputFormat: { type: 'json_schema', schema: job?.schema ?? (SUMMARY_SCHEMA as unknown as Record<string, unknown>) },
          abortController: abort,
          ...(executable ? { pathToClaudeCodeExecutable: executable } : {}),
        },
      });
      for await (const message of run) {
        if (message.type !== 'result') continue;
        const result = message as unknown as {
          subtype: string;
          is_error?: boolean;
          result?: string;
          structured_output?: unknown;
          total_cost_usd?: number;
          modelUsage?: Record<string, { inputTokens?: number; outputTokens?: number; cacheReadInputTokens?: number }>;
          errors?: string[];
        };
        if (result.subtype !== 'success') {
          throw new Error(`summary call ended with ${result.subtype}${result.errors?.length ? `: ${result.errors.join('; ')}` : ''}`);
        }
        // A sign-in or plan failure is "success" with is_error and the notice as its result (measured 2026-12-17).
        if (result.is_error === true || result.structured_output === undefined || result.structured_output === null) {
          throw new Error(`summary call failed: ${String(result.result ?? 'no structured output').slice(0, 300)}`);
        }
        const totals = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
        for (const model of Object.values(result.modelUsage ?? {})) {
          totals.inputTokens += model.inputTokens ?? 0;
          totals.outputTokens += model.outputTokens ?? 0;
          totals.cacheReadTokens += model.cacheReadInputTokens ?? 0;
        }
        return {
          output: result.structured_output,
          usage: { ms: Date.now() - startedAt, ...totals, costUsd: result.total_cost_usd ?? 0, route },
        };
      }
      throw new Error('summary call returned no result');
    } finally {
      clearTimeout(timer);
    }
  }
}
