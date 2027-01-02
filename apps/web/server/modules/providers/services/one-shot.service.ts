import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { query } from '@anthropic-ai/claude-agent-sdk';
import crossSpawn from 'cross-spawn';

import { resolveCodexSpawnSpec } from '@/modules/providers/list/codex/codex-app-server.run.js';
import { startAcpRun } from '@/modules/providers/list/gemini/gemini-acp.run.js';
import { acpModelIdsFor } from '@/modules/providers/list/gemini/gemini-runtime.provider.js';
import { resolveClaudeCodeExecutablePath } from '@/shared/claude-cli-path.js';
import { resolveGeminiCliPath } from '@/shared/gemini-cli-path.js';
import type { LLMProvider } from '@/shared/types.js';

/**
 * naru (docs/specs/handoff-summary.md §1.6): ask one AI one question, with no tools and nothing
 * kept, and get its answer as text. The prompt may be long (a whole conversation), so it never goes
 * on a command line (Windows stops at 32K characters):
 *
 * - Claude: the Agent SDK, no tools, no settings, not persisted (like the flow summary).
 * - Gemini: one `agy acp` run in a temporary folder; the agy conversation is deleted afterwards.
 * - Codex: the bundled `codex exec -` with the prompt on stdin, read-only and ephemeral (measured 2026-12-17:
 *   a 104K-character stdin prompt answered correctly on gpt-6-luna).
 */
export type OneShotInput = {
  provider: LLMProvider;
  /** The model as naru's picker names it; null or 'default'/'auto' keeps the AI's own default. */
  model: string | null;
  effort?: string | null;
  /** Codex service tier (`fast` / `ultrafast`), omitted when unset. */
  serviceTier?: 'fast' | 'ultrafast' | null;
  system: string;
  prompt: string;
  timeoutMs: number;
};

export type OneShotResult = { text: string; ms: number };

export type OneShotRunner = (input: OneShotInput) => Promise<OneShotResult>;

const isDefaultModel = (model: string | null | undefined) => !model || model === 'default' || model === 'auto';

async function runClaude(input: OneShotInput): Promise<string> {
  const executable = resolveClaudeCodeExecutablePath(process.env.CLAUDE_CLI_PATH);
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), input.timeoutMs);
  try {
    const run = query({
      prompt: input.prompt,
      options: {
        cwd: os.tmpdir(),
        env: { ...process.env },
        settingSources: [],
        persistSession: false,
        tools: [],
        maxTurns: 2,
        ...(isDefaultModel(input.model) ? {} : { model: input.model as string }),
        ...(input.effort ? { effort: input.effort as 'low' } : {}),
        systemPrompt: input.system,
        abortController: abort,
        ...(executable ? { pathToClaudeCodeExecutable: executable } : {}),
      },
    });
    for await (const message of run) {
      if (message.type !== 'result') continue;
      const result = message as unknown as { subtype: string; is_error?: boolean; result?: string; errors?: string[] };
      // A sign-in or plan failure is "success" with is_error and the notice as its result.
      if (result.is_error === true) throw new Error(`Claude: ${String(result.result ?? 'error').slice(0, 300)}`);
      if (result.subtype !== 'success') {
        throw new Error(`Claude ended with ${result.subtype}${result.errors?.length ? `: ${result.errors.join('; ')}` : ''}`);
      }
      return String(result.result ?? '');
    }
    throw new Error('Claude returned no result');
  } finally {
    clearTimeout(timer);
  }
}

/** Deletes a finished agy conversation (`clean` leaves its brain folder, measured by the secretary). */
function forgetAgyConversation(cliPath: string, id: string): void {
  if (!/^[0-9a-f-]{8,64}$/i.test(id)) return;
  const removeBrain = () => fs.rm(path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain', id), { recursive: true, force: true }, () => {});
  try {
    const child = crossSpawn(cliPath, ['conversations', 'clean', '-y', id], { env: process.env, stdio: 'ignore', windowsHide: true });
    child.on('exit', removeBrain);
    child.on('error', removeBrain);
  } catch {
    removeBrain();
  }
}

async function runGemini(input: OneShotInput): Promise<string> {
  const cliPath = resolveGeminiCliPath() ?? 'agy';
  const room = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-oneshot-gemini-'));
  let text = '';
  let conversationId = '';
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
      modelIds: acpModelIdsFor(input.model, input.effort ?? null),
      prompt: [{ type: 'text', text: input.prompt }],
      onUpdate: (update) => {
        if (update?.sessionUpdate === 'agent_message_chunk' && update?.content?.type === 'text' && typeof update.content.text === 'string') {
          text += update.content.text;
        }
      },
      onPermission: async () => null,
    });
    conversationId = run.sessionId;
    try {
      const result = await new Promise<{ stopReason: string }>((resolve, reject) => {
        timer = setTimeout(() => {
          void run.cancel().catch(() => {});
          reject(new Error(`Gemini did not answer within ${Math.round(input.timeoutMs / 1000)}s`));
        }, input.timeoutMs);
        run.done.then(resolve, reject);
      });
      if (result.stopReason === 'cancelled' && !text.trim()) throw new Error('Gemini stopped without an answer');
      return text;
    } finally {
      if (timer) clearTimeout(timer);
      run.close();
    }
  } finally {
    if (conversationId) setTimeout(() => forgetAgyConversation(cliPath, conversationId), 3_000).unref?.();
    fs.rm(room, { recursive: true, force: true }, () => {});
  }
}

async function runCodex(input: OneShotInput): Promise<string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-oneshot-codex-'));
  const outFile = path.join(dir, 'last.txt');
  try {
    const args = ['exec', '-s', 'read-only', '--skip-git-repo-check', '--ephemeral', '-o', outFile];
    if (!isDefaultModel(input.model)) args.push('-m', input.model as string);
    if (input.effort) args.push('-c', `model_reasoning_effort="${input.effort}"`);
    if (input.serviceTier) args.push('-c', `service_tier="${input.serviceTier}"`);
    args.push('-');
    await new Promise<void>((resolve, reject) => {
      // The Codex bundled with naru, as conversations run it (PATH may have none; Windows' codex.cmd needs a shell).
      // CODEX_HOME and the rest of the environment pass through.
      const spec = resolveCodexSpawnSpec(args, process.env);
      const child = crossSpawn(spec.command, spec.args, { cwd: dir, env: spec.env, stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
      let stderr = '';
      child.stderr?.on('data', (chunk) => { stderr = (stderr + String(chunk)).slice(-2000); });
      const timer = setTimeout(() => child.kill(), input.timeoutMs);
      child.on('error', (error) => { clearTimeout(timer); reject(error); });
      child.on('exit', (code, signal) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else if (signal) reject(new Error(`Codex did not answer within ${Math.round(input.timeoutMs / 1000)}s`));
        else reject(new Error(`codex exec ended with ${code}: ${stderr.trim().split('\n').filter((line) => /error/i.test(line)).slice(-1)[0] ?? stderr.trim().split('\n').slice(-1)[0] ?? ''}`));
      });
      child.stdin?.on('error', () => {});
      child.stdin?.end(`${input.system}\n\n${input.prompt}`);
    });
    return fs.readFileSync(outFile, 'utf8');
  } finally {
    fs.rm(dir, { recursive: true, force: true }, () => {});
  }
}

export const runOneShot: OneShotRunner = async (input) => {
  const startedAt = Date.now();
  let text: string;
  if (input.provider === 'claude') text = await runClaude(input);
  else if (input.provider === 'gemini') text = await runGemini(input);
  else if (input.provider === 'codex') text = await runCodex(input);
  else throw new Error(`${input.provider} cannot answer a one-off question here`);
  const trimmed = text.trim();
  if (!trimmed) throw new Error(`${input.provider} returned an empty answer`);
  return { text: trimmed, ms: Date.now() - startedAt };
};
