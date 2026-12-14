import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  buildWarmFingerprint,
  claudeWarmHold,
  claudeWarmHoldTtlMs,
  createClaudeWarmHoldManager,
  isClaudeWarmHoldEnabled,
  isWarmHoldEligible,
} from '@/shared/claude-warm-hold.js';
import { CLAUDE_PREDEFINED_MODELS } from '@/modules/providers/list/claude/claude-models.provider.js';
import {
  claudeRuntime,
  continueHeldClaudeSDKSession,
  listClaudeSDKBackgroundWork,
  queryClaudeSDK,
} from '@/modules/providers/list/claude/claude-runtime.provider.js';
import { ClaudeSessionsProvider } from '@/modules/providers/list/claude/claude-sessions.provider.js';
import type { NormalizedMessage, ProviderRuntimeContext } from '@/shared/types.js';

const baseInput = () => ({
  model: 'claude-sonnet-5-5',
  effort: 'medium',
  permissionMode: 'bypassPermissions',
  cwd: '/work/proj',
  autoCompactAt: 367000,
  toolsSettings: { skipPermissions: true, allowedTools: ['Read', 'Edit'], disallowedTools: [] },
  gateway: null,
  mcpStamp: '1700000:1234',
});

test('warm hold enforces MAX=1 eviction, exact hit reuse, and telemetry latency tracking', () => {
  let clock = 1_000_000;
  const logs: string[] = [];
  const mgr = createClaudeWarmHoldManager({ log: (l) => logs.push(l), now: () => clock });
  const released: string[] = [];

  const fpA = buildWarmFingerprint(baseInput(), mgr.getEpoch());
  assert.equal(mgr.enterWarmHold({ sessionId: 'sess-a', fingerprint: fpA, release: () => released.push('a') }), true);
  assert.equal(mgr.isWarmHeld('sess-a'), true);

  // Entering session B immediately evicts session A so RAM stays capped at 1 idle process.
  clock += 5_000;
  const fpB = buildWarmFingerprint({ ...baseInput(), cwd: '/work/proj-b' }, mgr.getEpoch());
  assert.equal(mgr.enterWarmHold({ sessionId: 'sess-b', fingerprint: fpB, release: () => released.push('b') }), true);
  assert.deepEqual(released, ['a']);
  assert.equal(mgr.isWarmHeld('sess-a'), false);
  assert.equal(mgr.isWarmHeld('sess-b'), true);

  // Matching follow-up turn reuses session B (hit).
  clock += 10_000;
  const reuse = mgr.checkWarmReuse('sess-b', buildWarmFingerprint({ ...baseInput(), cwd: '/work/proj-b' }, mgr.getEpoch()), {});
  assert.deepEqual(reuse, { ok: true, turnsServed: 2 });
  assert.equal(mgr.isWarmHeld('sess-b'), false);

  mgr.recordFirstToken(false, 2400);
  mgr.recordFirstToken(true, 620);

  const stats = mgr.getStats();
  assert.equal(stats.holds, 2);
  assert.equal(stats.hits, 1);
  assert.equal(stats.misses, 0);
  assert.equal(stats.releases.evicted_by_other, 1);
  assert.equal(stats.firstTokenMs.coldAvgMs, 2400);
  assert.equal(stats.firstTokenMs.warmAvgMs, 620);
  assert.ok(logs.some((l) => l.includes('[claude-warm] hit session=sess-b')));
});

test('any fingerprint mismatch (model, effort, permission, cwd, compact, tools, gateway, mcp) releases and falls back to cold spawn', () => {
  const cases: Array<[string, Record<string, unknown>]> = [
    ['model_changed', { model: 'claude-opus-5-5' }],
    ['effort_changed', { effort: 'high' }],
    ['permission_changed', { permissionMode: 'default' }],
    ['cwd_changed', { cwd: '/work/other' }],
    ['compact_changed', { autoCompactAt: 500000 }],
    ['tools_changed', { toolsSettings: { skipPermissions: false, allowedTools: ['Read'], disallowedTools: ['Bash'] } }],
    ['gateway_changed', { gateway: { baseUrl: 'http://127.0.0.1:8080' } }],
    ['mcp_changed', { mcpStamp: '1700999:9999' }],
  ];

  for (const [expectedReason, override] of cases) {
    const mgr = createClaudeWarmHoldManager({ log: () => {} });
    let closed = false;
    mgr.enterWarmHold({
      sessionId: 's1',
      fingerprint: buildWarmFingerprint(baseInput(), mgr.getEpoch()),
      release: () => { closed = true; },
    });
    const res = mgr.checkWarmReuse('s1', buildWarmFingerprint({ ...baseInput(), ...override }, mgr.getEpoch()), {});
    assert.deepEqual(res, { ok: false, reason: expectedReason });
    assert.equal(closed, true, `expected held process to close on ${expectedReason}`);
    assert.equal(mgr.isWarmHeld('s1'), false);
    assert.equal(mgr.getStats().missReasons[expectedReason], 1);
  }
});

test('invalidateAll releases warm hold immediately on account switch, memory change, or shutdown', () => {
  const mgr = createClaudeWarmHoldManager({ log: () => {} });
  let closed = 0;
  const epochBefore = mgr.getEpoch();
  mgr.enterWarmHold({
    sessionId: 's1',
    fingerprint: buildWarmFingerprint(baseInput(), epochBefore),
    release: () => { closed += 1; },
  });

  assert.equal(mgr.invalidateAll('account_switched'), true);
  assert.equal(closed, 1);
  assert.equal(mgr.isWarmHeld('s1'), false);
  assert.equal(mgr.getEpoch(), epochBefore + 1);
  assert.equal(mgr.getStats().releases.account_switched, 1);
});

test('special runs and env kill-switch never enter or reuse warm holds', () => {
  assert.equal(isWarmHoldEligible({}), true);
  assert.equal(isWarmHoldEligible({ naruSubagent: true }), false);
  assert.equal(isWarmHoldEligible({ naruRunModelOnly: true }), false);
  assert.equal(isWarmHoldEligible({ naruMailboxItemId: 'm1' }), false);
  assert.equal(isWarmHoldEligible({ naruTargetAccountId: 'acc-2' }), false);
  assert.equal(isWarmHoldEligible({ accountId: 'acc-2' }), false);

  assert.equal(isClaudeWarmHoldEnabled({}), true);
  assert.equal(isClaudeWarmHoldEnabled({ NARU_CLAUDE_WARM_HOLD: '0' }), false);
  assert.equal(isClaudeWarmHoldEnabled({ NARU_CLAUDE_WARM_HOLD: 'false' }), false);
  assert.equal(claudeWarmHoldTtlMs({}), 120_000);
  assert.equal(claudeWarmHoldTtlMs({ NARU_CLAUDE_WARM_HOLD_MS: '30000' }), 30_000);
  assert.equal(claudeWarmHoldTtlMs({ NARU_CLAUDE_WARM_HOLD_MS: '100' }), 5_000);
});

function createScriptedSdk() {
  const queue: Array<Record<string, unknown> | null> = [];
  let wake: (() => void) | null = null;
  let released = false;
  const prompts: string[] = [];

  const createQuery: NonNullable<ProviderRuntimeContext['createQuery']> = ({ prompt }) => {
    void (async () => {
      for await (const record of prompt) {
        const content = (record as { message?: { content?: unknown } })?.message?.content;
        prompts.push(typeof content === 'string' ? content : JSON.stringify(content));
      }
      released = true;
    })();
    const iterator = (async function* () {
      for (;;) {
        if (queue.length === 0) {
          await new Promise<void>((resolve) => { wake = resolve; });
          wake = null;
          continue;
        }
        const next = queue.shift();
        if (next === null || next === undefined) return;
        yield next;
      }
    })();
    return Object.assign(iterator, { interrupt: async () => {}, stopTask: async () => {} });
  };

  return {
    createQuery,
    emit: (msg: Record<string, unknown>) => { queue.push(msg); wake?.(); },
    end: () => { queue.push(null); wake?.(); },
    released: () => released,
    prompts,
  };
}

const settle = () => new Promise((resolve) => { setTimeout(resolve, 20); });
async function waitFor(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 150 && !condition(); i += 1) await settle();
  assert.ok(condition(), 'condition never became true');
}

test('end-to-end queryClaudeSDK warm-holds an idle turn, reuses on matching follow-up, and falls back on model change', async () => {
  claudeWarmHold.resetForTests();
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'claude-warm-e2e-'));
  const sdk = createScriptedSdk();
  const sent: NormalizedMessage[] = [];
  const sessions = new ClaudeSessionsProvider({ getLiveRunStartTime: () => null });
  const context: ProviderRuntimeContext = {
    resolveProviderSessionId: () => null,
    resolveResumeModel: async () => undefined,
    getProviderModels: async () => CLAUDE_PREDEFINED_MODELS as never,
    normalizeMessage: (raw, sessionId) => sessions.normalizeMessage(raw, sessionId),
    isProviderInstalled: async () => true,
    createQuery: sdk.createQuery,
  };
  const sessionId = 'warm-e2e-session';
  const nativeId = 'native-warm-e2e';
  const turnOptions = { sessionId, cwd, model: 'claude-sonnet-5-5', effort: 'medium', permissionMode: 'bypassPermissions' };

  try {
    const run = queryClaudeSDK('first turn', turnOptions, { send: (m: NormalizedMessage) => sent.push(m), userId: null } as never, context);
    sdk.emit({ type: 'system', subtype: 'init', session_id: nativeId });
    sdk.emit({ type: 'assistant', session_id: nativeId, parent_tool_use_id: null, message: { role: 'assistant', content: [{ type: 'text', text: 'hello 1' }] } });
    sdk.emit({ type: 'result', subtype: 'success', session_id: nativeId, result: 'hello 1', duration_ms: 1, num_turns: 1 });
    await waitFor(() => sent.filter((m) => m.kind === 'complete').length === 1);

    // Idle process is warm-held, NEVER reported as background work.
    assert.equal(claudeRuntime.hasWarmHold(sessionId), true);
    assert.deepEqual(listClaudeSDKBackgroundWork(), []);
    assert.equal(sdk.released(), false);

    // Matching follow-up reuses the exact same process stdin.
    const reused = await continueHeldClaudeSDKSession(sessionId, 'second turn', turnOptions);
    assert.ok(reused?.uuid);
    await waitFor(() => sdk.prompts.length === 2);
    assert.equal(sdk.prompts[1], 'second turn');
    assert.equal(claudeRuntime.hasWarmHold(sessionId), false);

    sdk.emit({ type: 'assistant', session_id: nativeId, parent_tool_use_id: null, message: { role: 'assistant', content: [{ type: 'text', text: 'hello 2' }] } });
    sdk.emit({ type: 'result', subtype: 'success', session_id: nativeId, result: 'hello 2', duration_ms: 1, num_turns: 2 });
    await waitFor(() => sent.filter((m) => m.kind === 'complete').length === 2);
    assert.equal(claudeRuntime.hasWarmHold(sessionId), true);

    const stats = claudeWarmHold.getStats();
    assert.equal(stats.hits, 1);
    assert.equal(stats.firstTokenMs.coldCount, 1);
    assert.equal(stats.firstTokenMs.warmCount, 1);
    assert.equal(stats.activeWarm?.turnsServed, 2);

    // Model change triggers fingerprint miss, closes warm stdin, and returns null for cold fallback.
    const missed = await continueHeldClaudeSDKSession(sessionId, 'third turn', { ...turnOptions, model: 'claude-opus-5-5' });
    assert.equal(missed, null);
    await waitFor(() => sdk.released());
    assert.equal(claudeRuntime.hasWarmHold(sessionId), false);
    assert.equal(claudeWarmHold.getStats().missReasons.model_changed, 1);

    sdk.end();
    await run;
  } finally {
    claudeWarmHold.resetForTests();
    await rm(cwd, { recursive: true, force: true });
  }
});
