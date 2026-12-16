import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ClaudeProviderAuth } from '@/modules/providers/list/claude/claude-auth.provider.js';
import { startAcpRun } from '@/modules/providers/list/gemini/gemini-acp.run.js';
import { GeminiProviderAuth } from '@/modules/providers/list/gemini/gemini-auth.provider.js';
import { resolveGeminiCliPath } from '@/shared/gemini-cli-path.js';

export type AuxProviderMode = 'auto' | 'claude' | 'gemini';
export type EffectiveAuxProvider = 'claude' | 'gemini';

const READY_TTL_MS = 5 * 60_000;
let readyCache: { at: number; claude: boolean; gemini: boolean } = { at: 0, claude: true, gemini: false };
let readyInFlight: Promise<void> | null = null;

function refreshReadyProviders(): Promise<void> {
  if (readyInFlight) return readyInFlight;
  const claudeAuth = new ClaudeProviderAuth();
  const geminiAuth = new GeminiProviderAuth();
  // Defer past the caller's turn so synchronous CLI probes inside getStatus() do not block the hot call stack.
  readyInFlight = new Promise<void>((resolve) => {
    setImmediate(() => {
      void Promise.all([
        claudeAuth.getStatus().then((s) => Boolean(s.authenticated)).catch(() => false),
        geminiAuth.getStatus().then((s) => Boolean(s.authenticated)).catch(() => false),
      ])
        .then(([claude, gemini]) => {
          readyCache = { at: Date.now(), claude, gemini };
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
 * Shared public auxiliary AI selector (Claude first; falls back to Gemini when
 * Claude is not signed in and Gemini is ready). Used by OSS builds where the
 * proprietary secretary module is replaced by a lightweight stub.
 */
export function effectivePublicAuxProvider(): EffectiveAuxProvider {
  if (Date.now() - readyCache.at > READY_TTL_MS) {
    void refreshReadyProviders();
  }
  if (!readyCache.claude && readyCache.gemini) return 'gemini';
  return 'claude';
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
