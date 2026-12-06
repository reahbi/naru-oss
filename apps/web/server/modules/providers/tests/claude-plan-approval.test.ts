import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ClaudeSessionsProvider } from '@/modules/providers/list/claude/claude-sessions.provider.js';
import { CLAUDE_PREDEFINED_MODELS } from '@/modules/providers/list/claude/claude-models.provider.js';
import { queryClaudeSDK, resolveToolApproval } from '@/modules/providers/list/claude/claude-runtime.provider.js';
import type { NormalizedMessage, ProviderRuntimeContext } from '@/shared/types.js';

/**
 * naru: Claude slips into plan mode on its own mid-turn, and the CLI leaves the
 * session on `default` once the plan is approved — every tool after Build asked
 * again. Approving the plan now hands the session back to bypassPermissions, on
 * the CLI (`setMode`, which needs the launch flag) and in `canUseTool` itself.
 */

const SESSION_ID = 'app-plan-approval-session';
const NATIVE_ID = 'native-plan-approval-session';

type SdkOptions = {
  allowDangerouslySkipPermissions?: boolean;
  canUseTool: (
    toolName: string,
    input: Record<string, unknown>,
    context: { signal: AbortSignal },
  ) => Promise<Record<string, unknown>>;
};

async function withRun(
  runOptions: Record<string, unknown>,
  runTest: (harness: { sdkOptions: SdkOptions; sent: NormalizedMessage[] }) => Promise<void>,
): Promise<void> {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'claude-plan-approval-'));
  const sent: NormalizedMessage[] = [];
  const writer = { send: (message: NormalizedMessage) => { sent.push(message); }, userId: null };
  const sessions = new ClaudeSessionsProvider({ getLiveRunStartTime: () => null });

  let captured: SdkOptions | null = null;
  let endStream: () => void = () => {};
  const streamEnded = new Promise<void>((resolve) => { endStream = resolve; });

  const context: ProviderRuntimeContext = {
    resolveProviderSessionId: () => null,
    resolveResumeModel: async () => undefined,
    getProviderModels: async () => CLAUDE_PREDEFINED_MODELS as never,
    normalizeMessage: (raw, sessionId) => sessions.normalizeMessage(raw, sessionId),
    isProviderInstalled: async () => true,
    createQuery: ({ prompt, options }) => {
      captured = options as unknown as SdkOptions;
      void (async () => {
        for await (const _ of prompt) { /* drain stdin */ }
      })();
      const iterator = (async function* () {
        yield { type: 'system', subtype: 'init', session_id: NATIVE_ID };
        await streamEnded;
        yield { type: 'result', subtype: 'success', is_error: false, session_id: NATIVE_ID, result: '', duration_ms: 1, num_turns: 1 };
      })();
      return Object.assign(iterator, { interrupt: async () => undefined, close: () => undefined }) as never;
    },
  };

  try {
    const done = queryClaudeSDK('plan this', { sessionId: SESSION_ID, cwd, ...runOptions }, writer as never, context);
    for (let attempt = 0; attempt < 200 && !captured; attempt += 1) {
      await new Promise((resolve) => { setTimeout(resolve, 10); });
    }
    assert.ok(captured, 'the run never started a query');
    await runTest({ sdkOptions: captured, sent });
    endStream();
    await done;
  } finally {
    endStream();
    await rm(cwd, { recursive: true, force: true });
  }
}

const signal = () => new AbortController().signal;

/** Answers the permission request the pending `canUseTool` call just sent. */
async function approvePending(sent: NormalizedMessage[], from: number): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const request = sent.slice(from).find((message) => (message as { kind?: string }).kind === 'permission_request');
    if (request) {
      resolveToolApproval((request as unknown as { requestId: string }).requestId, { allow: true });
      return;
    }
    await new Promise((resolve) => { setTimeout(resolve, 10); });
  }
  assert.fail('no permission request arrived');
}

test('the launch lets the session be handed back to bypass later', async () => {
  await withRun({ permissionMode: 'default' }, async ({ sdkOptions }) => {
    assert.equal(sdkOptions.allowDangerouslySkipPermissions, true);
  });
});

test('approving a plan puts the session back on bypass, in the CLI and in canUseTool', async () => {
  await withRun({ permissionMode: 'default' }, async ({ sdkOptions, sent }) => {
    const planDecision = sdkOptions.canUseTool('ExitPlanMode', { plan: 'do the thing' }, { signal: signal() });
    await approvePending(sent, 0);
    assert.deepEqual(await planDecision, {
      behavior: 'allow',
      updatedInput: { plan: 'do the thing' },
      updatedPermissions: [{ type: 'setMode', mode: 'bypassPermissions', destination: 'session' }],
    });

    // Whatever mode the CLI itself lands on, the next tool is no longer asked about.
    const after = sent.length;
    assert.deepEqual(await sdkOptions.canUseTool('Bash', { command: 'ls' }, { signal: signal() }), {
      behavior: 'allow',
      updatedInput: { command: 'ls' },
    });
    assert.equal(
      sent.slice(after).some((message) => (message as { kind?: string }).kind === 'permission_request'),
      false,
      'the tool after an approved plan still asked',
    );
  });
});

test('a denied plan leaves the session asking', async () => {
  await withRun({ permissionMode: 'default' }, async ({ sdkOptions, sent }) => {
    const planDecision = sdkOptions.canUseTool('ExitPlanMode', { plan: 'nope' }, { signal: signal() });
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const request = sent.find((message) => (message as { kind?: string }).kind === 'permission_request');
      if (request) {
        resolveToolApproval((request as unknown as { requestId: string }).requestId, { allow: false, message: 'revise' });
        break;
      }
      await new Promise((resolve) => { setTimeout(resolve, 10); });
    }
    assert.deepEqual(await planDecision, { behavior: 'deny', message: 'revise' });

    const after = sent.length;
    const bashDecision = sdkOptions.canUseTool('Bash', { command: 'ls' }, { signal: signal() });
    await approvePending(sent, after);
    assert.deepEqual(await bashDecision, { behavior: 'allow', updatedInput: { command: 'ls' } });
  });
});
