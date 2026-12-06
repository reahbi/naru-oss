import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, scheduledMessagesDb, sessionsDb, userDb } from '@/modules/database/index.js';
import { ClaudeSessionsProvider } from '@/modules/providers/list/claude/claude-sessions.provider.js';
import { CLAUDE_PREDEFINED_MODELS } from '@/modules/providers/list/claude/claude-models.provider.js';
import { naruTurns } from '@/modules/naru-turn/index.js';
import { queryClaudeSDK } from '@/modules/providers/list/claude/claude-runtime.provider.js';
import type { NormalizedMessage, ProviderRuntimeContext } from '@/shared/types.js';

/**
 * naru (M2 AC): feeding a plan-limit sample through the runtime schedules
 * "이어서" for the reset time, with the original mode and tools settings.
 * naru-turn T5-3: the runtime reports the stop; the turn skeleton schedules it,
 * so the run goes through the skeleton as every conversation run does.
 */
const SESSION_ID = 'app-rate-limit-session';
const NATIVE_ID = 'native-rate-limit-session';
const RESET_S = Math.floor(Date.now() / 1000) + 3 * 60 * 60;

function scriptedQuery(messages: Array<Record<string, unknown>>): NonNullable<ProviderRuntimeContext['createQuery']> {
  return ({ prompt }) => {
    void (async () => {
      for await (const _ of prompt) { /* drain stdin */ }
    })();
    const iterator = (async function* () {
      for (const message of messages) {
        yield message;
      }
    })();
    return Object.assign(iterator, { interrupt: async () => undefined, close: () => undefined }) as never;
  };
}

async function runWith(messages: Array<Record<string, unknown>>, options: Record<string, unknown> = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'claude-rate-limit-'));
  const previous = process.env.DATABASE_PATH;
  closeConnection();
  process.env.DATABASE_PATH = path.join(dir, 'auth.db');
  await initializeDatabase();
  try {
    const user = userDb.createUser('limit-user', 'hash');
    sessionsDb.createAppSession(SESSION_ID, 'claude', dir, 'Rate limit session');
    const sent: NormalizedMessage[] = [];
    const writer = { send: (message: NormalizedMessage) => { sent.push(message); }, userId: Number(user.id) };
    const sessions = new ClaudeSessionsProvider({ getLiveRunStartTime: () => null });
    const context: ProviderRuntimeContext = {
      resolveProviderSessionId: () => null,
      resolveResumeModel: async () => undefined,
      getProviderModels: async () => CLAUDE_PREDEFINED_MODELS as never,
      normalizeMessage: (raw, sessionId) => sessions.normalizeMessage(raw, sessionId),
      isProviderInstalled: async () => true,
      createQuery: scriptedQuery(messages),
    };
    const runOptions = { sessionId: SESSION_ID, cwd: dir, naruPurpose: 'chat', ...options };
    await naruTurns.run({
      provider: 'claude',
      command: 'long task',
      options: runOptions,
      writer: writer as never,
      context,
      invoke: (turnWriter, turnContext) => queryClaudeSDK('long task', runOptions, turnWriter, turnContext),
    });
    return scheduledMessagesDb.listForSession(Number(user.id), SESSION_ID);
  } finally {
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = previous;
    await rm(dir, { recursive: true, force: true });
  }
}

const init = { type: 'system', subtype: 'init', session_id: NATIVE_ID };
const rejected = { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: RESET_S, rateLimitType: 'five_hour' }, uuid: 'e1', session_id: NATIVE_ID };
const limitStop = { type: 'assistant', error: 'rate_limit', parent_tool_use_id: null, session_id: NATIVE_ID, message: { role: 'assistant', content: [{ type: 'text', text: "You've hit your session limit" }] } };
const result = { type: 'result', subtype: 'success', is_error: true, session_id: NATIVE_ID, result: '', duration_ms: 1, num_turns: 1 };

test('a plan-limit stop schedules 이어서 a minute after the reset, under the original mode', async () => {
  const rows = await runWith([init, rejected, limitStop, result], {
    permissionMode: 'bypassPermissions',
    toolsSettings: { skipPermissions: false, allowedTools: [], disallowedTools: [] },
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].content, '이어서');
  assert.equal(rows[0].status, 'pending');
  assert.equal(new Date(rows[0].scheduled_for).getTime(), RESET_S * 1000 + 60_000);
  const options = JSON.parse(rows[0].options);
  assert.equal(options.permissionMode, 'bypassPermissions');
  assert.deepEqual(options.toolsSettings, { skipPermissions: false, allowedTools: [], disallowedTools: [] });
  assert.equal(options.naruAuto, 'rate_limit_resume');
  assert.equal(options.naruAutoAttempt, 1);
});

test('a rejected event served from overage (no stop frame) schedules nothing', async () => {
  const rows = await runWith([init, rejected, { type: 'assistant', session_id: NATIVE_ID, parent_tool_use_id: null, message: { role: 'assistant', content: [{ type: 'text', text: 'done' }] } }, { ...result, is_error: false }]);
  assert.equal(rows.length, 0);
});

test('the third limit in a row is not resumed again', async () => {
  const rows = await runWith([init, rejected, limitStop, result], { naruAuto: 'rate_limit_resume', naruAutoAttempt: 2 });
  assert.equal(rows.length, 0);
});
