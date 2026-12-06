import os from 'node:os';

import { query } from '@anthropic-ai/claude-agent-sdk';

import { resolveClaudeCodeExecutablePath } from '@/shared/claude-cli-path.js';

import { SUMMARY_SCHEMA, SUMMARY_SYSTEM_PROMPT } from './summarizer.prompt.js';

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
const TIMEOUT_MS = 120_000;

export type SummaryRoute = 'subscription' | 'kiro' | 'gemini';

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
  kiroEnv?: () => NodeJS.ProcessEnv | null;
  /** Effective auxiliary provider ('claude' | 'gemini'). Defaults to 'claude'. */
  provider?: () => 'claude' | 'gemini';
  /** Raw auxProvider mode ('auto' | 'claude' | 'gemini'). Defaults to 'auto'. */
  auxMode?: () => 'auto' | 'claude' | 'gemini';
  /** Gemini runner (shared background resident brain or test stub). */
  geminiRun?: GeminiSummaryRunner;
};

/** Builds a strict JSON-only system prompt with the target JSON Schema for Gemini. */
export function buildGeminiSummarySystem(system: string, schema: Record<string, unknown>): string {
  return `${system}

[출력 형식 — 반드시 준수]
- 반드시 아래 JSON Schema에 맞는 JSON 객체 하나만 출력한다.
- 코드펜스(\`\`\`), 설명 문장, 마크다운, 앞뒤 텍스트를 절대 붙이지 않는다.
- 도구를 호출하지 않는다. 주어진 입력만으로 답한다.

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
): Promise<SummaryModelResult> {
  const model = process.env.FLOW_SUMMARY_GEMINI_MODEL?.trim() || FLOW_SUMMARY_GEMINI_MODEL;
  const baseSystem = job?.system ?? SUMMARY_SYSTEM_PROMPT;
  const schema = job?.schema ?? (SUMMARY_SCHEMA as unknown as Record<string, unknown>);
  const system = buildGeminiSummarySystem(baseSystem, schema);

  let lastRes = await runner({ system, prompt, model, timeoutMs: TIMEOUT_MS });
  let parsed = extractJsonFromModelText(lastRes.text);
  if (!parsed) {
    // One defensive retry with stricter formatting reminder when JSON parsing fails.
    const retryPrompt = `${prompt}\n\n[주의] 반드시 설명이나 코드펜스 없이 JSON Schema에 맞는 순수 JSON 객체({ ... }) 하나만 출력해라.`;
    lastRes = await runner({ system, prompt: retryPrompt, model, timeoutMs: TIMEOUT_MS });
    parsed = extractJsonFromModelText(lastRes.text);
  }
  if (!parsed) {
    throw new Error('gemini summary returned unparseable JSON');
  }
  return {
    output: parsed,
    usage: {
      ms: Date.now() - startedAt,
      inputTokens: lastRes.usage?.input ?? 0,
      outputTokens: lastRes.usage?.output ?? 0,
      cacheReadTokens: lastRes.usage?.cacheRead ?? 0,
      costUsd: 0,
      route: 'gemini',
    },
  };
}

/**
 * Builds the model call. Accepts either a legacy `kiroEnv` function or a
 * `SummaryModelOptions` object enabling Gemini fallback/selection.
 */
export function createSummaryModel(
  kiroEnvOrOptions: (() => NodeJS.ProcessEnv | null) | SummaryModelOptions = () => null,
): SummaryModel {
  const opts: SummaryModelOptions = typeof kiroEnvOrOptions === 'function'
    ? { kiroEnv: kiroEnvOrOptions }
    : kiroEnvOrOptions;
  const kiroEnv = opts.kiroEnv ?? (() => null);

  return async (prompt, route, job) => {
    const startedAt = Date.now();
    const effectiveProvider = opts.provider?.() ?? 'claude';
    const auxMode = opts.auxMode?.() ?? 'auto';
    const keepKiroInAuto = route === 'kiro' && auxMode === 'auto' && kiroEnv() !== null;
    const useGemini = route === 'gemini' || (effectiveProvider === 'gemini' && !keepKiroInAuto);

    if (useGemini) {
      if (!opts.geminiRun) throw new Error('Gemini summary runner is not configured');
      return runGeminiSummary(opts.geminiRun, prompt, job, startedAt);
    }

    const env = route === 'kiro' ? kiroEnv() : { ...process.env };
    if (!env) throw new Error('the Kiro gateway is not configured');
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
          systemPrompt: job?.system ?? SUMMARY_SYSTEM_PROMPT,
          outputFormat: { type: 'json_schema', schema: job?.schema ?? (SUMMARY_SCHEMA as unknown as Record<string, unknown>) },
          abortController: abort,
          ...(executable ? { pathToClaudeCodeExecutable: executable } : {}),
        },
      });
      for await (const message of run) {
        if (message.type !== 'result') continue;
        const result = message as unknown as {
          subtype: string;
          structured_output?: unknown;
          total_cost_usd?: number;
          modelUsage?: Record<string, { inputTokens?: number; outputTokens?: number; cacheReadInputTokens?: number }>;
          errors?: string[];
        };
        if (result.subtype !== 'success') {
          throw new Error(`summary call ended with ${result.subtype}${result.errors?.length ? `: ${result.errors.join('; ')}` : ''}`);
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
  };
}
