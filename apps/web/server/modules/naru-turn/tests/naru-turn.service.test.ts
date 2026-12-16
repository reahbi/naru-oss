import assert from 'node:assert/strict';
import test from 'node:test';

import { createInflightFeature } from '@/modules/naru-turn/features/inflight.feature.js';
import { createLimitResumeFeature, nextQuotaResetMs } from '@/modules/naru-turn/features/limit-resume.feature.js';
import { createSettledFeature } from '@/modules/naru-turn/features/settled.feature.js';
import { createNaruTurnRunner } from '@/modules/naru-turn/naru-turn.service.js';
import type { TurnFeature } from '@/modules/naru-turn/naru-turn.types.js';
import { createTurnText } from '@/modules/naru-turn/turn-text.js';
import { isCodexUsageLimitStop } from '@/modules/providers/list/codex/codex-runtime.provider.js';
import type { NormalizedMessage, ProviderRuntimeContext, ProviderRuntimeWriter } from '@/shared/types.js';

const baseContext = {} as ProviderRuntimeContext;

function makeWriter() {
  const sent: unknown[] = [];
  const writer = {
    sent,
    userId: 7,
    isWebSocketWriter: true,
    id: 'w1',
    send(data: unknown) { sent.push(data); },
    setSessionId(this: { id: string }, sessionId: string) { return `${this.id}:${sessionId}`; },
  };
  return writer;
}

function recorder(providers: string[] = ['codex', 'gemini']) {
  const calls: string[] = [];
  const feature: TurnFeature = {
    id: 'settled',
    providers: new Set(providers as never[]),
    onTurnStart: (_ctx, turn) => { calls.push(`start:${turn.index}`); },
    onMessage: (_ctx, _turn, msg) => { calls.push(`msg:${msg.kind}`); },
    onTurnSettled: (_ctx, turn, info) => { calls.push(`settled:${info.outcome}:${info.limit ? 'limit' : '-'}:${turn.text()}`); },
    onRunEnd: (_ctx, info) => { calls.push(`end:${info.aborted ? 'aborted' : 'ok'}`); },
  };
  return { calls, feature };
}

const msg = (fields: Partial<NormalizedMessage>) => ({ sessionId: 's', timestamp: '', provider: 'codex', ...fields }) as NormalizedMessage;
const chat = { sessionId: 'app-1', naruPurpose: 'chat', cwd: '/p', permissionMode: 'bypassPermissions', model: 'm', extra: 'not carried' };

test('a runtime no piece handles (Claude until T5) and a utility run go straight through, writer untouched', async () => {
  const { calls, feature } = recorder();
  const runner = createNaruTurnRunner({ features: [feature], isRegistered: () => true });
  const writer = makeWriter();
  let seen: ProviderRuntimeWriter | null = null;
  let seenContext: ProviderRuntimeContext | null = null;
  await runner.run({ provider: 'claude', command: 'hi', options: chat, writer, context: baseContext, invoke: async (w, c) => { seen = w; seenContext = c; } });
  assert.equal(seen, writer);
  assert.equal(seenContext!.naru!.handles('inflight'), false);
  await runner.run({ provider: 'codex', command: 'hi', options: { sessionId: 'x' }, writer, context: baseContext, invoke: async (w) => { seen = w; } });
  assert.equal(seen, writer);
  assert.deepEqual(calls, []);
});

test('a one-turn run ends from its result: complete exitCode 0 is done, text is gathered, hooks run in order', async () => {
  const { calls, feature } = recorder();
  const runner = createNaruTurnRunner({ features: [feature], isRegistered: () => true });
  const writer = makeWriter();
  await runner.run({
    provider: 'codex', command: 'hi', options: chat, writer, context: baseContext,
    invoke: async (w, c) => {
      assert.equal(c.naru!.handles('settled'), true);
      assert.equal(c.naru!.handles('inflight'), false);
      w.send(msg({ kind: 'text', role: 'assistant', content: 'Hello' }));
      w.send(JSON.stringify(msg({ kind: 'complete', exitCode: 0 } as never)));
    },
  });
  assert.deepEqual(calls, ['start:0', 'msg:text', 'msg:complete', 'settled:done:-:Hello', 'end:ok']);
  assert.equal(writer.sent.length, 2, 'every message still reaches the real writer');
  assert.deepEqual(runner.openSessionIds(), []);
});

test('the proxied writer keeps every property and method of the real one', async () => {
  const runner = createNaruTurnRunner({ features: [recorder().feature], isRegistered: () => true });
  const writer = makeWriter();
  await runner.run({
    provider: 'gemini', command: 'hi', options: chat, writer, context: baseContext,
    invoke: async (w) => {
      assert.notEqual(w, writer);
      assert.equal(w.userId, 7);
      assert.equal(w.isWebSocketWriter, true);
      assert.equal(w.setSessionId!('abc'), 'w1:abc', 'methods stay bound to the real writer');
    },
  });
});

test('a run that throws is failed and still throws; an abort mark makes it aborted', async () => {
  const { calls, feature } = recorder();
  const runner = createNaruTurnRunner({ features: [feature], isRegistered: () => true });
  await assert.rejects(runner.run({ provider: 'gemini', command: 'x', options: chat, writer: makeWriter(), context: baseContext, invoke: async () => { throw new Error('boom'); } }), /boom/);
  assert.ok(calls.includes('settled:failed:-:'));

  calls.length = 0;
  await assert.rejects(runner.run({
    provider: 'gemini', command: 'x', options: chat, writer: makeWriter(), context: baseContext,
    invoke: async () => { runner.markAborted('app-1'); throw new Error('Antigravity CLI process was terminated'); },
  }));
  assert.deepEqual(calls.filter((c) => c.startsWith('settled') || c.startsWith('end')), ['settled:aborted:-:', 'end:aborted']);
});

test('a settled signal from the runtime wins, carries the limit, and the run end does not settle again', async () => {
  const { calls, feature } = recorder();
  const runner = createNaruTurnRunner({ features: [feature], isRegistered: () => true });
  await runner.run({
    provider: 'codex', command: 'x', options: chat, writer: makeWriter(), context: baseContext,
    invoke: async (w, c) => {
      c.turn!.settled({ outcome: 'failed', limit: { stopped: true, window: null, resetsAtMs: null } });
      w.send(msg({ kind: 'complete', exitCode: 1 } as never));
    },
  });
  assert.deepEqual(calls.filter((c) => c.startsWith('settled')), ['settled:failed:limit:']);
});

test('started() opens a new turn in the same run (held-process runtimes)', async () => {
  const { calls, feature } = recorder();
  const runner = createNaruTurnRunner({ features: [feature], isRegistered: () => true });
  await runner.run({
    provider: 'codex', command: 'x', options: chat, writer: makeWriter(), context: baseContext,
    invoke: async (w, c) => {
      w.send(msg({ kind: 'text', role: 'assistant', content: 'one' }));
      c.turn!.settled({ outcome: 'done' });
      c.turn!.started({ kind: 'held', prompt: 'next', voice: false });
      w.send(msg({ kind: 'stream_delta', content: 'tw' }));
      w.send(msg({ kind: 'stream_delta', content: 'o' }));
    },
  });
  assert.deepEqual(calls.filter((c) => /^(start|settled)/.test(c)), ['start:0', 'settled:done:-:one', 'start:1', 'settled:failed:-:two']);
});

test('turn text: deltas alone are the text, a text replaces the deltas before it, user rows are left out', () => {
  const t = createTurnText();
  t.push(msg({ kind: 'stream_delta', content: 'Hel' }));
  t.push(msg({ kind: 'stream_delta', content: 'lo' }));
  t.push(msg({ kind: 'text', role: 'assistant', content: 'Hello' }));
  t.push(msg({ kind: 'text', role: 'user', content: 'ignored' }));
  t.push(msg({ kind: 'stream_delta', content: 'more' }));
  assert.equal(t.text(), 'Hello\nmore');
});

test('settled piece: reports registered projects only, never a limit stop or a silent turn', async () => {
  const reports: unknown[] = [];
  const feature = createSettledFeature(['codex'], (turn) => { reports.push(turn); });
  for (const [registered, settle] of [
    [true, null], [false, null], [true, { outcome: 'failed', limit: { stopped: true } }], [true, { outcome: 'silent' }],
  ] as const) {
    const runner = createNaruTurnRunner({ features: [feature], isRegistered: () => registered });
    await runner.run({
      provider: 'codex', command: 'x', options: chat, writer: makeWriter(), context: baseContext,
      invoke: async (w, c) => {
        w.send(msg({ kind: 'text', role: 'assistant', content: 'done it' }));
        if (settle) c.turn!.settled(settle as never);
        w.send(msg({ kind: 'complete', exitCode: 0 } as never));
      },
    });
  }
  assert.equal(reports.length, 1);
  assert.deepEqual({ ...(reports[0] as object), startedAt: 0, endedAt: 0 }, { sessionId: 'app-1', outcome: 'done', fullText: 'done it', startedAt: 0, endedAt: 0 });
});

test('inflight piece: recorded at the first turn with the carried options, cleared once when it ends', async () => {
  const ops: string[] = [];
  const store = {
    start: (input: { sessionId: string; userId: number; options: unknown }) => { ops.push(`start:${input.sessionId}:${input.userId}:${JSON.stringify(input.options)}`); },
    finish: (sessionId: string) => { ops.push(`finish:${sessionId}`); },
  };
  const runner = createNaruTurnRunner({ features: [createInflightFeature(['codex'], store, () => 0)], isRegistered: () => false });
  await runner.run({ provider: 'codex', command: 'x', options: chat, writer: makeWriter(), context: baseContext, invoke: async () => {} });
  assert.deepEqual(ops, ['start:app-1:7:{"permissionMode":"bypassPermissions","model":"m"}', 'finish:app-1']);
});

// naru (2026-12-16): a queued or steered message that went first after a restart
// cancels the turn-recovery "이어서"; the recovery run itself does not.
test('inflight piece: a new run cancels the session\'s waiting turn-recovery resume, the recovery run does not', async () => {
  const cancelled: string[] = [];
  const store = { start: () => {}, finish: () => {} };
  const runWith = async (options: Record<string, unknown>) => {
    const runner = createNaruTurnRunner({ features: [createInflightFeature(['codex'], store, (sessionId) => { cancelled.push(sessionId); return 1; })], isRegistered: () => false });
    await runner.run({ provider: 'codex', command: 'x', options, writer: makeWriter(), context: baseContext, invoke: async () => {} });
  };
  await runWith(chat);
  assert.deepEqual(cancelled, ['app-1']);
  await runWith({ ...chat, naruAuto: 'turn_recovery', naruAutoAttempt: 1 });
  assert.deepEqual(cancelled, ['app-1'], 'the recovery run keeps going');
  await runWith({ ...chat, naruAuto: 'rate_limit_resume', naruAutoAttempt: 1 });
  assert.deepEqual(cancelled, ['app-1', 'app-1']);
});

test('limit piece: asks the runtime usage for the reset when the stop names none, schedules 이어서, notices when it cannot', async () => {
  const created: Array<{ content: string; scheduledFor: Date; options: unknown }> = [];
  const failed: string[] = [];
  const resetAt = Date.now() + 2 * 3600_000;
  const make = (resolver: () => Promise<number | null>, weekly = false) => createLimitResumeFeature(['codex'], {
    resolvers: { codex: resolver },
    schedules: { create: (row: never) => { created.push(row); return { scheduled_for: 'later' } as never; } } as never,
    sessionExists: () => true,
    notifyFailed: (input) => { failed.push(input.reason); },
    resumeAfterWeekly: () => weekly,
  });
  const runWith = async (feature: TurnFeature) => {
    const runner = createNaruTurnRunner({ features: [feature], isRegistered: () => false });
    await runner.run({ provider: 'codex', command: 'x', options: chat, writer: makeWriter(), context: baseContext, invoke: async (_w, c) => { c.turn!.settled({ outcome: 'failed', limit: { stopped: true } }); } });
  };
  await runWith(make(async () => resetAt));
  assert.equal(created.length, 1);
  assert.equal(created[0].content, 'Continue');
  assert.ok(created[0].scheduledFor.getTime() >= resetAt);
  await runWith(make(async () => null));
  assert.equal(created.length, 1);
  assert.deepEqual(failed, ['the limit did not say when it resets']);
  // A reset days away is the weekly window: not resumed unless Settings allows it.
  await runWith(make(async () => Date.now() + 3 * 86400_000));
  assert.equal(created.length, 1);
  assert.equal(failed.length, 2);
});

test('nextQuotaResetMs picks the earliest reset still ahead', () => {
  const now = Date.parse('2026-11-30T10:00:00Z');
  assert.equal(nextQuotaResetMs({ available: true, usage: { fiveHour: { resetsAt: '2026-11-30T12:00:00Z' }, weekly: { resetsAt: '2026-12-02T00:00:00Z' }, models: [{ resetsAt: '2026-11-30T09:00:00Z' }] } }, now), Date.parse('2026-11-30T12:00:00Z'));
  assert.equal(nextQuotaResetMs({ available: false, usage: null }, now), null);
});

test('Codex usage-limit stops are recognised; credits and transient rate limits are not', () => {
  assert.equal(isCodexUsageLimitStop("You've hit your usage limit for GPT-6 Luna. Upgrade to Pro or try again at 3:45 PM."), true);
  assert.equal(isCodexUsageLimitStop("Usage limit reached. You've reached your usage limit. Increase your limits to continue using codex."), true);
  assert.equal(isCodexUsageLimitStop("You're out of credits. Your workspace is out of credits."), false);
  assert.equal(isCodexUsageLimitStop('rate limit exceeded, retrying'), false);
});

test('after freeze (server stopping) a killed run records no end: the in-flight row stays for the restart', async () => {
  const ops: string[] = [];
  const store = { start: () => { ops.push('start'); }, finish: () => { ops.push('finish'); } };
  const { calls, feature } = recorder();
  const runner = createNaruTurnRunner({ features: [createInflightFeature(['codex'], store as never, () => 0), feature], isRegistered: () => true });
  await assert.rejects(runner.run({
    provider: 'codex', command: 'x', options: chat, writer: makeWriter(), context: baseContext,
    invoke: async () => { runner.freeze(); throw new Error('killed'); },
  }));
  assert.deepEqual(ops, ['start']);
  assert.deepEqual(calls, ['start:0']);
});

test('notes left while the conversation rested go in front of the prompt and are marked read only once the turn got going', async () => {
  const delivered: string[] = [];
  const preface = {
    providers: new Set(['codex'] as const),
    take: async () => ({ text: '[naru: 1 note]', delivered: () => { delivered.push('read'); } }),
  };
  const runner = createNaruTurnRunner({ features: [], preface, isRegistered: () => false });
  let seen: string | null | undefined;
  await runner.run({
    provider: 'codex', command: 'x', options: chat, writer: makeWriter(), context: baseContext,
    invoke: async (w, c) => {
      seen = c.naru?.preface;
      assert.equal(c.naru?.handles('preface'), true);
      assert.deepEqual(delivered, [], 'not read before the AI answered anything');
      w.send(msg({ kind: 'stream_delta', content: 'hi' }));
      w.send(msg({ kind: 'stream_delta', content: '!' }));
    },
  });
  assert.equal(seen, '[naru: 1 note]');
  assert.deepEqual(delivered, ['read'], 'marked once');

  delivered.length = 0;
  await assert.rejects(runner.run({ provider: 'codex', command: 'x', options: chat, writer: makeWriter(), context: baseContext, invoke: async () => { throw new Error('400 model'); } }));
  assert.deepEqual(delivered, [], 'a run that failed at once keeps its notes for the next turn');

  await runner.run({
    provider: 'codex', command: '/model', options: chat, writer: makeWriter(), context: baseContext,
    invoke: async (w, c) => {
      c.naru?.declinePreface?.();
      w.send(msg({ kind: 'text', content: 'model' }));
    },
  });
  assert.deepEqual(delivered, [], 'a runtime that sent the prompt bare keeps the notes for the next turn');

  let claudeSaw: string | null | undefined = 'unset';
  await runner.run({ provider: 'claude', command: 'x', options: chat, writer: makeWriter(), context: baseContext, invoke: async (_w, c) => { claudeSaw = c.naru?.preface; } });
  assert.equal(claudeSaw, undefined, 'Claude keeps its own UserPromptSubmit hook');
});

test('voice piece: feeds the answer to the voice module in Claude’s shape, deltas as one text, speaks at the end', async () => {
  const { createVoiceFeature } = await import('@/modules/naru-turn/features/voice.feature.js');
  const seen: unknown[] = [];
  const results: boolean[] = [];
  const fakeVoice = {
    startVoiceTurn: (input: { enabled: boolean }) => ({
      onMessage: (m: unknown) => seen.push(m),
      onResult: (isError: boolean) => { results.push(isError); return null; },
      onEnd: () => null,
      rearm: () => {},
      extra: () => ({ tools: [{ name: 'speak' }], toolNames: ['mcp__naru__speak'], instructions: input.enabled ? ['[음성 모드]'] : [] }),
    }),
    voiceReply: {},
  };
  const feature = createVoiceFeature(['gemini'], async () => fakeVoice as never);
  const runner = createNaruTurnRunner({ features: [feature], isRegistered: () => false });
  await runner.run({
    provider: 'gemini', command: 'x', options: { ...chat, naruVoiceTurn: true }, writer: makeWriter(), context: baseContext,
    invoke: async (w) => {
      w.send(msg({ kind: 'stream_delta', content: '확인' }));
      w.send(msg({ kind: 'stream_delta', content: '할게요' }));
      w.send(msg({ kind: 'tool_use', toolName: 'naru/speak', toolInput: { script: 's' }, toolId: 't1' }));
      w.send(msg({ kind: 'stream_delta', content: '끝났어요' }));
      w.send(msg({ kind: 'complete', exitCode: 0 } as never));
    },
  });
  assert.deepEqual(seen, [
    { type: 'assistant', message: { content: [{ type: 'text', text: '확인할게요' }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'mcp__naru__speak', input: { script: 's' } }] } },
    { type: 'assistant', message: { content: [{ type: 'text', text: '끝났어요' }] } },
  ]);
  assert.deepEqual(results, [false]);
});

test('side-view piece: an Aside call is followed once (Codex repeats running rows), ended by its last result', async () => {
  const { createSideViewFeature } = await import('@/modules/naru-turn/features/side-view.feature.js');
  const calls: string[] = [];
  const fake = {
    createSideViewMessageTracker: () => ({
      onToolUse: (id: string, name: string) => { calls.push(`use:${id}:${name}`); },
      onToolResult: async (id: string) => { calls.push(`result:${id}`); },
      newTurn: () => {},
    }),
  };
  const feature = createSideViewFeature(['codex'], async () => fake as never);
  const runner = createNaruTurnRunner({ features: [feature], isRegistered: () => false });
  await runner.run({
    provider: 'codex', command: 'x', options: chat, writer: makeWriter(), context: baseContext,
    invoke: async (w) => {
      w.send(msg({ kind: 'tool_use', toolName: 'mcp__aside__repl', toolId: 'a', status: 'in_progress' } as never));
      w.send(msg({ kind: 'tool_result', toolId: 'a' }));
      w.send(msg({ kind: 'tool_use', toolName: 'mcp__aside__repl', toolId: 'a', status: 'completed' } as never));
      w.send(msg({ kind: 'tool_result', toolId: 'a' }));
    },
  });
  assert.deepEqual(calls, ['use:a:mcp__aside__repl', 'use:a:mcp__aside__repl', 'result:a']);
});

test('a held process (Claude): an answer after a settled turn opens the next turn, which is reported on its own', async () => {
  const { calls, feature } = recorder(['claude']);
  const runner = createNaruTurnRunner({ features: [feature], isRegistered: () => true });
  await runner.run({
    provider: 'claude', command: 'x', options: chat, writer: makeWriter(), context: baseContext,
    invoke: async (w, c) => {
      w.send(msg({ kind: 'text', role: 'assistant', content: 'started the agent' }));
      c.turn!.settled({ outcome: 'done', pending: true });
      w.send(msg({ kind: 'complete', exitCode: 0 } as never));
      // The background agent reports back: the CLI runs it as a turn of the same process.
      w.send(msg({ kind: 'turn_resumed' } as never));
      w.send(msg({ kind: 'text', role: 'assistant', content: 'agent finished' }));
      c.turn!.settled({ outcome: 'done' });
    },
  });
  assert.deepEqual(calls.filter((c) => /^(start|settled)/.test(c)), ['start:0', 'settled:done:-:started the agent', 'start:1', 'settled:done:-:agent finished']);
});
