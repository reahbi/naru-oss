import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  closeConnection,
  initializeDatabase,
  scheduledMessagesDb,
  sessionsDb,
  userDb,
} from '@/modules/database/index.js';
import { chatRunRegistry, type ProviderRuntimeGateway } from '@/modules/websocket/index.js';
import {
  nextCronOccurrences,
  nextOccurrence,
  parseCronExpression,
  readRepeatRule,
} from '@/modules/scheduled-messages/schedule-time.js';
import {
  dispatchDueScheduledMessages,
  runScheduleNow,
  scheduledMessagesService,
} from '@/modules/scheduled-messages/index.js';

const SESSION_ID = 't5-session-main';

async function withDb(fn: (userId: number) => Promise<void> | void) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-t5-sched-'));
  const prevDb = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = path.join(dir, 'test.db');
  closeConnection();
  await initializeDatabase();
  try {
    const user = userDb.createUser('t5-user', 'hash');
    sessionsDb.createAppSession(SESSION_ID, 'claude', dir, 'T5 Base');
    await fn(Number(user.id));
  } finally {
    closeConnection();
    if (prevDb === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDb;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function createRuntime(calls: Array<{ sessionId: string; command: string }>, fail = false): ProviderRuntimeGateway {
  return {
    hasRuntime: () => true,
    hasBackgroundWork: () => false,
    run: async (_provider: string, command: string, options: Record<string, unknown>) => {
      calls.push({ sessionId: String(options.appSessionId ?? options.sessionId ?? ''), command });
      if (fail) throw new Error('boom');
    },
    abort: async () => true,
  } as unknown as ProviderRuntimeGateway;
}

test('T5: multi-weekday repeat picks Mon/Wed/Fri accurately', () => {
  const rule = readRepeatRule({ kind: 'weekly', time: '09:30', weekdays: [1, 3, 5] });
  assert.ok(rule && rule.kind === 'weekly');
  assert.deepEqual(rule.weekdays, [1, 3, 5]);

  // 2026-12-14 is Monday (local time)
  const monMorning = new Date(2026, 11, 14, 9, 0, 0, 0);
  const first = nextOccurrence(rule, monMorning);
  assert.equal(first.getDay(), 1);
  assert.equal(first.getHours(), 9);
  assert.equal(first.getMinutes(), 30);

  const afterMon = new Date(2026, 11, 14, 9, 31, 0, 0);
  const wed = nextOccurrence(rule, afterMon);
  assert.equal(wed.getDay(), 3);
  assert.equal(wed.getDate(), 16);
});

test('T5: 5-field cron parses and computes next 3 local occurrences', () => {
  assert.ok(parseCronExpression('30 9 * * 1,3,5'));
  assert.equal(parseCronExpression('bad cron'), null);
  assert.equal(parseCronExpression('99 9 * * *'), null);

  const from = new Date(2026, 11, 14, 8, 0, 0, 0); // Mon Dec 14 2026 08:00
  const list = nextCronOccurrences('30 9 * * 1,3,5', from, 3);
  assert.equal(list.length, 3);
  assert.deepEqual(
    list.map((d) => [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes()]),
    [
      [2026, 12, 14, 9, 30],
      [2026, 12, 16, 9, 30],
      [2026, 12, 18, 9, 30],
    ],
  );
});

test('T5: fresh sessionMode creates new session, archives prior run, and records run history', async () => {
  await withDb(async (userId) => {
    const past = new Date(Date.now() - 10_000).toISOString();
    const created = scheduledMessagesService.schedule({
      userId,
      sessionId: SESSION_ID,
      content: '매일 점검',
      scheduledFor: past,
      repeatEveryMinutes: 60,
      sessionMode: 'fresh',
    });
    assert.equal(created.sessionMode, 'fresh');

    const calls: Array<{ sessionId: string; command: string }> = [];
    const sent = await dispatchDueScheduledMessages(createRuntime(calls), new Date());
    assert.equal(sent, 1);
    assert.equal(calls.length, 1);
    assert.notEqual(calls[0].sessionId, SESSION_ID, 'fresh mode starts a new session');

    const updated = scheduledMessagesDb.getById(created.id)!;
    assert.equal(updated.session_id, calls[0].sessionId);

    const runs = scheduledMessagesService.listRuns(userId, created.id);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].status, 'succeeded');
    assert.equal(runs[0].session_id, calls[0].sessionId);

    // Run a second time via runScheduleNow — previous run session should be archived
    const firstFreshId = calls[0].sessionId;
    const second = await runScheduleNow(userId, created.id, createRuntime(calls));
    assert.equal(second.started, true);
    assert.notEqual(second.sessionId, firstFreshId);
    assert.equal(sessionsDb.getSessionById(firstFreshId)?.isArchived, 1, 'previous fresh run is archived');
  });
});

test('T5: runScheduleNow refuses when busy and preserves scheduledFor slot', async () => {
  await withDb(async (userId) => {
    const futureIso = new Date(Date.now() + 3_600_000).toISOString();
    const created = scheduledMessagesService.schedule({
      userId,
      sessionId: SESSION_ID,
      content: '수동 테스트',
      scheduledFor: futureIso,
    });

    // Busy session -> 409
    const activeRun = chatRunRegistry.startRun({
      appSessionId: SESSION_ID,
      provider: 'claude',
      providerSessionId: null,
      connection: null,
      userId,
    });
    assert.ok(activeRun);
    const calls: Array<{ sessionId: string; command: string }> = [];
    await assert.rejects(
      () => runScheduleNow(userId, created.id, createRuntime(calls)),
      (err: Error & { statusCode?: number; code?: string }) => err.statusCode === 409 && err.code === 'SCHEDULE_SESSION_BUSY',
    );
    assert.equal(calls.length, 0);

    // Free session -> runs immediately without altering scheduled_for
    chatRunRegistry.completeRunIfCurrent(activeRun, { exitCode: 0 });
    const res = await runScheduleNow(userId, created.id, createRuntime(calls));
    assert.equal(res.started, true);
    assert.equal(calls.length, 1);
    assert.equal(scheduledMessagesDb.getById(created.id)!.scheduled_for, futureIso);
  });
});
