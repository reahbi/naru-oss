import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ClaudeProviderAuth } from '@/modules/providers/list/claude/claude-auth.provider.js';
import { CodexProviderAuth } from '@/modules/providers/list/codex/codex-auth.provider.js';
import { startAcpRun } from '@/modules/providers/list/gemini/gemini-acp.run.js';
import { GeminiProviderAuth } from '@/modules/providers/list/gemini/gemini-auth.provider.js';
import { isAuxBenched, orderAuxProviders, readPreferredAuxAi } from '@/modules/providers/services/aux-health.js';
import { resolveGeminiCliPath } from '@/shared/gemini-cli-path.js';

export type AuxProviderMode = 'auto' | 'claude' | 'gemini' | 'codex';
export type EffectiveAuxProvider = 'claude' | 'gemini' | 'codex';

const READY_TTL_MS = 5 * 60_000;
let readyCache: { at: number; claude: boolean; gemini: boolean; codex: boolean } = { at: 0, claude: true, gemini: false, codex: false };
let readyInFlight: Promise<void> | null = null;

function refreshReadyProviders(): Promise<void> {
  if (readyInFlight) return readyInFlight;
  const claudeAuth = new ClaudeProviderAuth();
  const geminiAuth = new GeminiProviderAuth();
  const codexAuth = new CodexProviderAuth();
  // Defer past the caller's turn so synchronous CLI probes inside getStatus() do not block the hot call stack.
  readyInFlight = new Promise<void>((resolve) => {
    setImmediate(() => {
      void Promise.all([
        claudeAuth.getStatus().then((s) => Boolean(s.authenticated)).catch(() => false),
        geminiAuth.getStatus().then((s) => Boolean(s.authenticated)).catch(() => false),
        codexAuth.getStatus().then((s) => Boolean(s.installed && s.authenticated)).catch(() => false),
      ])
        .then(([claude, gemini, codex]) => {
          readyCache = { at: Date.now(), claude, gemini, codex };
        })
        .finally(() => {
          readyInFlight = null;
          resolve();
        });
    });
  });
  return readyInFlight;
}

/** Ensures the initial provider readiness check has completed at least once (used by OSS builds). */
export async function ensurePublicReadyProviders(): Promise<void> {
  if (readyCache.at > 0 && Date.now() - readyCache.at <= READY_TTL_MS) return;
  await refreshReadyProviders();
}

/**
 * Shared public auxiliary AI selector, used by OSS builds where the proprietary
 * secretary module is replaced by a lightweight stub: the new-chat default AI
 * first, then Claude → Gemini → Codex, skipping one that has just been failing
 * (aux-health — a lapsed plan keeps its login but every call fails).
 */
export function effectivePublicAuxProvider(): EffectiveAuxProvider {
  if (Date.now() - readyCache.at > READY_TTL_MS) {
    void refreshReadyProviders();
  }
  const ready = new Set<string>((['claude', 'gemini', 'codex'] as const).filter((id) => readyCache[id]));
  return orderAuxProviders({ mode: 'auto', ready, preferred: readPreferredAuxAi(), benched: (p) => isAuxBenched(p) })[0];
}

/**
 * Runs a single tool-free Gemini (`agy acp`) summary call for flow summaries and
 * daily digests when the server runs without the secretary resident-brain pool.
 */
export async function runPublicFlowSummaryWithGemini(input: {
  system: string;
  prompt: string;
  model: string;
  timeoutMs: number;
}): Promise<{ text: string; usage?: { input?: number; output?: number; cacheRead?: number } | null }> {
  const cliPath = resolveGeminiCliPath() ?? 'agy';
  const room = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-aux-gemini-'));
  let text = '';
  let timer: NodeJS.Timeout | null = null;
  try {
    const run = await startAcpRun({
      cliPath,
      env: process.env,
      cwd: room,
      resumeId: null,
      mcpServers: [],
      systemAppend: input.system,
      modeId: null,
      modelIds: input.model ? [input.model] : [],
      prompt: [{ type: 'text', text: input.prompt }],
      onUpdate: (update) => {
        if (update?.sessionUpdate === 'agent_message_chunk' && update?.content?.type === 'text' && typeof update.content.text === 'string') {
          text += update.content.text;
        }
      },
      onPermission: async () => null,
    });
    try {
      const result = await new Promise<{ usage: Record<string, unknown> | null }>((resolve, reject) => {
        timer = setTimeout(() => {
          void run.cancel().catch(() => {});
          run.close();
          reject(new Error(`Gemini summary timed out after ${input.timeoutMs}ms`));
        }, input.timeoutMs);
        run.done.then(
          (res) => resolve({ usage: (res.usage ?? null) as Record<string, unknown> | null }),
          (err) => reject(err),
        );
      });
      const u = result.usage;
      const usage = u && typeof u === 'object'
        ? {
            input: typeof u.inputTokens === 'number' ? u.inputTokens : undefined,
            output: typeof u.outputTokens === 'number' ? u.outputTokens : undefined,
            cacheRead: typeof u.cachedReadTokens === 'number' ? u.cachedReadTokens : undefined,
          }
        : null;
      return { text: text.trim(), usage };
    } finally {
      if (timer) clearTimeout(timer);
      run.close();
    }
  } finally {
    try {
      fs.rmSync(room, { recursive: true, force: true });
    } catch {
      // Ignore temporary room cleanup failures.
    }
  }
}
