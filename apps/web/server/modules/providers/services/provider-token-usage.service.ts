import fsSync, { type Dirent } from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';

import { codexHome } from '@/modules/providers/list/codex/codex-home.js';
import { sessionsDb } from '@/modules/database/index.js';
import type { AnyRecord } from '@/shared/types.js';
import { AppError, getOpenCodeDatabasePath } from '@/shared/utils.js';
import { gatewayContextWindow } from '@/modules/providers/list/claude/claude-gateway.js';
import {
  agyAcpAutoCompactAt,
  agyAutoCompactLimit,
  claudeAutoCompactThreshold,
  claudeContextWindowFromModel,
  codexAutoCompactLimit,
  withAgyAutoCompactOverride,
} from '@/modules/providers/services/auto-compact-limit.js';

type SessionRow = NonNullable<ReturnType<typeof sessionsDb.getSessionById>>;

type FileTail = {
  content: string;
  /** True when `content` is the whole file, not just its trailing bytes. */
  isComplete: boolean;
};

type ProviderTokenUsageServiceDependencies = {
  getSessionById: (sessionId: string) => SessionRow | null | undefined;
  getHomeDirectory: () => string;
  /** naru (codex-parity G29): Codex's `$CODEX_HOME`; when absent, derived from `getHomeDirectory` and the environment. */
  getCodexHome?: () => string;
  getOpenCodeDatabasePath: () => string;
  fileExists: (filePath: string) => boolean;
  readDirectory: (directoryPath: string) => Promise<Dirent[]>;
  readTextFile: (filePath: string) => Promise<string>;
  readTextFileTail: (filePath: string, maxBytes: number) => Promise<FileTail>;
  getClaudeContextWindow: () => string | undefined;
  getReportedClaudeContextWindow: (providerSessionId: string) => number | undefined;
  getReportedClaudeAutoCompactThreshold: (providerSessionId: string, model?: string | null) => number | undefined;
  getReportedGeminiContextWindow: (providerSessionId: string) => number | undefined;
  isProviderSessionSuperseded: (providerSessionId: string, provider: string) => boolean;
};

type TokenUsageResult = {
  used: number;
  /** The model's context window. */
  total?: number;
  /** naru: where the session's AI compacts it; the gauge's limit. Absent when the AI does not say. */
  autoCompactAt?: number;
  /** naru: the point is an estimate (agy does not say where it compacts). */
  autoCompactEstimated?: boolean;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
  cacheTokens?: number;
  breakdown: {
    input: number;
    output: number;
  };
  unsupported?: boolean;
  message?: string;
};

type OpenCodeTokenRow = {
  inputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
};

/**
 * Both JSONL usage readers below only need the newest usage row, which sits at
 * or near the end of the transcript. Reading just this much of the tail keeps
 * a session-open usage lookup O(1) in the transcript's size; the rare tail
 * with no usage row at all falls back to the full read.
 */
const TOKEN_USAGE_TAIL_BYTES = 4 * 1024 * 1024;

const defaultDependencies: ProviderTokenUsageServiceDependencies = {
  getSessionById: (sessionId) => sessionsDb.getSessionById(sessionId),
  getHomeDirectory: () => os.homedir(),
  getOpenCodeDatabasePath,
  fileExists: (filePath) => fsSync.existsSync(filePath),
  readDirectory: (directoryPath) => fsp.readdir(directoryPath, { withFileTypes: true }),
  readTextFile: (filePath) => fsp.readFile(filePath, 'utf8'),
  readTextFileTail: async (filePath, maxBytes) => {
    const handle = await fsp.open(filePath, 'r');
    try {
      const { size } = await handle.stat();
      if (size <= maxBytes) {
        return { content: await handle.readFile({ encoding: 'utf8' }), isComplete: true };
      }

      const buffer = Buffer.alloc(maxBytes);
      await handle.read(buffer, 0, maxBytes, size - maxBytes);
      const content = buffer.toString('utf8');
      // The window almost never starts on a row boundary; dropping everything
      // up to the first newline discards the partial row (and any split
      // multi-byte character with it).
      const firstNewline = content.indexOf('\n');
      return {
        content: firstNewline === -1 ? '' : content.slice(firstNewline + 1),
        isComplete: false,
      };
    } finally {
      await handle.close();
    }
  },
  getClaudeContextWindow: () => process.env.CONTEXT_WINDOW,
  getReportedClaudeContextWindow: (providerSessionId) => getReportedClaudeContextWindow(providerSessionId),
  getReportedClaudeAutoCompactThreshold: (providerSessionId, model) => getReportedClaudeAutoCompactThreshold(providerSessionId)
    ?? getClaudeModelAutoCompactThreshold(model),
  getReportedGeminiContextWindow: (providerSessionId) => getReportedGeminiContextWindow(providerSessionId),
  isProviderSessionSuperseded: (providerSessionId, provider) =>
    sessionsDb.isProviderSessionSuperseded(providerSessionId, provider),
};

/**
 * Context windows the Claude SDK reported per provider session id.
 *
 * The SDK states the real window of the model that served a turn only in the
 * turn's `result.modelUsage[model].contextWindow`; the transcript records the
 * model id at most, and an id cannot tell a 200K from a 1M variant, nor what a
 * self-hosted model behind ANTHROPIC_BASE_URL allows. Remembering the reported
 * value lets the history-derived usage show the same window the live counter
 * did. It is process memory on purpose: after a restart the counter falls back
 * to CONTEXT_WINDOW until the session's next turn reports again.
 */
const reportedClaudeContextWindows = new Map<string, number>();

/** One number per session; the cap only bounds a long-lived server's memory. */
const MAX_REPORTED_CLAUDE_CONTEXT_WINDOWS = 1000;

/**
 * Used by the Claude runtime provider to record the window the SDK reported for
 * a session's turn. Non-positive or non-numeric values are ignored so a build
 * that reports no window never overwrites one that did.
 */
export function rememberClaudeContextWindow(providerSessionId: string, contextWindow: number): void {
  if (!providerSessionId || !Number.isFinite(contextWindow) || contextWindow <= 0) {
    return;
  }

  // Re-insert so the most recently reported sessions are the last evicted.
  reportedClaudeContextWindows.delete(providerSessionId);
  reportedClaudeContextWindows.set(providerSessionId, contextWindow);
  if (reportedClaudeContextWindows.size > MAX_REPORTED_CLAUDE_CONTEXT_WINDOWS) {
    const oldestSessionId = reportedClaudeContextWindows.keys().next().value;
    if (oldestSessionId !== undefined) {
      reportedClaudeContextWindows.delete(oldestSessionId);
    }
  }
}

/**
 * Used by the Claude runtime provider (a resumed run starts from the window its
 * session last reported), the Claude history reader, and this service's usage
 * lookup. Returns undefined when no run has reported a window for the session.
 */
export function getReportedClaudeContextWindow(providerSessionId: string | null | undefined): number | undefined {
  return providerSessionId ? reportedClaudeContextWindows.get(providerSessionId) : undefined;
}

/**
 * naru: where Claude Code said it will compact each session
 * (`getContextUsage().autoCompactThreshold`), which also reflects settings,
 * `/autocompact` and per-run env the server's own estimate cannot see.
 * Process memory, like the windows above.
 */
const reportedClaudeAutoCompactThresholds = new Map<string, number>();

export function rememberClaudeAutoCompactThreshold(
  providerSessionId: string,
  threshold: number,
  model?: string | null,
): void {
  if (!Number.isFinite(threshold) || threshold <= 0) {
    return;
  }
  rememberClaudeModelAutoCompactThreshold(model, threshold);
  if (!providerSessionId) {
    return;
  }
  reportedClaudeAutoCompactThresholds.delete(providerSessionId);
  reportedClaudeAutoCompactThresholds.set(providerSessionId, threshold);
  if (reportedClaudeAutoCompactThresholds.size > MAX_REPORTED_CLAUDE_CONTEXT_WINDOWS) {
    const oldestSessionId = reportedClaudeAutoCompactThresholds.keys().next().value;
    if (oldestSessionId !== undefined) {
      reportedClaudeAutoCompactThresholds.delete(oldestSessionId);
    }
  }
}

export function getReportedClaudeAutoCompactThreshold(providerSessionId: string | null | undefined): number | undefined {
  return providerSessionId ? reportedClaudeAutoCompactThresholds.get(providerSessionId) : undefined;
}

/**
 * naru: the last threshold the CLI stated per model id naru runs it with
 * (`opus[1m]`, `haiku`…), kept in a small file beside the database so a
 * session opened right after a restart, or a new one, starts from the real
 * point. Claude Code's own per-model policy is not "window minus 33K": in
 * naru on 2026-12-06 Opus 1M, Sonnet and Haiku all answered 367K.
 */
const CLAUDE_MODEL_THRESHOLDS_FILE = 'claude-autocompact.json';
let claudeModelThresholds: Map<string, number> | null = null;

function claudeModelThresholdsPath(): string {
  const databasePath = process.env.DATABASE_PATH || path.join(os.homedir(), '.cloudcli', 'auth.db');
  return path.join(path.dirname(databasePath), CLAUDE_MODEL_THRESHOLDS_FILE);
}

function loadClaudeModelThresholds(): Map<string, number> {
  if (claudeModelThresholds) return claudeModelThresholds;
  claudeModelThresholds = new Map();
  try {
    const stored = JSON.parse(fsSync.readFileSync(claudeModelThresholdsPath(), 'utf8')) as AnyRecord;
    for (const [model, value] of Object.entries(stored?.models ?? {})) {
      const threshold = Number(value);
      if (Number.isFinite(threshold) && threshold > 0) claudeModelThresholds.set(model, threshold);
    }
  } catch {
    // No file yet, or an unreadable one: the estimate stands in until a turn ends.
  }
  return claudeModelThresholds;
}

function rememberClaudeModelAutoCompactThreshold(model: string | null | undefined, threshold: number): void {
  const key = String(model ?? '').trim();
  if (!key) return;
  const thresholds = loadClaudeModelThresholds();
  if (thresholds.get(key) === threshold) return;
  thresholds.set(key, threshold);
  try {
    const filePath = claudeModelThresholdsPath();
    fsSync.mkdirSync(path.dirname(filePath), { recursive: true });
    fsSync.writeFileSync(filePath, JSON.stringify({ models: Object.fromEntries(thresholds) }, null, 2));
  } catch {
    // Memory still has it for this run.
  }
}

export function getClaudeModelAutoCompactThreshold(model: string | null | undefined): number | undefined {
  const key = String(model ?? '').trim();
  return key ? loadClaudeModelThresholds().get(key) : undefined;
}

/**
 * Context windows Antigravity CLI (`agy acp`) reported via `usage_update.size`
 * per provider session id. Like Claude's map above, this lets both `/token-usage`
 * and history responses keep the real model window instead of dropping it or
 * guessing when a session runs a non-1M model through agy.
 */
const reportedGeminiContextWindows = new Map<string, number>();

const MAX_REPORTED_GEMINI_CONTEXT_WINDOWS = 1000;

export function rememberGeminiContextWindow(providerSessionId: string, contextWindow: number): void {
  if (!providerSessionId || !Number.isFinite(contextWindow) || contextWindow <= 0) {
    return;
  }

  reportedGeminiContextWindows.delete(providerSessionId);
  reportedGeminiContextWindows.set(providerSessionId, contextWindow);
  if (reportedGeminiContextWindows.size > MAX_REPORTED_GEMINI_CONTEXT_WINDOWS) {
    const oldestSessionId = reportedGeminiContextWindows.keys().next().value;
    if (oldestSessionId !== undefined) {
      reportedGeminiContextWindows.delete(oldestSessionId);
    }
  }
}

export function getReportedGeminiContextWindow(providerSessionId: string | null | undefined): number | undefined {
  return providerSessionId ? reportedGeminiContextWindows.get(providerSessionId) : undefined;
}

/**
 * Fallback context window for an `agy` session when no live ACP `usage_update`
 * has reported its exact window yet (for example right after a server restart).
 */
export function defaultGeminiContextWindow(model?: string | null): number {
  const normalized = typeof model === 'string' ? model.trim().toLowerCase() : '';
  if (normalized.startsWith('claude-')) {
    return 200_000;
  }
  if (normalized.startsWith('gpt-')) {
    return 128_000;
  }
  return 1_000_000;
}

export function resolveGeminiContextWindow(options: {
  providerSessionId?: string | null;
  model?: string | null;
  reportedContextWindow?: number;
} = {}): number {
  if (options.reportedContextWindow && Number.isFinite(options.reportedContextWindow) && options.reportedContextWindow > 0) {
    return options.reportedContextWindow;
  }
  const remembered = getReportedGeminiContextWindow(options.providerSessionId);
  if (remembered && Number.isFinite(remembered) && remembered > 0) {
    return remembered;
  }
  return defaultGeminiContextWindow(options.model);
}

/**
 * Reads context-window token usage from one Antigravity CLI (`agy`) transcript
 * entry (`PLANNER_RESPONSE` with top-level `input_tokens`, `cache_read_tokens`,
 * `output_tokens`) or a legacy Gemini CLI row (`entry.tokens` / `entry.stats`).
 *
 * Like Claude, `input_tokens` is the non-cached delta and `cache_read_tokens`
 * is the cached prompt prefix, so `input_tokens + cache_read_tokens` is that
 * request's full prompt size (current context occupancy).
 */
export function extractGeminiEntryTokenUsage(
  rawEntry: unknown,
  options: {
    providerSessionId?: string | null;
    model?: string | null;
    reportedContextWindow?: number;
  } = {},
): TokenUsageResult | null {
  if (!rawEntry || typeof rawEntry !== 'object') {
    return null;
  }

  const entry = rawEntry as AnyRecord;
  const nested = entry.tokens && typeof entry.tokens === 'object'
    ? (entry.tokens as AnyRecord)
    : entry.stats && typeof entry.stats === 'object'
      ? (entry.stats as AnyRecord)
      : null;
  if (!nested && typeof entry.type === 'string' && entry.type !== 'PLANNER_RESPONSE') {
    return null;
  }
  const source = nested ?? entry;

  const directInput = readUsageNumber(
    nested ? (source.input ?? source.input_tokens ?? source.inputTokens) : (source.input_tokens ?? source.inputTokens ?? source.input),
  );
  const cacheReadTokens = readUsageNumber(
    source.cache_read_tokens ?? source.cacheReadTokens ?? source.cache_read_input_tokens,
  );
  const outputTokens = readUsageNumber(
    nested ? (source.output ?? source.output_tokens ?? source.outputTokens) : (source.output_tokens ?? source.outputTokens ?? source.output),
  );
  const inputTokens = directInput + cacheReadTokens;
  const explicitTotal = readUsageNumber(
    nested ? (source.total ?? source.total_tokens ?? source.totalTokens) : (source.total_tokens ?? source.totalTokens),
  );
  const used = inputTokens > 0 ? inputTokens + outputTokens : explicitTotal;

  if (!Number.isFinite(used) || used <= 0) {
    return null;
  }

  const entryModel = typeof entry.model === 'string' && entry.model.trim()
    ? entry.model
    : options.model;
  const total = resolveGeminiContextWindow({
    providerSessionId: options.providerSessionId,
    model: entryModel,
    reportedContextWindow: options.reportedContextWindow,
  });

  return {
    used,
    total,
    ...agyAutoCompactField(total, options.model ?? entryModel),
    inputTokens,
    outputTokens,
    ...(cacheReadTokens > 0 ? { cacheReadTokens, cacheTokens: cacheReadTokens } : {}),
    breakdown: { input: inputTokens, output: outputTokens },
  };
}

/**
 * naru: where agy compacts a session naru runs (`agy acp`). Uses the user's
 * override (or `AGY_CLI_AUTO_COMPACT_OVERRIDE`, clamped at 75% of the window as
 * `agy 1.6.0+` enforces) when set; otherwise falls back to the measured server
 * default (~512K) marked as an estimate.
 */
export function agyAutoCompactField(
  contextWindow: number,
  model?: string | null,
  env: NodeJS.ProcessEnv = process.env,
): { autoCompactAt?: number; autoCompactEstimated?: boolean } {
  const resolved = agyAutoCompactLimit(contextWindow, withAgyAutoCompactOverride(model, env));
  if (resolved.known && resolved.limit > 0) {
    return { autoCompactAt: resolved.limit };
  }
  const autoCompactAt = agyAcpAutoCompactAt(contextWindow);
  return autoCompactAt > 0 ? { autoCompactAt, autoCompactEstimated: true } : {};
}

/**
 * Reads post-compaction token occupancy from an Antigravity CLI (`agy`)
 * `CHECKPOINT` entry. `input_tokens + cache_read_tokens` on a checkpoint row
 * is the pre-compaction prompt fed into the summarizer, while `output_tokens`
 * is the size of the replacement summary that stays in context until the next
 * turn reports the full rehydrated prompt.
 */
export function extractGeminiCheckpointTokenUsage(
  rawEntry: unknown,
  options: {
    providerSessionId?: string | null;
    model?: string | null;
    reportedContextWindow?: number;
  } = {},
): TokenUsageResult | null {
  if (!rawEntry || typeof rawEntry !== 'object') {
    return null;
  }
  const entry = rawEntry as AnyRecord;
  if (entry.type !== 'CHECKPOINT') {
    return null;
  }
  const summaryTokens = readUsageNumber(entry.output_tokens ?? entry.outputTokens);
  if (!Number.isFinite(summaryTokens) || summaryTokens <= 0) {
    return null;
  }
  const entryModel = typeof entry.model === 'string' && entry.model.trim()
    ? entry.model
    : options.model;
  const total = resolveGeminiContextWindow({
    providerSessionId: options.providerSessionId,
    model: entryModel,
    reportedContextWindow: options.reportedContextWindow,
  });
  return {
    used: summaryTokens,
    total,
    ...agyAutoCompactField(total, options.model ?? entryModel),
    inputTokens: summaryTokens,
    outputTokens: 0,
    breakdown: { input: summaryTokens, output: 0 },
  };
}

function findGeminiTokenUsage(
  fileContent: string,
  options: {
    providerSessionId?: string | null;
    model?: string | null;
    reportedContextWindow?: number;
  },
): TokenUsageResult | null {
  const lines = fileContent.trim().split('\n');
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    try {
      const entry = JSON.parse(lines[index]) as AnyRecord;
      const usage = extractGeminiEntryTokenUsage(entry, options)
        ?? extractGeminiCheckpointTokenUsage(entry, options);
      if (usage) {
        return usage;
      }
    } catch {
      // Skip malformed trailing JSONL lines.
    }
  }
  return null;
}

function emptyGeminiTokenUsage(total: number, model?: string | null): TokenUsageResult {
  return {
    used: 0,
    total,
    ...agyAutoCompactField(total, model),
    inputTokens: 0,
    outputTokens: 0,
    breakdown: { input: 0, output: 0 },
  };
}

function readUsageNumber(value: unknown): number {
  const parsedValue = Number(value);
  return Number.isFinite(parsedValue) ? parsedValue : 0;
}

async function findCodexSessionFile(
  directoryPath: string,
  providerSessionId: string,
  dependencies: ProviderTokenUsageServiceDependencies,
): Promise<string | null> {
  let entries: Dirent[];
  try {
    entries = await dependencies.readDirectory(directoryPath);
  } catch {
    // Codex session folders are date-partitioned and can disappear while a
    // cleanup is running. An unreadable branch is simply not a match.
    return null;
  }

  for (const entry of entries) {
    const entryPath = path.join(directoryPath, entry.name);
    if (entry.isDirectory()) {
      const nestedMatch = await findCodexSessionFile(entryPath, providerSessionId, dependencies);
      if (nestedMatch) {
        return nestedMatch;
      }
      continue;
    }

    if (entry.name.includes(providerSessionId) && entry.name.endsWith('.jsonl')) {
      return entryPath;
    }
  }

  return null;
}

/**
 * Newest `token_count` snapshot in the given JSONL text, or null when it has none.
 *
 * naru: `last_token_usage` is the newest request — what the context holds now,
 * the number Codex itself compacts on. `total_token_usage` is the session's
 * running bill, so a long session read from it showed many times its context.
 */
export function findCodexTokenUsage(fileContent: string, codexHome?: string): TokenUsageResult | null {
  const lines = fileContent.trim().split('\n');
  let usage: TokenUsageResult | null = null;
  let window = 0;

  for (let index = lines.length - 1; index >= 0; index -= 1) {
    try {
      const entry = JSON.parse(lines[index]) as AnyRecord;
      if (usage && entry.type === 'turn_context' && typeof entry.payload?.model === 'string') {
        // The model the newest turn ran: it decides the compaction limit.
        return withCodexAutoCompact(usage, entry.payload.model, window, codexHome);
      }
      const tokenInfo = !usage && entry.type === 'event_msg' && entry.payload?.type === 'token_count'
        ? entry.payload.info
        : null;
      if (!tokenInfo) {
        continue;
      }

      const snapshot = tokenInfo.last_token_usage ?? tokenInfo.total_token_usage;
      let inputTokens = 0;
      let outputTokens = 0;
      let totalTokens = 0;
      if (snapshot) {
        inputTokens = readUsageNumber(snapshot.input_tokens);
        outputTokens = readUsageNumber(snapshot.output_tokens);
        totalTokens = readUsageNumber(snapshot.total_tokens) || inputTokens + outputTokens;
      }
      window = readUsageNumber(tokenInfo.model_context_window);
      usage = {
        used: totalTokens,
        total: window || 200_000,
        inputTokens,
        outputTokens,
        breakdown: { input: inputTokens, output: outputTokens },
      };
    } catch {
      // A provider may be writing the last JSONL line while this read happens.
    }
  }

  return usage ? withCodexAutoCompact(usage, null, window, codexHome) : null;
}

function withCodexAutoCompact(
  usage: TokenUsageResult,
  model: string | null,
  window: number,
  codexHome?: string,
): TokenUsageResult {
  const env = codexHome ? { ...process.env, CODEX_HOME: codexHome } : process.env;
  const autoCompactAt = codexAutoCompactLimit(model, window || null, env);
  return autoCompactAt > 0 ? { ...usage, autoCompactAt } : usage;
}

function emptyCodexTokenUsage(): TokenUsageResult {
  return {
    used: 0,
    total: 200_000,
    inputTokens: 0,
    outputTokens: 0,
    breakdown: { input: 0, output: 0 },
  };
}

/**
 * Latest context-window usage from a Claude transcript's already-parsed rows.
 *
 * Exported because the session-messages reader hands the same usage back on
 * every history page, the way the Codex and OpenCode readers do. Without that,
 * a Claude session's counter only moved when the session was reselected, and
 * the store's "this provider reports no usage" path overwrote it with zero.
 *
 * Reads the newest assistant turn only: `input_tokens + cache_read +
 * cache_creation` is that one request's whole prompt, i.e. what the context
 * window currently holds. Summing turns would count the same cached prefix
 * once per turn.
 *
 * The total is the window the SDK reported for the session when there is one,
 * and the CONTEXT_WINDOW setting otherwise.
 */
export function summarizeClaudeTokenUsage(
  entries: AnyRecord[],
  configuredContextWindow: string | undefined = process.env.CONTEXT_WINDOW,
  reportedContextWindow?: number,
  reportedAutoCompactThreshold?: number,
): TokenUsageResult {
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheCreationTokens = 0;

  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    // A subagent's turns report the subagent's context window, not this
    // conversation's; reading one makes the counter drop to the subagent's
    // number and bounce back on the next main-thread turn.
    if (entry?.isSidechain === true) {
      continue;
    }

    // Right after compaction (before any follow-up assistant turn), the
    // compact boundary's `postTokens` is what the context window actually holds
    // — falling through to the pre-compaction assistant row leaves the meter
    // stuck near 100% until the user sends another message.
    if (entry?.type === 'system' && entry?.subtype === 'compact_boundary') {
      const metadata = entry.compactMetadata ?? entry.compact_metadata;
      const postTokens = readUsageNumber(metadata?.postTokens ?? metadata?.post_tokens);
      if (postTokens > 0) {
        inputTokens = postTokens;
        outputTokens = 0;
        cacheReadTokens = 0;
        cacheCreationTokens = 0;
        break;
      }
      continue;
    }

    const usage = entry?.type === 'assistant' ? entry.message?.usage : null;
    if (!usage) {
      continue;
    }

    const directInputTokens = readUsageNumber(usage.input_tokens ?? usage.inputTokens);
    const rowCacheReadTokens = readUsageNumber(
      usage.cache_read_input_tokens ?? usage.cacheReadInputTokens ?? usage.cacheReadTokens,
    );
    const rowCacheCreationTokens = readUsageNumber(
      usage.cache_creation_input_tokens
        ?? usage.cacheCreationInputTokens
        ?? usage.cacheCreationTokens,
    );
    const rowInputTokens = directInputTokens + rowCacheReadTokens + rowCacheCreationTokens;
    const rowOutputTokens = readUsageNumber(usage.output_tokens ?? usage.outputTokens);

    // `<synthetic>` rows — interrupts, API errors, "No response requested" —
    // are written with an all-zero usage block rather than none at all. They
    // never carried a prompt, so treating one as the newest turn zeroed a
    // counter that a live event had just set correctly.
    if (rowInputTokens === 0 && rowOutputTokens === 0) {
      continue;
    }

    cacheReadTokens = rowCacheReadTokens;
    cacheCreationTokens = rowCacheCreationTokens;
    inputTokens = rowInputTokens;
    outputTokens = rowOutputTokens;
    break;
  }

  const parsedContextWindow = Number.parseInt(configuredContextWindow ?? '', 10);
  const configuredOrDefaultContextWindow = Number.isFinite(parsedContextWindow) ? parsedContextWindow : 160_000;
  const contextWindow = reportedContextWindow && reportedContextWindow > 0
    ? reportedContextWindow
    : configuredOrDefaultContextWindow;
  const cacheTokens = cacheReadTokens + cacheCreationTokens;

  return {
    used: inputTokens + outputTokens,
    total: contextWindow,
    // naru: the gauge's limit — where Claude Code compacts, as it last said or as estimated.
    autoCompactAt: reportedAutoCompactThreshold && reportedAutoCompactThreshold > 0
      ? reportedAutoCompactThreshold
      : claudeAutoCompactThreshold(contextWindow),
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheCreationTokens,
    cacheTokens,
    breakdown: { input: inputTokens, output: outputTokens },
  };
}

function parseClaudeUsageEntries(fileContent: string): AnyRecord[] {
  const entries: AnyRecord[] = [];
  for (const line of fileContent.trim().split('\n')) {
    try {
      entries.push(JSON.parse(line) as AnyRecord);
    } catch {
      // Skip malformed lines without discarding usage from earlier messages.
    }
  }
  return entries;
}

function claudeEntriesHaveUsage(entries: AnyRecord[]): boolean {
  return entries.some((entry) => entry?.type === 'assistant' && entry.message?.usage);
}

function readOpenCodeTokenUsage(databasePath: string, providerSessionId: string): TokenUsageResult {
  const database = new Database(databasePath, { readonly: true, fileMustExist: true });
  try {
    const columns = database.prepare('PRAGMA table_info(session)').all() as Array<{ name: string }>;
    const columnNames = new Set(columns.map((column) => column.name));
    const requiredColumns = [
      'tokens_input',
      'tokens_output',
      'tokens_reasoning',
      'tokens_cache_read',
      'tokens_cache_write',
    ];

    if (!requiredColumns.every((column) => columnNames.has(column))) {
      return {
        used: 0,
        inputTokens: 0,
        outputTokens: 0,
        breakdown: { input: 0, output: 0 },
        unsupported: true,
        message: 'Token usage tracking is not available in this OpenCode database schema',
      };
    }

    const row = database.prepare(`
      SELECT
        tokens_input AS inputTokens,
        tokens_output AS outputTokens,
        tokens_reasoning AS reasoningTokens,
        tokens_cache_read AS cacheReadTokens,
        tokens_cache_write AS cacheWriteTokens
      FROM session
      WHERE id = ?
    `).get(providerSessionId) as OpenCodeTokenRow | undefined;

    if (!row) {
      throw new AppError('OpenCode session was not found.', {
        code: 'OPENCODE_SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    const inputTokens = readUsageNumber(row.inputTokens) + readUsageNumber(row.cacheReadTokens);
    const outputTokens = readUsageNumber(row.outputTokens);
    const used = readUsageNumber(row.inputTokens)
      + outputTokens
      + readUsageNumber(row.reasoningTokens)
      + readUsageNumber(row.cacheReadTokens)
      + readUsageNumber(row.cacheWriteTokens);

    return {
      used,
      inputTokens,
      outputTokens,
      breakdown: { input: inputTokens, output: outputTokens },
    };
  } finally {
    database.close();
  }
}

/**
 * Creates the provider token-usage service used by the provider routes. The
 * provider test suite supplies isolated filesystem and session dependencies so
 * every calculator can be exercised without touching a developer's real data.
 */
export function createProviderTokenUsageService(
  dependencyOverrides: Partial<ProviderTokenUsageServiceDependencies> = {},
) {
  const dependencies = { ...defaultDependencies, ...dependencyOverrides };

  return {
    /**
     * Resolves all provider-specific storage details from one app-facing
     * session id, then returns the latest usage snapshot for that provider.
     */
    async getSessionTokenUsage(sessionId: string): Promise<TokenUsageResult> {
      const session = dependencies.getSessionById(sessionId);
      if (!session) {
        throw new AppError(`Session "${sessionId}" was not found.`, {
          code: 'SESSION_NOT_FOUND',
          statusCode: 404,
        });
      }

      // The fallback covers rows whose provider id was never recorded, and for
      // a session discovered from disk the app id *is* its provider id. That
      // stops being true the moment an edit rewinds the conversation off a
      // thread: until the replacement run announces its own id, the fallback
      // would resolve the retired transcript and report the discarded
      // conversation's usage against an empty one.
      if (
        !session.provider_session_id
        && dependencies.isProviderSessionSuperseded(sessionId, session.provider)
      ) {
        return {
          used: 0,
          inputTokens: 0,
          outputTokens: 0,
          breakdown: { input: 0, output: 0 },
        };
      }

      const providerSessionId = session.provider_session_id || sessionId;

      if (session.provider === 'cursor') {
        return {
          used: 0,
          total: 0,
          inputTokens: 0,
          outputTokens: 0,
          breakdown: { input: 0, output: 0 },
          unsupported: true,
          message: 'Token usage tracking not available for Cursor sessions',
        };
      }

      if (session.provider === 'opencode') {
        const databasePath = dependencies.getOpenCodeDatabasePath();
        if (!dependencies.fileExists(databasePath)) {
          throw new AppError('OpenCode database was not found.', {
            code: 'OPENCODE_DATABASE_NOT_FOUND',
            statusCode: 404,
          });
        }

        return readOpenCodeTokenUsage(databasePath, providerSessionId);
      }

      if (session.provider === 'gemini') {
        const reportedContextWindow = dependencies.getReportedGeminiContextWindow(providerSessionId);
        const fallbackWindow = resolveGeminiContextWindow({
          providerSessionId,
          model: session.model,
          reportedContextWindow,
        });
        const fallbackPath = providerSessionId
          ? path.join(
            dependencies.getHomeDirectory(),
            '.gemini',
            'antigravity-cli',
            'brain',
            providerSessionId,
            '.system_generated',
            'logs',
            'transcript.jsonl',
          )
          : null;
        const sessionFilePath = session.jsonl_path && dependencies.fileExists(session.jsonl_path)
          ? session.jsonl_path
          : fallbackPath && dependencies.fileExists(fallbackPath)
            ? fallbackPath
            : null;

        if (!sessionFilePath) {
          return emptyGeminiTokenUsage(fallbackWindow, session.model);
        }

        const usageOptions = {
          providerSessionId,
          model: session.model,
          reportedContextWindow,
        };
        const tail = await dependencies.readTextFileTail(sessionFilePath, TOKEN_USAGE_TAIL_BYTES);
        const tailUsage = findGeminiTokenUsage(tail.content, usageOptions);
        if (tailUsage || tail.isComplete) {
          return tailUsage ?? emptyGeminiTokenUsage(fallbackWindow, session.model);
        }

        return findGeminiTokenUsage(await dependencies.readTextFile(sessionFilePath), usageOptions)
          ?? emptyGeminiTokenUsage(fallbackWindow, session.model);
      }

      if (session.provider === 'codex') {
        // The same Codex home the rollout is found under holds its config.
        const codexHomeDirectory = dependencies.getCodexHome?.()
          ?? codexHome(process.env, dependencies.getHomeDirectory());
        const indexedFilePath = session.jsonl_path && dependencies.fileExists(session.jsonl_path)
          ? session.jsonl_path
          : null;
        const sessionFilePath = indexedFilePath ?? await findCodexSessionFile(
          path.join(codexHomeDirectory, 'sessions'),
          providerSessionId,
          dependencies,
        );

        if (!sessionFilePath) {
          throw new AppError(`Codex session file for "${sessionId}" was not found.`, {
            code: 'CODEX_SESSION_FILE_NOT_FOUND',
            statusCode: 404,
          });
        }

        const tail = await dependencies.readTextFileTail(sessionFilePath, TOKEN_USAGE_TAIL_BYTES);
        const tailUsage = findCodexTokenUsage(tail.content, codexHomeDirectory);
        if (tailUsage || tail.isComplete) {
          return tailUsage ?? emptyCodexTokenUsage();
        }

        // A tail this large with no token_count row is pathological, but the
        // whole file is still authoritative when it happens.
        return findCodexTokenUsage(await dependencies.readTextFile(sessionFilePath), codexHomeDirectory)
          ?? emptyCodexTokenUsage();
      }

      let sessionFilePath = session.jsonl_path;
      if (!sessionFilePath) {
        if (!session.project_path) {
          throw new AppError(`Session file for "${sessionId}" was not found.`, {
            code: 'SESSION_FILE_NOT_FOUND',
            statusCode: 404,
          });
        }

        const encodedProjectPath = session.project_path.replace(/[^a-zA-Z0-9-]/g, '-');
        const projectDirectory = path.join(
          dependencies.getHomeDirectory(),
          '.claude',
          'projects',
          encodedProjectPath,
        );
        sessionFilePath = path.join(projectDirectory, `${providerSessionId}.jsonl`);

        const relativePath = path.relative(path.resolve(projectDirectory), path.resolve(sessionFilePath));
        if (relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
          throw new AppError('Resolved session path is invalid.', {
            code: 'INVALID_SESSION_PATH',
            statusCode: 400,
          });
        }
      }

      if (!dependencies.fileExists(sessionFilePath)) {
        throw new AppError(`Session file for "${sessionId}" was not found.`, {
          code: 'SESSION_FILE_NOT_FOUND',
          statusCode: 404,
        });
      }

      const tail = await dependencies.readTextFileTail(sessionFilePath, TOKEN_USAGE_TAIL_BYTES);
      let entries = parseClaudeUsageEntries(tail.content);
      if (!claudeEntriesHaveUsage(entries) && !tail.isComplete) {
        entries = parseClaudeUsageEntries(await dependencies.readTextFile(sessionFilePath));
      }
      return summarizeClaudeTokenUsage(
        entries,
        dependencies.getClaudeContextWindow(),
        dependencies.getReportedClaudeContextWindow(providerSessionId)
          ?? gatewayContextWindow(session.model)
          ?? claudeContextWindowFromModel(session.model),
        dependencies.getReportedClaudeAutoCompactThreshold(providerSessionId, session.model),
      );
    },
  };
}

/**
 * Used by the provider routes to serve token usage from only an app session id.
 */
export const providerTokenUsageService = createProviderTokenUsageService();
