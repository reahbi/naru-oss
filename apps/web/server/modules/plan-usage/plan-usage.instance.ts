import os from 'node:os';

import { query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';

import { appConfigDb } from '@/modules/database/index.js';
import { resolveClaudeCodeExecutablePath } from '@/shared/claude-cli-path.js';

import { probeCodexPlanUsage } from './codex-plan-usage.js';
import { probeGeminiPlanUsage } from './gemini-plan-usage.js';
import {
  createPlanUsageService,
  normalizePlanUsage,
  usageReaderOf,
  type PlanUsage,
  type PlanUsageState,
  type RawUsageResponse,
} from './plan-usage.service.js';

const CONFIG_KEY = 'naru_plan_usage';
const GEMINI_CONFIG_KEY = 'naru_gemini_plan_usage';
const CODEX_CONFIG_KEY = 'naru_codex_plan_usage';
const PROBE_TIMEOUT_MS = 20_000;

type UsageRecordedListener = (usage: PlanUsage) => void;
const usageRecordedListeners: Partial<Record<'claude' | 'gemini', UsageRecordedListener>> = {};

export function setPlanUsageRecordedListener(
  provider: 'claude' | 'gemini',
  listener: UsageRecordedListener | null,
): void {
  if (listener) {
    usageRecordedListeners[provider] = listener;
  } else {
    delete usageRecordedListeners[provider];
  }
}

/**
 * Starts Claude with a prompt that never comes, asks `/usage` until the
 * process has read the usage endpoint (null for the first second or two), then
 * closes it. No settings are loaded (so no hooks run) and nothing is written to
 * ~/.claude/projects.
 */
async function probeUsage(): Promise<RawUsageResponse> {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  // Ends (with no message) once the probe is done, so the process exits.
  const noPrompt = {
    [Symbol.asyncIterator]: () => ({ next: () => gate.then(() => ({ done: true as const, value: undefined })) }),
  } as AsyncIterable<SDKUserMessage>;
  const executable = resolveClaudeCodeExecutablePath(process.env.CLAUDE_CLI_PATH);
  const instance = query({
    prompt: noPrompt,
    options: {
      cwd: os.tmpdir(),
      env: { ...process.env },
      settingSources: [],
      persistSession: false,
      ...(executable ? { pathToClaudeCodeExecutable: executable } : {}),
    },
  });
  const read = usageReaderOf(instance);
  const deadline = Date.now() + PROBE_TIMEOUT_MS;
  let last: RawUsageResponse = null;
  try {
    if (!read) return null;
    while (Date.now() < deadline) {
      try {
        last = await read();
        if (normalizePlanUsage(last)) return last;
      } catch {
        // the process is still starting
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    return last;
  } finally {
    release();
    instance.close();
  }
}

export const planUsage = createPlanUsageService({
  probe: probeUsage,
  keepModelsUntilReset: true,
  onRecorded: (usage) => usageRecordedListeners.claude?.(usage),
  store: {
    load: () => {
      const raw = appConfigDb.get(CONFIG_KEY);
      return raw ? JSON.parse(raw) as PlanUsageState : null;
    },
    save: (state) => appConfigDb.set(CONFIG_KEY, JSON.stringify(state)),
    clear: () => appConfigDb.delete(CONFIG_KEY),
  },
});

export const geminiPlanUsage = createPlanUsageService({
  probe: () => probeGeminiPlanUsage(),
  // naru: `agy usage --json` fetches quota without spawning an interactive TUI,
  // so Gemini can refresh automatically on stale reads like Claude/Codex and
  // immediately after every turn (via `refreshInBackground({ force: true })`).
  probeOnRead: true,
  staleMs: 5 * 60_000,
  minProbeIntervalMs: 60_000,
  onRecorded: (usage) => usageRecordedListeners.gemini?.(usage),
  normalize: (response) => {
    if (response === 'no-plan') return 'no-plan';
    if (response && typeof response === 'object' && 'models' in response) {
      return response as PlanUsage;
    }
    return null;
  },
  defaultWaitMs: 15_000,
  store: {
    load: () => {
      const raw = appConfigDb.get(GEMINI_CONFIG_KEY);
      return raw ? JSON.parse(raw) as PlanUsageState : null;
    },
    save: (state) => appConfigDb.set(GEMINI_CONFIG_KEY, JSON.stringify(state)),
    clear: () => appConfigDb.delete(GEMINI_CONFIG_KEY),
  },
});

export const codexPlanUsage = createPlanUsageService({
  probe: () => probeCodexPlanUsage(),
  staleMs: 5 * 60_000,
  minProbeIntervalMs: 2 * 60_000,
  defaultWaitMs: 8_000,
  normalize: (response) => {
    if (response === 'no-plan') return 'no-plan';
    if (response && typeof response === 'object' && 'models' in response) {
      return response as PlanUsage;
    }
    return null;
  },
  store: {
    load: () => {
      const raw = appConfigDb.get(CODEX_CONFIG_KEY);
      return raw ? JSON.parse(raw) as PlanUsageState : null;
    },
    save: (state) => appConfigDb.set(CODEX_CONFIG_KEY, JSON.stringify(state)),
    clear: () => appConfigDb.delete(CODEX_CONFIG_KEY),
  },
});
