import { execFile } from 'node:child_process';
import os from 'node:os';

import pty, { type IPty } from 'node-pty';

import { resolveGeminiCliPath, withCliDirOnPath } from '@/shared/gemini-cli-path.js';
import type { ProviderAuthStatus } from '@/shared/types.js';
import { stripAnsiSequences } from '@/shared/utils.js';

import type { PlanUsage, PlanUsageModelWindow, PlanUsageWindow } from './plan-usage.service.js';

type GeminiAuthStatusReader = () => Promise<ProviderAuthStatus>;
let defaultAuthStatusReader: GeminiAuthStatusReader | null = null;

/**
 * Registers the Gemini auth status reader from the providers module so
 * plan-usage stays decoupled and free of circular imports.
 */
export function setGeminiPlanUsageAuthReader(reader: GeminiAuthStatusReader): void {
  defaultAuthStatusReader = reader;
}

export async function getGeminiPlanUsageAuthStatus(): Promise<ProviderAuthStatus | null> {
  if (!defaultAuthStatusReader) {
    return null;
  }
  try {
    return await defaultAuthStatusReader();
  } catch {
    return null;
  }
}

export type GeminiPlanMeta = {
  planTier: string | null;
  planLabel: string | null;
  isPaid: boolean | null;
};

/**
 * Extracts Google AI subscription tier metadata from Antigravity CLI (`agy`)
 * `/usage` output (e.g. `(Google AI Pro)`, `(Google AI Ultra)`, `For paid Pro plans`).
 */
export function parseGeminiPlanMeta(rawOutput: string): GeminiPlanMeta {
  if (!rawOutput) {
    return { planTier: null, planLabel: null, isPaid: null };
  }
  const cleaned = stripTerminalOutput(rawOutput);

  if (/\(\s*(?:Google\s+)?AI\s+Ultra\b|\bGoogle\s+AI\s+Ultra\b|\bfor\s+paid\s+ultra\s+plans?\b/i.test(cleaned)) {
    return { planTier: 'ai_ultra', planLabel: 'AI Ultra', isPaid: true };
  }
  if (/\(\s*(?:Google\s+)?AI\s+Pro\b|\bGoogle\s+AI\s+Pro\b|\bfor\s+paid\s+pro\s+plans?\b/i.test(cleaned)) {
    return { planTier: 'ai_pro', planLabel: 'AI Pro', isPaid: true };
  }
  if (/\(\s*(?:Google\s+)?AI\s+Plus\b|\bGoogle\s+AI\s+Plus\b/i.test(cleaned)) {
    return { planTier: 'ai_plus', planLabel: 'AI Plus', isPaid: true };
  }
  if (/\(\s*(?:Google\s+)?(?:Workspace|Enterprise|Business)\b/i.test(cleaned)) {
    return { planTier: 'workspace', planLabel: 'Workspace', isPaid: true };
  }
  if (/\(\s*(?:Google\s+AI\s+)?Free(?:\s+plan|\s+tier)?\s*\)/i.test(cleaned)) {
    return { planTier: 'free', planLabel: 'Free', isPaid: false };
  }
  // Gemini 4 Argon quota is shown only for paid Pro/Ultra plans.
  if (/\bGEMINI\s+4\s+ARGON\b/i.test(cleaned)) {
    return { planTier: 'ai_pro', planLabel: 'AI Pro', isPaid: true };
  }

  return { planTier: null, planLabel: null, isPaid: null };
}

const DEFAULT_JSON_TIMEOUT_MS = 12_000;
const DEFAULT_PROBE_TIMEOUT_MS = 25_000;
const STARTUP_FALLBACK_MS = 2_500;
const AUTOCOMPLETE_RETRY_MS = 1_500;
const QUOTA_SETTLE_MS = 400;
const MAX_BUFFER_CHARS = 64_000;

/**
 * Strips ANSI escape sequences while converting cursor-positioning/vertical
 * movement codes and carriage returns into newlines so Ink TUI redraws split
 * cleanly into individual lines.
 */
export function stripTerminalOutput(raw: string): string {
  const withRowBreaks = raw
    // CSI cursor position / vertical movement (CUP, HVP, CUD, CUU, CNL, CPL)
    .replace(/\x1b\[\d*(?:;\d+)?[HABEFf]/g, '\n')
    // OSC sequences (window titles, hyperlinks)
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');

  return stripAnsiSequences(withRowBreaks);
}

/**
 * Parses agy reset countdowns such as "23h 22m", "24h", "45m",
 * "1d 2h", "1d 2h 30m", or "1m 30s" into milliseconds.
 */
export function parseGeminiQuotaDurationMs(raw: string): number | null {
  const regex = /(\d+)\s*(d|day|days|h|hr|hrs|hour|hours|m|min|mins|minute|minutes|s|sec|secs|second|seconds)\b/gi;
  let totalMs = 0;
  let matched = false;

  for (const match of raw.matchAll(regex)) {
    const amount = Number.parseInt(match[1], 10);
    if (!Number.isFinite(amount) || amount < 0) {
      continue;
    }
    const unit = match[2].toLowerCase();
    matched = true;
    if (unit.startsWith('d')) {
      totalMs += amount * 24 * 60 * 60_000;
    } else if (unit.startsWith('h')) {
      totalMs += amount * 60 * 60_000;
    } else if (unit.startsWith('m')) {
      totalMs += amount * 60_000;
    } else if (unit.startsWith('s')) {
      totalMs += amount * 1_000;
    }
  }

  return matched && totalMs > 0 ? totalMs : null;
}

function parseResetsAt(segment: string, now: Date): string | null {
  const inMatch = segment.match(/(?:resets?|refreshes?)\s+in\s+([^)|│┃\n]+)/i);
  if (inMatch) {
    const durationMs = parseGeminiQuotaDurationMs(inMatch[1]);
    if (durationMs !== null) {
      return new Date(now.getTime() + durationMs).toISOString();
    }
  }

  const atMatch = segment.match(/(?:resets?|refreshes?)\s+at\s+([^)|│┃\n]+)/i);
  if (atMatch) {
    const parsed = Date.parse(atMatch[1].trim());
    if (Number.isFinite(parsed)) {
      return new Date(parsed).toISOString();
    }
  }

  return null;
}

function clampUsedPctFromLeft(leftPct: number): number {
  const clampedLeft = Math.max(0, Math.min(100, leftPct));
  return Math.max(0, Math.min(100, Math.round((100 - clampedLeft) * 10) / 10));
}

type AgyQuotaGroup = 'gemini' | 'claude_gpt' | 'argon' | 'other';

type AgyPendingSlot = {
  target: 'fiveHour' | 'weekly' | 'model' | 'ignore';
  modelName?: string;
  window?: PlanUsageWindow;
};

function formatAgyGroupLabel(rawHeading: string): string {
  if (/^CLAUDE\s+AND\s+GPT\s+MODELS$/i.test(rawHeading)) {
    return 'Claude & GPT';
  }
  if (/^GEMINI\s+4\s+ARGON$/i.test(rawHeading)) {
    return 'Gemini 4 Argon';
  }
  return rawHeading
    .replace(/\s+MODELS$/i, '')
    .trim()
    .split(/\s+/)
    .map((word) => (/^(?:GPT|AI)$/i.test(word) ? word.toUpperCase() : `${word[0].toUpperCase()}${word.slice(1).toLowerCase()}`))
    .join(' ');
}

/**
 * Parses official Antigravity CLI (`agy`) `/usage` ("Models & Quota") TUI output.
 * Maps the primary `GEMINI MODELS` 5-hour and weekly buckets to `fiveHour`/`weekly`,
 * and additional weekly model-group buckets (e.g. `Gemini 4 Argon`, `Claude & GPT`)
 * to `models` with `modelWindow: 'weekly'`.
 */
function parseAgyUsageOutput(cleaned: string, now: Date): PlanUsage | null {
  if (!/models\s*&\s*quota|weekly\s+limit(?:\s+remaining)?|five\s+hour\s+limit(?:\s+remaining)?/i.test(cleaned)) {
    return null;
  }

  const lines = cleaned.split('\n');
  let fiveHour: PlanUsageWindow | null = null;
  let weekly: PlanUsageWindow | null = null;
  const modelsByName = new Map<string, PlanUsageModelWindow>();

  let currentGroup: AgyQuotaGroup | null = null;
  let currentGroupLabel = '';
  let pending: AgyPendingSlot | null = null;

  for (const rawLine of lines) {
    const line = rawLine.replace(/^[│┃|║└├┌╭╰\s]+|[│┃|║\s]+$/g, '').trim();
    if (!line) {
      continue;
    }

    // Panel boundaries / footer hints clear any active slot so trailing partial
    // cursor-positioned redraw fragments cannot attach to an earlier bucket.
    if (
      /^models\s*&\s*quota\b/i.test(line)
      || /^account:/i.test(line)
      || /↑\/↓\s*scroll|\?\s*for\s*shortcuts|esc\s+close|within each group, models share/i.test(line)
    ) {
      currentGroup = null;
      currentGroupLabel = '';
      pending = null;
      continue;
    }

    if (/^GEMINI\s+MODELS$/i.test(line)) {
      currentGroup = 'gemini';
      currentGroupLabel = 'Gemini';
      pending = null;
      continue;
    }
    if (/^CLAUDE\s+AND\s+GPT\s+MODELS$/i.test(line)) {
      currentGroup = 'claude_gpt';
      currentGroupLabel = 'Claude & GPT';
      pending = null;
      continue;
    }
    if (/^GEMINI\s+4\s+ARGON$/i.test(line)) {
      currentGroup = 'argon';
      currentGroupLabel = 'Gemini 4 Argon';
      pending = null;
      continue;
    }
    if (/^[A-Z][A-Z0-9\s.&-]{2,36}\s+MODELS$/.test(line)) {
      currentGroup = 'other';
      currentGroupLabel = formatAgyGroupLabel(line);
      pending = null;
      continue;
    }

    if (/^(?:five\s+hour|5-?hour)\s+limit(?:\s+remaining)?$/i.test(line)) {
      pending = currentGroup === 'gemini' || currentGroup === null
        ? { target: 'fiveHour' }
        : { target: 'ignore' };
      continue;
    }

    if (/^weekly\s+limit(?:\s+remaining)?$/i.test(line)) {
      if (currentGroup === 'gemini' || currentGroup === null) {
        pending = { target: 'weekly' };
      } else {
        pending = { target: 'model', modelName: currentGroupLabel || 'Model Group' };
      }
      continue;
    }

    const namedWeeklyMatch = line.match(/^([A-Za-z][A-Za-z0-9.\s&-]{1,40}?)\s+weekly\s+limit(?:\s+remaining)?$/i);
    if (namedWeeklyMatch) {
      pending = { target: 'model', modelName: namedWeeklyMatch[1].trim() };
      continue;
    }

    const namedFiveHourMatch = line.match(/^([A-Za-z][A-Za-z0-9.\s&-]{1,40}?)\s+(?:five\s+hour|5-?hour)\s+limit(?:\s+remaining)?$/i);
    if (namedFiveHourMatch) {
      pending = currentGroup === 'gemini'
        ? { target: 'fiveHour' }
        : { target: 'ignore' };
      continue;
    }

    if (!pending) {
      continue;
    }

    if (!pending.window) {
      const isExhausted = /\b(?:(?:usage\s+)?limit\s+reached|quota\s+exhausted)\b/i.test(line);
      const pctMatch = line.match(/(?:\[[^\]]*\]\s*)?(\d+(?:\.\d+)?)\s*%/);
      if (!isExhausted && !pctMatch) {
        continue;
      }

      if (pending.target === 'ignore') {
        pending.window = { usedPct: 0, resetsAt: null };
        continue;
      }

      const leftPct = isExhausted ? 0 : Number.parseFloat(pctMatch![1]);
      if (!Number.isFinite(leftPct) || leftPct < 0 || leftPct > 100) {
        continue;
      }

      const window: PlanUsageWindow = {
        usedPct: clampUsedPctFromLeft(leftPct),
        resetsAt: parseResetsAt(line, now),
      };
      pending.window = window;

      if (pending.target === 'fiveHour') {
        fiveHour = window;
      } else if (pending.target === 'weekly') {
        weekly = window;
      } else if (pending.target === 'model' && pending.modelName) {
        modelsByName.set(pending.modelName, {
          name: pending.modelName,
          ...window,
        });
      }
      continue;
    }

    // Slot already has a percentage; capture its reset countdown or "Quota available" line.
    const resetsAt = parseResetsAt(line, now);
    if (resetsAt) {
      if (pending.target !== 'ignore') {
        pending.window.resetsAt = resetsAt;
        if (pending.target === 'model' && pending.modelName) {
          const existing = modelsByName.get(pending.modelName);
          if (existing) {
            existing.resetsAt = resetsAt;
          }
        }
      }
      pending = null;
      continue;
    }

    if (/^quota\s+available$/i.test(line)) {
      pending = null;
    }
  }

  const models = Array.from(modelsByName.values());
  if (!fiveHour && !weekly && models.length === 0) {
    return null;
  }

  return {
    fiveHour,
    weekly,
    models,
    modelWindow: 'weekly',
    fetchedAt: now.toISOString(),
  };
}

/**
 * Parses the Antigravity CLI (`agy`) `/usage` ("Models & Quota") screen into
 * naru's PlanUsage shape.
 *
 * naru (2026-11-22, specs/gemini-agy.md E-2): the retired Gemini CLI's
 * `/stats model` table parser is gone — agy has no such screen, so it could
 * never run again.
 */
export function parseGeminiStatsOutput(rawOutput: string, now: Date = new Date()): PlanUsage | null {
  if (!rawOutput) {
    return null;
  }

  return parseAgyUsageOutput(stripTerminalOutput(rawOutput), now);
}

type AgyUsageJsonBucket = {
  id?: unknown;
  name?: unknown;
  window?: unknown;
  remaining_fraction?: unknown;
  reset_time?: unknown;
};

type AgyUsageJsonGroup = {
  name?: unknown;
  buckets?: unknown;
};

function parseJsonObjectFromOutput(rawOutput: string): Record<string, unknown> | null {
  const trimmed = rawOutput.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Fall through to tolerate stray log lines before/after the JSON payload.
  }

  const lines = trimmed.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const candidate = lines[i].trim();
    if (!candidate.startsWith('{') || !candidate.endsWith('}')) {
      continue;
    }
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Keep scanning.
    }
  }

  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(trimmed.slice(start, end + 1));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }
  return null;
}

function parseJsonResetTime(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) {
    return null;
  }
  const timestamp = Date.parse(raw);
  // agy sends Unix epoch zero ("1970-01-01T00:00:00Z") for untouched buckets
  // whose reset timer has not started yet ("Quota available").
  if (!Number.isFinite(timestamp) || timestamp <= 0) {
    return null;
  }
  return new Date(timestamp).toISOString();
}

function classifyJsonBucketWindow(bucket: AgyUsageJsonBucket): 'fiveHour' | 'weekly' | null {
  const hint = [bucket.window, bucket.id, bucket.name]
    .filter((value): value is string => typeof value === 'string' && value.length > 0)
    .join(' ');
  if (/\b(?:5h|5-?hour|five\s+hour)\b/i.test(hint)) {
    return 'fiveHour';
  }
  if (/\bweekly\b/i.test(hint)) {
    return 'weekly';
  }
  return null;
}

/**
 * Parses `agy usage --json` output into naru's PlanUsage shape.
 */
export function parseGeminiUsageJsonOutput(rawOutput: string, now: Date = new Date()): PlanUsage | null {
  const root = parseJsonObjectFromOutput(rawOutput);
  if (!root) {
    return null;
  }
  const command = root.command && typeof root.command === 'object'
    ? root.command as Record<string, unknown>
    : null;
  const data = command?.data && typeof command.data === 'object'
    ? command.data as Record<string, unknown>
    : root;
  const groups = Array.isArray(data.groups) ? data.groups as AgyUsageJsonGroup[] : null;
  if (!groups || groups.length === 0) {
    return null;
  }

  let fiveHour: PlanUsageWindow | null = null;
  let weekly: PlanUsageWindow | null = null;
  const modelsByName = new Map<string, PlanUsageModelWindow>();

  for (const group of groups) {
    if (!group || typeof group !== 'object') {
      continue;
    }
    const groupName = typeof group.name === 'string' ? group.name.trim() : '';
    const buckets = Array.isArray(group.buckets) ? group.buckets as AgyUsageJsonBucket[] : [];
    const isGeminiGroup = /^GEMINI\s+MODELS$/i.test(groupName);
    const groupLabel = groupName ? formatAgyGroupLabel(groupName) : 'Model Group';

    for (const bucket of buckets) {
      if (!bucket || typeof bucket !== 'object') {
        continue;
      }
      const fraction = bucket.remaining_fraction;
      if (typeof fraction !== 'number' || !Number.isFinite(fraction)) {
        continue;
      }
      const windowKind = classifyJsonBucketWindow(bucket);
      if (!windowKind) {
        continue;
      }
      const window: PlanUsageWindow = {
        usedPct: clampUsedPctFromLeft(fraction * 100),
        resetsAt: parseJsonResetTime(bucket.reset_time),
      };

      if (isGeminiGroup) {
        if (windowKind === 'fiveHour') {
          fiveHour = window;
        } else if (windowKind === 'weekly') {
          weekly = window;
        }
      } else if (windowKind === 'weekly') {
        modelsByName.set(groupLabel, {
          name: groupLabel,
          ...window,
        });
      }
    }
  }

  const models = Array.from(modelsByName.values());
  if (!fiveHour && !weekly && models.length === 0) {
    return null;
  }

  const meta = parseGeminiPlanMeta(rawOutput);
  return {
    fiveHour,
    weekly,
    models,
    modelWindow: 'weekly',
    fetchedAt: now.toISOString(),
    ...(meta.planLabel ? { planLabel: meta.planLabel } : {}),
    ...(meta.planTier ? { planTier: meta.planTier } : {}),
    ...(meta.isPaid !== null ? { isPaid: meta.isPaid } : {}),
  };
}

function defaultRunUsageCommand(
  cliPath: string,
  platform: NodeJS.Platform,
  timeoutMs: number,
): Promise<string | null> {
  const needsCmdWrapper = platform === 'win32' && !cliPath.toLowerCase().endsWith('.exe');
  const file = needsCmdWrapper ? (process.env.ComSpec || 'cmd.exe') : cliPath;
  const args = needsCmdWrapper
    ? ['/d', '/s', '/c', cliPath.includes(' ') ? `""${cliPath}" usage --json"` : `${cliPath} usage --json`]
    : ['usage', '--json'];

  return new Promise<string | null>((resolve) => {
    execFile(
      file,
      args,
      {
        cwd: os.tmpdir(),
        env: buildProbeEnv(withCliDirOnPath(process.env, cliPath, platform)),
        timeout: timeoutMs,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
        ...(needsCmdWrapper ? { windowsVerbatimArguments: true } : {}),
      },
      (error, stdout) => {
        if (error && !stdout) {
          resolve(null);
          return;
        }
        resolve(typeof stdout === 'string' && stdout.trim() ? stdout : null);
      },
    );
  });
}

function buildProbeEnv(baseEnv: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (typeof value === 'string') {
      env[key] = value;
    }
  }
  // Keeps agy in its interactive TUI: `CI` makes it refuse to draw, and colour
  // codes only make the screen harder to parse. The old `GEMINI_CLI_*` variables
  // are gone — agy does not read them (specs/gemini-agy.md E-2).
  delete env.CI;
  env.TERM = 'xterm-256color';
  env.NO_COLOR = '1';
  return env;
}

function isInteractivePromptReady(cleanedOutput: string): boolean {
  return (
    /type your message|@path\/to\/file|press\s+\?|\?\s+for\s+shortcuts|shift\+tab/i.test(cleanedOutput)
    || /(?:^|\n)\s*[>❯›]\s*(?:$|\n)/.test(cleanedOutput)
  );
}

export type GeminiPlanUsageProbeOptions = {
  getAuthStatus?: () => Promise<ProviderAuthStatus>;
  runUsageCommand?: (cliPath: string, platform: NodeJS.Platform, timeoutMs: number) => Promise<string | null>;
  spawnPty?: typeof pty.spawn;
  now?: () => Date;
  jsonTimeoutMs?: number;
  timeoutMs?: number;
  startupFallbackMs?: number;
  autocompleteRetryMs?: number;
  settleMs?: number;
  cliPath?: string;
  platform?: NodeJS.Platform;
};

/**
 * Safely probes remaining Antigravity CLI (`agy`) quotas. Prefers the official
 * non-interactive `agy usage --json` subcommand (added in agy 1.5.x) and falls
 * back to launching `agy` in an isolated PTY and parsing `/usage` for older
 * CLI versions. Never extracts OAuth tokens or calls private Google endpoints.
 */
export async function probeGeminiPlanUsage(
  options: GeminiPlanUsageProbeOptions = {},
): Promise<PlanUsage | 'no-plan' | null> {
  const getAuthStatus = options.getAuthStatus ?? defaultAuthStatusReader;
  if (!getAuthStatus) {
    return null;
  }
  const status = await getAuthStatus();

  if (!status.installed || !status.authenticated) {
    return null;
  }

  // API key, Vertex AI, and ADC logins do not have consumer subscription quota buckets.
  if (status.method === 'api_key' || status.method === 'vertex_ai' || status.method === 'adc') {
    return 'no-plan';
  }

  const now = options.now ?? (() => new Date());
  const platform = options.platform ?? process.platform;
  const cliPath = options.cliPath ?? resolveGeminiCliPath(process.env.AGY_PATH, { platform });

  // Try the fast non-interactive JSON subcommand unless a caller explicitly
  // injected only `spawnPty` to test the legacy PTY path.
  const shouldTryJson = Boolean(options.runUsageCommand) || !options.spawnPty;
  if (shouldTryJson) {
    const runUsageCommand = options.runUsageCommand ?? defaultRunUsageCommand;
    const jsonTimeoutMs = options.jsonTimeoutMs ?? DEFAULT_JSON_TIMEOUT_MS;
    try {
      const jsonOutput = await runUsageCommand(cliPath, platform, jsonTimeoutMs);
      if (jsonOutput) {
        const parsed = parseGeminiUsageJsonOutput(jsonOutput, now());
        if (parsed) {
          return parsed;
        }
      }
    } catch {
      // Fall back to the interactive PTY probe below.
    }
  }

  const spawnPty = options.spawnPty ?? pty.spawn;
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const startupFallbackMs = options.startupFallbackMs ?? STARTUP_FALLBACK_MS;
  const autocompleteRetryMs = options.autocompleteRetryMs ?? AUTOCOMPLETE_RETRY_MS;
  const settleMs = options.settleMs ?? QUOTA_SETTLE_MS;

  const needsCmdWrapper = platform === 'win32' && !cliPath.toLowerCase().endsWith('.exe');
  const spawnFile = needsCmdWrapper ? (process.env.ComSpec || 'cmd.exe') : cliPath;
  const spawnArgs = needsCmdWrapper
    ? (cliPath.includes(' ') ? ['/d', '/s', '/c', `"${cliPath}"`] : ['/d', '/c', cliPath])
    : [];

  return new Promise<PlanUsage | null>((resolve) => {
    let settled = false;
    let commandSent = false;
    let buffer = '';
    let latestUsage: PlanUsage | null = null;
    let ptyProcess: IPty | null = null;
    let overallTimer: NodeJS.Timeout | null = null;
    let startupTimer: NodeJS.Timeout | null = null;
    let retryEnterTimer: NodeJS.Timeout | null = null;
    let settleTimer: NodeJS.Timeout | null = null;

    const cleanup = () => {
      if (overallTimer) clearTimeout(overallTimer);
      if (startupTimer) clearTimeout(startupTimer);
      if (retryEnterTimer) clearTimeout(retryEnterTimer);
      if (settleTimer) clearTimeout(settleTimer);
      overallTimer = null;
      startupTimer = null;
      retryEnterTimer = null;
      settleTimer = null;

      if (ptyProcess) {
        try {
          ptyProcess.write('/quit\r');
        } catch {
          // PTY may already be closed.
        }
        try {
          ptyProcess.kill();
        } catch {
          // Process already exited.
        }
        ptyProcess = null;
      }
    };

    const finish = (result: PlanUsage | null) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      if (result) {
        const meta = parseGeminiPlanMeta(buffer);
        if (meta.planLabel || meta.planTier || meta.isPaid !== null) {
          resolve({
            ...result,
            ...(meta.planLabel ? { planLabel: meta.planLabel } : {}),
            ...(meta.planTier ? { planTier: meta.planTier } : {}),
            ...(meta.isPaid !== null ? { isPaid: meta.isPaid } : {}),
          });
          return;
        }
      }
      resolve(result);
    };

    const sendStatsCommand = () => {
      if (settled || commandSent || !ptyProcess) {
        return;
      }
      commandSent = true;
      if (startupTimer) {
        clearTimeout(startupTimer);
        startupTimer = null;
      }
      try {
        ptyProcess.write('/usage\r');
      } catch {
        finish(null);
        return;
      }
      // In Ink's slash-command menu, the first Enter can accept autocomplete
      // instead of executing; send one extra Enter if no quota rows appear yet.
      retryEnterTimer = setTimeout(() => {
        if (!settled && !latestUsage && ptyProcess) {
          try {
            ptyProcess.write('\r');
          } catch {
            // Ignore write errors on closing PTY.
          }
        }
      }, autocompleteRetryMs);
    };

    overallTimer = setTimeout(() => {
      finish(latestUsage ?? parseGeminiStatsOutput(buffer, now()));
    }, timeoutMs);

    try {
      ptyProcess = spawnPty(spawnFile, spawnArgs, {
        name: 'xterm-256color',
        cols: 140,
        rows: 80,
        cwd: os.tmpdir(),
        env: buildProbeEnv(withCliDirOnPath(process.env, cliPath, platform)),
      });
    } catch {
      finish(null);
      return;
    }

    startupTimer = setTimeout(() => {
      sendStatsCommand();
    }, startupFallbackMs);

    ptyProcess.onData((chunk: string) => {
      if (settled) {
        return;
      }
      buffer = `${buffer}${chunk}`.slice(-MAX_BUFFER_CHARS);

      if (!commandSent) {
        const cleaned = stripTerminalOutput(buffer);
        if (isInteractivePromptReady(cleaned)) {
          sendStatsCommand();
        }
        return;
      }

      const parsed = parseGeminiStatsOutput(buffer, now());
      if (parsed) {
        latestUsage = parsed;
        if (retryEnterTimer) {
          clearTimeout(retryEnterTimer);
          retryEnterTimer = null;
        }
        if (settleTimer) {
          clearTimeout(settleTimer);
        }
        settleTimer = setTimeout(() => {
          finish(latestUsage);
        }, settleMs);
      }
    });

    ptyProcess.onExit(() => {
      finish(latestUsage ?? parseGeminiStatsOutput(buffer, now()));
    });
  });
}
