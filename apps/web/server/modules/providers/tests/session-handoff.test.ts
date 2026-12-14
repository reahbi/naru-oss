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
  });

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
  assert.deepEqual(broadcasts, ['handoff-sess-1']);

  const geminiRow = sessionsDb.getSessionById(toGemini.sessionId);
  assert.equal(geminiRow?.provider, 'gemini');
  assert.equal(geminiRow?.model, 'gemini-4-neon');
  assert.equal(geminiRow?.effort, 'high');
  assert.equal(geminiRow?.forked_from_session_id, claudeId);
  assert.equal(geminiRow?.is_draft, 0);

  // First turn receives pending context once; second turn receives null.
  const firstTake = service.takePendingHandoff(toGemini.sessionId);
  assert.ok(firstTake);
  assert.ok(firstTake.text.includes('Refactor OAuth token refresh.'));
  assert.ok(firstTake.text.includes('Updated token refresh with exponential backoff.'));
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
  // Claude UserPromptSubmit hook consumes once.
  const hookFirst = sessionHandoffHook(backToClaude.sessionId);
  assert.equal(hookFirst.hookSpecificOutput?.hookEventName, 'UserPromptSubmit');
  assert.ok(hookFirst.hookSpecificOutput?.additionalContext.includes('Earlier Handoff Background'));
  assert.ok(hookFirst.hookSpecificOutput?.additionalContext.includes('Refactor OAuth token refresh.'));
  assert.ok(hookFirst.hookSpecificOutput?.additionalContext.includes('Added 5 tests in auth.test.ts.'));

  const hookSecond = sessionHandoffHook(backToClaude.sessionId);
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
