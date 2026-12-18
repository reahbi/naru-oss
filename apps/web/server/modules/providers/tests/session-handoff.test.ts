import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';

import type { NormalizedMessage } from '@/shared/types.js';

let tempDir: string;
let dbPath: string;
let closeConnection: typeof import('@/modules/database/index.js').closeConnection;
let initializeDatabase: typeof import('@/modules/database/index.js').initializeDatabase;
let sessionsDb: typeof import('@/modules/database/index.js').sessionsDb;
let sessionHandoffsDb: typeof import('@/modules/database/index.js').sessionHandoffsDb;
let buildHandoffContext: typeof import('@/modules/providers/services/session-handoff.service.js').buildHandoffContext;
let createSessionHandoffService: typeof import('@/modules/providers/services/session-handoff.service.js').createSessionHandoffService;
let sessionHandoffHook: typeof import('@/modules/providers/services/session-handoff.service.js').sessionHandoffHook;
let buildSummaryInput: typeof import('@/modules/providers/services/session-handoff.service.js').buildSummaryInput;
let buildHandoffTranscript: typeof import('@/modules/providers/services/session-handoff.service.js').buildHandoffTranscript;

before(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-session-handoff-'));
  dbPath = path.join(tempDir, 'test.db');
  process.env.DATABASE_PATH = dbPath;

  const dbMod = await import('@/modules/database/index.js');
  closeConnection = dbMod.closeConnection;
  initializeDatabase = dbMod.initializeDatabase;
  sessionsDb = dbMod.sessionsDb;
  sessionHandoffsDb = dbMod.sessionHandoffsDb;

  const svcMod = await import('@/modules/providers/services/session-handoff.service.js');
  buildHandoffContext = svcMod.buildHandoffContext;
  createSessionHandoffService = svcMod.createSessionHandoffService;
  sessionHandoffHook = svcMod.sessionHandoffHook;
  buildSummaryInput = svcMod.buildSummaryInput;
  buildHandoffTranscript = svcMod.buildHandoffTranscript;

  await initializeDatabase();
});

beforeEach(() => {
  const conn = sessionHandoffsDb;
  void conn;
  // Clean rows between tests using fresh unique session ids.
});

after(() => {
  closeConnection?.();
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
});

function msg(overrides: Record<string, unknown>): NormalizedMessage {
  return {
    id: `m-${Math.random().toString(36).slice(2, 8)}`,
    sessionId: 'src-1',
    provider: 'claude',
    timestamp: new Date().toISOString(),
    ...overrides,
  } as unknown as NormalizedMessage;
}

test('buildHandoffContext strips naru_context, keeps tool actions, and summarizes long conversations within budget', () => {
  const messages: NormalizedMessage[] = [];
  for (let i = 1; i <= 24; i += 1) {
    messages.push(msg({
      kind: 'text',
      role: 'user',
      content: i === 1
        ? '<naru_context>internal note</naru_context>\nImplement cross-provider session continuation.'
        : `Step ${i}: refine handoff module ${'x'.repeat(120)}`,
    }));
    messages.push(msg({
      kind: 'tool_use',
      role: 'assistant',
      toolName: 'Edit',
      toolInput: { file_path: `/repo/src/file-${i}.ts` },
    }));
    messages.push(msg({
      kind: 'text',
      role: 'assistant',
      content: `Completed step ${i} cleanly. ${'detail '.repeat(140)}`,
    }));
  }

  const result = buildHandoffContext({
    sourceProvider: 'claude',
    sourceModel: 'claude-opus-5-5',
    sourceTitle: 'Cross-provider handoff',
    projectPath: '/repo',
    messages,
  });

  assert.equal(result.turnCount, 24);
  assert.ok(result.contextText.length <= 29_000, `length was ${result.contextText.length}`);
  assert.ok(!result.contextText.includes('internal note'), 'naru_context wrapper must be stripped');
  assert.ok(result.contextText.includes('Previous AI: Claude (claude-opus-5-5)'));
  assert.ok(result.contextText.includes('Implement cross-provider session continuation.'));
  assert.ok(result.contextText.includes('Step 24: refine handoff module'));
  assert.ok(result.contextText.includes('Edit(/repo/src/file-24.ts)'));
  assert.ok(result.previewText.includes('Turn 24'));
});

test('handoffSessionById transfers Claude -> Gemini -> Codex in a chain and delivers context exactly once per target session', async () => {
  const projectPath = path.join(tempDir, 'proj');
  fs.mkdirSync(projectPath, { recursive: true });

  const claudeId = 'claude-src-1';
  sessionsDb.createAppSession(claudeId, 'claude', projectPath, 'Auth refactor');
  sessionsDb.setSessionModel(claudeId, 'opus');

  const broadcasts: string[] = [];
  let seq = 0;

  const historyBySession: Record<string, NormalizedMessage[]> = {
    [claudeId]: [
      msg({ kind: 'text', role: 'user', content: 'Refactor OAuth token refresh.' }),
      msg({ kind: 'tool_use', role: 'assistant', toolName: 'Edit', toolInput: { file_path: 'server/auth.ts' } }),
      msg({ kind: 'text', role: 'assistant', content: 'Updated token refresh with exponential backoff.' }),
    ],
  };

  const service = createSessionHandoffService({
    fetchHistory: async (id) => ({
      messages: historyBySession[id] ?? [],
      total: (historyBySession[id] ?? []).length,
      hasMore: false,
      offset: 0,
      limit: null,
    }),
    isProviderReady: async (provider) => provider !== 'cursor',
    broadcastSessionUpserted: async (id) => {
      broadcasts.push(id);
    },
    generateId: () => `handoff-sess-${++seq}`,
    // The target AI writes the brief (handoff-summary.md): a stand-in that echoes what it was asked about.
    runOneShot: async (input) => {
      briefCalls.push({ provider: input.provider, model: input.model, effort: input.effort ?? null, prompt: input.prompt });
      return { text: `BRIEF(${input.provider}): goal is OAuth refresh; decided exponential backoff.`, ms: 5 };
    },
    defaultModel: async () => null,
    saveTranscript: (id, text) => {
      const file = path.join(tempDir, `${id}.md`);
      fs.writeFileSync(file, text);
      return file;
    },
  });
  const briefCalls: Array<{ provider: string; model: string | null; effort: string | null; prompt: string }> = [];

  // 1) Claude Opus -> Gemini Neon
  const toGemini = await service.handoffSessionById(claudeId, {
    targetProvider: 'gemini',
    model: 'gemini-4-neon',
    effort: 'high',
  });

  assert.equal(toGemini.sessionId, 'handoff-sess-1');
  assert.equal(toGemini.provider, 'gemini');
  assert.equal(toGemini.sessionName, 'Auth refactor');
  assert.equal(toGemini.handoff.sourceProvider, 'claude');
  assert.equal(toGemini.handoff.sourceModel, 'opus');
  assert.equal(toGemini.handoff.targetProvider, 'gemini');
  assert.equal(toGemini.handoff.targetModel, 'gemini-4-neon');
  assert.equal(toGemini.handoff.turnCount, 1);
  assert.equal(toGemini.handoff.deliveredAt, null);
  assert.equal(toGemini.handoff.summaryStatus, 'pending');
  await service.waitForBrief(toGemini.sessionId);
  // The chosen model writes the brief (not a cheaper one), with the whole conversation.
  assert.deepEqual(briefCalls.map(({ provider, model, effort }) => ({ provider, model, effort })), [{ provider: 'gemini', model: 'gemini-4-neon', effort: 'high' }]);
  assert.ok(briefCalls[0].prompt.includes('Refactor OAuth token refresh.'));
  assert.deepEqual(broadcasts, ['handoff-sess-1', 'handoff-sess-1']);
  const geminiInfo = service.getSessionHandoff(toGemini.sessionId);
  assert.equal(geminiInfo?.summaryStatus, 'ready');
  assert.ok(geminiInfo?.summaryText?.startsWith('BRIEF(gemini)'));
  assert.ok(geminiInfo?.transcriptPath && fs.readFileSync(geminiInfo.transcriptPath, 'utf8').includes('Edit(server/auth.ts)'));

  const geminiRow = sessionsDb.getSessionById(toGemini.sessionId);
  assert.equal(geminiRow?.provider, 'gemini');
  assert.equal(geminiRow?.model, 'gemini-4-neon');
  assert.equal(geminiRow?.effort, 'high');
  assert.equal(geminiRow?.forked_from_session_id, claudeId);
  assert.equal(geminiRow?.is_draft, 0);

  // First turn receives pending context once; second turn receives null.
  const firstTake = service.takePendingHandoff(toGemini.sessionId);
  assert.ok(firstTake);
  assert.ok(firstTake.text.includes('## Brief\nBRIEF(gemini)'));
  assert.ok(firstTake.text.includes('Recent Conversation (word for word)'));
  assert.ok(firstTake.text.includes('Refactor OAuth token refresh.'));
  assert.ok(firstTake.text.includes('Updated token refresh with exponential backoff.'));
  assert.ok(firstTake.text.includes(`Full conversation: ${geminiInfo?.transcriptPath}`));
  firstTake.delivered();

  assert.equal(service.takePendingHandoff(toGemini.sessionId), null);
  assert.ok(service.getSessionHandoff(toGemini.sessionId)?.deliveredAt);

  // 2) Chained handoff: Gemini -> Claude (preserving earlier Claude work + new Gemini turn)
  historyBySession[toGemini.sessionId] = [
    msg({ kind: 'text', role: 'user', content: 'Add unit tests for backoff.' }),
    msg({ kind: 'text', role: 'assistant', content: 'Added 5 tests in auth.test.ts.' }),
  ];

  const backToClaude = await service.handoffSessionById(toGemini.sessionId, {
    targetProvider: 'claude',
    model: 'sonnet',
  });

  assert.equal(backToClaude.provider, 'claude');
  await service.waitForBrief(backToClaude.sessionId);
  // A chain: the earlier brief goes to the next writer.
  assert.ok(briefCalls[1].prompt.includes('BRIEF(gemini)'));
  assert.ok(briefCalls[1].prompt.includes('Added 5 tests in auth.test.ts.'));
  // Claude UserPromptSubmit hook consumes once.
  const hookFirst = await sessionHandoffHook(backToClaude.sessionId);
  assert.equal(hookFirst.hookSpecificOutput?.hookEventName, 'UserPromptSubmit');
  assert.ok(hookFirst.hookSpecificOutput?.additionalContext.includes('BRIEF(claude)'));
  assert.ok(hookFirst.hookSpecificOutput?.additionalContext.includes('Added 5 tests in auth.test.ts.'));

  const hookSecond = await sessionHandoffHook(backToClaude.sessionId);
  assert.deepEqual(hookSecond, {});

  // 3) Guard rails: same provider & unready provider
  await assert.rejects(
    () => service.handoffSessionById(claudeId, { targetProvider: 'claude' }),
    (error: any) => error?.code === 'SAME_PROVIDER_HANDOFF' && error?.statusCode === 400,
  );
  await assert.rejects(
    () => service.handoffSessionById(claudeId, { targetProvider: 'cursor' }),
    (error: any) => error?.code === 'PROVIDER_NOT_READY' && error?.statusCode === 409,
  );
});

function makeService(runner: (input: { provider: string; prompt: string }) => Promise<{ text: string; ms: number }>, opts: { history?: NormalizedMessage[]; timing?: { summaryTimeoutMs?: number; firstTurnWaitMs?: number; pollMs?: number } } = {}) {
  let seq = 0;
  const prefix = `svc-${Math.random().toString(36).slice(2, 7)}`;
  return createSessionHandoffService({
    fetchHistory: async () => ({ messages: opts.history ?? [msg({ kind: 'text', role: 'user', content: 'Ship the login page.' }), msg({ kind: 'text', role: 'assistant', content: 'Login page shipped.' })], total: 2, hasMore: false, offset: 0, limit: null }),
    isProviderReady: async () => true,
    broadcastSessionUpserted: async () => {},
    generateId: () => `${prefix}-${++seq}`,
    runOneShot: runner as never,
    defaultModel: async () => 'claude-default',
    saveTranscript: (id, text) => {
      const file = path.join(tempDir, `${id}.md`);
      fs.writeFileSync(file, text);
      return file;
    },
    timing: opts.timing,
  });
}

function sourceSession(provider = 'claude'): string {
  const id = `src-${Math.random().toString(36).slice(2, 9)}`;
  const projectPath = path.join(tempDir, 'proj');
  fs.mkdirSync(projectPath, { recursive: true });
  sessionsDb.createAppSession(id, provider, projectPath, 'Login');
  return id;
}

test('a brief that fails falls back to the mechanical brief with the transcript pointer', async () => {
  const service = makeService(async () => { throw new Error('quota exhausted'); });
  const result = await service.handoffSessionById(sourceSession('gemini'), { targetProvider: 'codex' });
  await service.waitForBrief(result.sessionId);
  const info = service.getSessionHandoff(result.sessionId);
  assert.equal(info?.summaryStatus, 'fallback');
  assert.equal(info?.summaryError, 'quota exhausted');
  const take = service.takePendingHandoff(result.sessionId);
  assert.ok(take?.text.includes('## Recent Conversation'));
  assert.ok(take?.text.includes('Ship the login page.'));
  assert.ok(take?.text.includes(`saved at ${info?.transcriptPath}`));
});

test('the first turn waits for a brief still being written, and gives up after its limit', async () => {
  let release: () => void = () => {};
  const slow = makeService(() => new Promise((resolve) => { release = () => resolve({ text: 'LATE-BRIEF', ms: 1 }); }), { timing: { firstTurnWaitMs: 2_000, pollMs: 20 } });
  const waited = await slow.handoffSessionById(sourceSession(), { targetProvider: 'gemini' });
  setTimeout(() => release(), 100);
  const take = await slow.awaitPendingHandoff(waited.sessionId);
  assert.ok(take?.text.includes('LATE-BRIEF'));

  const never = makeService(() => new Promise(() => {}), { timing: { firstTurnWaitMs: 80, pollMs: 20 } });
  const late = await never.handoffSessionById(sourceSession(), { targetProvider: 'gemini' });
  const startedAt = Date.now();
  const fallback = await never.awaitPendingHandoff(late.sessionId);
  assert.ok(Date.now() - startedAt < 1_000);
  assert.ok(fallback?.text.includes('Ship the login page.'));
  fallback?.delivered();
  // The turn went without the brief: the banner must not promise it.
  assert.equal(never.getSessionHandoff(late.sessionId)?.summaryStatus, 'fallback');
});

test('AIs that cannot write a brief keep the mechanical one; an empty source needs no brief', async () => {
  let calls = 0;
  const service = makeService(async () => { calls += 1; return { text: 'x', ms: 1 }; });
  const toCursor = await service.handoffSessionById(sourceSession(), { targetProvider: 'cursor' });
  assert.equal(toCursor.handoff.summaryStatus, 'none');
  const empty = makeService(async () => { calls += 1; return { text: 'x', ms: 1 }; }, { history: [] });
  const fromEmpty = await empty.handoffSessionById(sourceSession(), { targetProvider: 'gemini' });
  assert.equal(fromEmpty.handoff.summaryStatus, 'none');
  assert.equal(fromEmpty.handoff.transcriptPath, null);
  assert.equal(calls, 0);
});

test('the writer reads from the last compaction summary on, the transcript keeps tool results, and a long input keeps its opening and end', () => {
  const messages = [
    msg({ kind: 'text', role: 'user', content: 'OLD-GOAL before compaction' }),
    msg({ kind: 'text', role: 'assistant', content: 'COMPACT-SUMMARY of the early work', isCompactSummary: true }),
    msg({ kind: 'text', role: 'user', content: 'Run the tests' }),
    msg({ kind: 'tool_use', role: 'assistant', toolName: 'Bash', toolInput: { command: 'npm test' }, toolResult: { content: '12 passing, 1 failing: auth.spec' } }),
    msg({ kind: 'text', role: 'assistant', content: 'One test fails.' }),
  ];
  const meta = { sourceLabel: 'Claude', title: 'T', projectPath: '/p' };
  const transcript = buildHandoffTranscript(messages, meta);
  assert.ok(transcript.includes('OLD-GOAL before compaction'));
  assert.ok(transcript.includes('Result: 12 passing, 1 failing: auth.spec'));
  const input = buildSummaryInput({ messages, priorBrief: null, ...meta });
  assert.ok(!input.includes('OLD-GOAL'));
  assert.ok(input.includes('COMPACT-SUMMARY of the early work'));
  assert.ok(input.includes('npm test'));

  const long = [msg({ kind: 'text', role: 'user', content: 'FIRST-GOAL' })];
  for (let i = 0; i < 400; i += 1) long.push(msg({ kind: 'text', role: 'assistant', content: `answer ${i} ${'y'.repeat(500)}` }));
  long.push(msg({ kind: 'text', role: 'user', content: 'LAST-ASK' }));
  const capped = buildSummaryInput({ messages: long, priorBrief: null, ...meta, maxChars: 20_000 });
  assert.ok(capped.length <= 20_500, `length ${capped.length}`);
  assert.ok(capped.includes('FIRST-GOAL'));
  assert.ok(capped.includes('LAST-ASK'));
  assert.ok(capped.includes('middle of the conversation is omitted'));
});
