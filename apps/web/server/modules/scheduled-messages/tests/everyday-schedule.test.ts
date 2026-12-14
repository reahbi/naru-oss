import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';

import { closeConnection, initializeDatabase, projectsDb, scheduledMessagesDb, sessionsDb, userDb } from '@/modules/database/index.js';
import { createHubAggregateMiddleware } from '@/modules/hub/hub.aggregate.js';
import { resetHubHealth } from '@/modules/hub/hub.health.js';
import { ownerOf } from '@/modules/hub/hub.index.js';
import { saveRemoteComputers } from '@/modules/hub/hub.registry.js';
import { mapCliOptionsToSDK } from '@/modules/providers/list/claude/claude-runtime.provider.js';
import { buildResumeOptions, RECOVERY_MARKER } from '@/modules/rate-limit-resume/index.js';
import {
  formatLocal,
  latestDueSlot,
  nextOccurrence,
  resolveWhen,
  ScheduleTimeError,
} from '@/modules/scheduled-messages/schedule-time.js';
import {
  cancelFromTool,
  createScheduleTools,
  listFromTool,
  NARU_DISALLOWED_TOOLS,
  scheduleFromTool,
} from '@/modules/scheduled-messages/scheduled-messages.tool.js';
import { dispatchDueScheduledMessages } from '@/modules/scheduled-messages/services/scheduled-message-dispatcher.service.js';
import { scheduledMessagesService } from '@/modules/scheduled-messages/services/scheduled-messages.service.js';
import { chatRunRegistry } from '@/modules/websocket/index.js';

// naru (M11, specs/everyday-flow.md §5.4): naru scheduling for Claude, daily/weekday repeats, missed rule, hub merge.

const SESSION_ID = 'everyday-session';
const OTHER_SESSION = 'everyday-other';

/** Runs with the process in a given time zone (Node re-reads TZ when it is set). */
async function inZone<T>(zone: string, run: () => T | Promise<T>): Promise<T> {
  const previous = process.env.TZ;
  process.env.TZ = zone;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous;
  }
}

async function withDb(run: (userId: number) => void | Promise<void>): Promise<void> {
  const previous = process.env.DATABASE_PATH;
  const dir = await mkdtemp(path.join(tmpdir(), 'everyday-schedule-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(dir, 'auth.db');
  await initializeDatabase();
  try {
    const user = userDb.createUser('scheduler', 'hash');
    sessionsDb.createAppSession(SESSION_ID, 'claude', dir, 'Everyday session');
    sessionsDb.createAppSession(OTHER_SESSION, 'claude', dir, 'Other session');
    await run(Number(user.id));
  } finally {
    chatRunRegistry.clearAll();
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = previous;
    await rm(dir, { recursive: true, force: true });
  }
}

type RunCall = { command: string; options: Record<string, unknown> };
function createRuntime(runs: RunCall[]) {
  return {
    hasRuntime: () => true,
    hasBackgroundWork: () => false,
    run: async (_provider: string, command: string, options: Record<string, unknown>) => {
      runs.push({ command, options });
    },
    abort: async () => true,
  } as never;
}

// --- time rules -------------------------------------------------------------

test('in_minutes and a clock time resolve in local time; a passed clock time means tomorrow', async () => {
  await inZone('Asia/Seoul', () => {
    const now = new Date('2026-11-04T06:30:00.000Z'); // 15:30 KST
    assert.equal(resolveWhen({ inMinutes: 5 }, now).scheduledFor.toISOString(), '2026-11-04T06:35:00.000Z');
    assert.equal(formatLocal(resolveWhen({ at: '16:00' }, now).scheduledFor), '2026-11-04 16:00');
    assert.equal(formatLocal(resolveWhen({ at: '8:00' }, now).scheduledFor), '2026-11-05 08:00', 'already past today');
    assert.equal(formatLocal(resolveWhen({ at: '15:30' }, now).scheduledFor), '2026-11-05 15:30', 'exactly now is not ahead');
    assert.equal(formatLocal(resolveWhen({ at: '2026-11-06 09:15' }, now).scheduledFor), '2026-11-06 09:15');
    assert.equal(formatLocal(resolveWhen({ at: '2026-11-06T09:15' }, now).scheduledFor), '2026-11-06 09:15');
  });
});

test('bad or contradictory times are refused with a message Claude can act on', async () => {
  await inZone('Asia/Seoul', () => {
    const now = new Date('2026-11-04T06:30:00.000Z');
    const refuses = (input: Parameters<typeof resolveWhen>[0], pattern: RegExp) =>
      assert.throws(() => resolveWhen(input, now), (error: unknown) => error instanceof ScheduleTimeError && pattern.test(error.message));
    refuses({}, /Say when/);
    refuses({ inMinutes: 5, at: '08:00' }, /not both/);
    refuses({ inMinutes: 0 }, /at least 1/);
    refuses({ at: '25:00' }, /HH:MM/);
    refuses({ at: 'tomorrow' }, /HH:MM/);
    refuses({ at: '2026-02-30 08:00' }, /not a real date/);
    refuses({ at: '2026-11-04 08:00' }, /already past/);
    refuses({ repeat: 'daily', inMinutes: 10 }, /clock time/);
    refuses({ repeat: 'daily' }, /needs at/);
    refuses({ repeat: 'daily', at: '08:00', everyMinutes: 30 }, /not both/);
    refuses({ everyMinutes: 3 }, /5 to 10080/);
    refuses({ repeat: 'hourly' as never, at: '08:00' }, /daily/);
    refuses({ inMinutes: 400 * 24 * 60 }, /too far/);
  });
});

test('weekday repeats skip the weekend: after Friday comes Monday', async () => {
  await inZone('Asia/Seoul', () => {
    const rule = { kind: 'weekdays' as const, time: '08:00' };
    const friday = new Date(2026, 10, 6, 8, 0); // Fri 2026-11-06 08:00
    assert.equal(friday.getDay(), 5);
    assert.equal(formatLocal(nextOccurrence(rule, friday)), '2026-11-09 08:00');
    // Set up on a Saturday: the first one is Monday.
    const saturday = new Date('2026-11-07T03:00:00.000Z');
    const resolved = resolveWhen({ at: '08:00', repeat: 'weekdays' }, saturday);
    assert.equal(formatLocal(resolved.scheduledFor), '2026-11-09 08:00');
    assert.deepEqual(resolved.repeat, { kind: 'weekdays', time: '08:00' });
    // A dated start on a Sunday begins Monday too.
    assert.equal(formatLocal(resolveWhen({ at: '2026-11-08 08:00', repeat: 'weekdays' }, saturday).scheduledFor), '2026-11-09 08:00');
    // Daily includes the weekend.
    assert.equal(formatLocal(nextOccurrence({ kind: 'daily', time: '08:00' }, friday)), '2026-11-07 08:00');
  });
});

test('a daily time crosses midnight correctly', async () => {
  await inZone('Asia/Seoul', () => {
    const lateNight = new Date(2026, 10, 4, 23, 59, 30);
    assert.equal(formatLocal(nextOccurrence({ kind: 'daily', time: '00:00' }, lateNight)), '2026-11-05 00:00');
    assert.equal(formatLocal(nextOccurrence({ kind: 'daily', time: '23:59' }, lateNight)), '2026-11-05 23:59');
    // Month and year ends.
    assert.equal(formatLocal(nextOccurrence({ kind: 'daily', time: '00:05' }, new Date(2026, 11, 31, 23, 58))), '2027-01-01 00:05');
  });
});

test('daily times keep the wall clock across daylight-saving changes', async () => {
  await inZone('America/New_York', () => {
    // Spring forward 2026-03-08 02:00 EST → 03:00 EDT: 08:00 stays 08:00 (23 hours later).
    const before = new Date('2026-03-07T13:00:00.000Z'); // 08:00 EST
    const next = nextOccurrence({ kind: 'daily', time: '08:00' }, before);
    assert.equal(next.toISOString(), '2026-03-08T12:00:00.000Z');
    assert.equal(formatLocal(next), '2026-03-08 08:00');
    // A time skipped by the jump moves past the gap instead of vanishing, then returns to normal.
    const skipped = nextOccurrence({ kind: 'daily', time: '02:30' }, new Date('2026-03-07T08:00:00.000Z'));
    assert.equal(formatLocal(skipped), '2026-03-08 03:30');
    assert.equal(formatLocal(nextOccurrence({ kind: 'daily', time: '02:30' }, skipped)), '2026-03-09 02:30');
    // Fall back 2026-11-01 02:00 EDT → 01:00 EST: a repeated 01:30 fires once, not twice.
    const firstOneThirty = new Date('2026-11-01T05:30:00.000Z'); // 01:30 EDT
    const after = nextOccurrence({ kind: 'daily', time: '01:30' }, firstOneThirty);
    assert.equal(after.toISOString(), '2026-11-02T06:30:00.000Z', 'next day, not the second 01:30 an hour later');
  });
});

test('the latest due slot is what lateness is judged by', async () => {
  await inZone('Asia/Seoul', () => {
    const now = new Date('2026-09-23T15:40:00.000Z');
    assert.equal(latestDueSlot(new Date('2026-09-23T15:04:00.000Z'), now, { everyMinutes: 15 }).toISOString(), '2026-09-23T15:34:00.000Z');
    const rule = { kind: 'daily' as const, time: '08:00' };
    const twoDaysAgo = new Date(2026, 8, 21, 8, 0);
    assert.equal(formatLocal(latestDueSlot(twoDaysAgo, new Date(2026, 8, 23, 9, 0), { rule })), '2026-09-23 08:00');
    const oneShot = new Date('2026-09-23T15:00:00.000Z');
    assert.equal(latestDueSlot(oneShot, now, {}).getTime(), oneShot.getTime());
  });
});

// --- missed rule ------------------------------------------------------------

test('a message the user set is not sent when it is more than five minutes late; it is left as missed', async () => {
  await withDb(async (userId) => {
    const now = new Date('2026-11-04T09:00:00.000Z');
    const late = scheduledMessagesService.schedule({ userId, sessionId: SESSION_ID, content: 'too late', scheduledFor: '2026-11-04T08:54:00.000Z' });
    const onTime = scheduledMessagesService.schedule({ userId, sessionId: OTHER_SESSION, content: 'a little late', scheduledFor: '2026-11-04T08:56:00.000Z' });

    const runs: RunCall[] = [];
    assert.equal(await dispatchDueScheduledMessages(createRuntime(runs), now), 1);
    assert.deepEqual(runs.map((run) => run.command), ['a little late']);

    const missed = scheduledMessagesDb.getById(late.id)!;
    assert.equal(missed.status, 'missed');
    assert.equal(missed.missed_at, '2026-11-04T08:54:00.000Z');
    assert.equal(scheduledMessagesDb.getById(onTime.id)!.status, 'sent');

    // It stays in the open list until dismissed, and a second pass does not send it.
    assert.equal(await dispatchDueScheduledMessages(createRuntime(runs), new Date(now.getTime() + 60_000)), 0);
    const open = scheduledMessagesService.listOpen(userId);
    assert.deepEqual(open.map((row) => [row.content, row.status, Boolean(row.missedAt)]), [['too late', 'missed', true]]);
    scheduledMessagesService.cancel(userId, late.id);
    assert.equal(scheduledMessagesService.listOpen(userId).length, 0);
  });
});

test('naru\'s own resumes are still sent however late (plan limit and turn recovery)', async () => {
  await withDb(async (userId) => {
    const now = new Date('2026-11-04T09:00:00.000Z');
    scheduledMessagesDb.create({ userId, sessionId: SESSION_ID, content: '이어서', options: buildResumeOptions({ permissionMode: 'default' }, 1), scheduledFor: new Date('2026-11-04T05:00:00.000Z') });
    scheduledMessagesDb.create({ userId, sessionId: OTHER_SESSION, content: '이어서', options: buildResumeOptions({}, 1, RECOVERY_MARKER), scheduledFor: new Date('2026-11-03T22:00:00.000Z') });

    const runs: RunCall[] = [];
    assert.equal(await dispatchDueScheduledMessages(createRuntime(runs), now), 2);
    assert.equal(runs.length, 2);
    assert.ok(runs.every((run) => run.command === '이어서'));
  });
});

test('a daily repeat missed while the computer was off moves to its next time without sending', async () => {
  await inZone('Asia/Seoul', async () => {
    await withDb(async (userId) => {
      const row = scheduledMessagesService.schedule({
        userId,
        sessionId: SESSION_ID,
        content: 'morning check',
        scheduledFor: new Date(2026, 10, 2, 8, 0).toISOString(), // Mon 08:00, two days ago
        repeat: { kind: 'daily', time: '08:00' },
      });
      const now = new Date(2026, 10, 4, 10, 0); // Wed 10:00
      const runs: RunCall[] = [];
      assert.equal(await dispatchDueScheduledMessages(createRuntime(runs), now), 0);
      assert.equal(runs.length, 0);

      const after = scheduledMessagesDb.getById(row.id)!;
      assert.equal(after.status, 'pending');
      assert.equal(formatLocal(new Date(after.scheduled_for)), '2026-11-05 08:00');
      assert.equal(formatLocal(new Date(after.missed_at!)), '2026-11-04 08:00', 'the most recent slot is the one reported missed');
      const listed = scheduledMessagesService.listOpen(userId)[0];
      assert.deepEqual(listed.repeat, { kind: 'daily', time: '08:00' });
      assert.ok(listed.missedAt);

      // The next morning it goes out on time, and the missed mark clears.
      assert.equal(await dispatchDueScheduledMessages(createRuntime(runs), new Date(2026, 10, 5, 8, 0, 20)), 1);
      const sent = scheduledMessagesDb.getById(row.id)!;
      assert.equal(sent.missed_at, null);
      assert.equal(formatLocal(new Date(sent.scheduled_for)), '2026-11-06 08:00');
    });
  });
});

test('a weekday repeat sent on Friday next goes on Monday, and a failed send keeps it pending', async () => {
  await inZone('Asia/Seoul', async () => {
    await withDb(async (userId) => {
      const row = scheduledMessagesService.schedule({
        userId,
        sessionId: SESSION_ID,
        content: 'standup notes',
        scheduledFor: new Date(2026, 10, 6, 8, 0).toISOString(), // Fri
        repeat: { kind: 'weekdays', time: '08:00' },
      });
      const runs: RunCall[] = [];
      assert.equal(await dispatchDueScheduledMessages(createRuntime(runs), new Date(2026, 10, 6, 8, 0, 30)), 1);
      assert.equal(formatLocal(new Date(scheduledMessagesDb.getById(row.id)!.scheduled_for)), '2026-11-09 08:00');

      scheduledMessagesDb.markFailed(row.id, 'boom');
      assert.equal(scheduledMessagesDb.getById(row.id)!.status, 'pending', 'a clock repeat keeps its schedule');
    });
  });
});

test('a clock repeat from the screen may leave the first time to the server; bad rules are refused', async () => {
  await withDb(async (userId) => {
    const row = scheduledMessagesService.schedule({ userId, sessionId: SESSION_ID, content: 'x', scheduledFor: null, repeat: { kind: 'weekdays', time: '7:30' } });
    assert.deepEqual(row.repeat, { kind: 'weekdays', time: '07:30' });
    assert.ok(new Date(row.scheduledFor).getTime() > Date.now());
    assert.equal(row.createdBy, 'user');
    assert.throws(() => scheduledMessagesService.schedule({ userId, sessionId: SESSION_ID, content: 'x', scheduledFor: null, repeat: { kind: 'monthly', time: '07:30' } }), /repeat must be/);
    assert.throws(() => scheduledMessagesService.schedule({ userId, sessionId: SESSION_ID, content: 'x', scheduledFor: null, repeat: { kind: 'daily', time: '07:30' }, repeatEveryMinutes: 30 }), /not both/);
  });
});

test('the open list flags naru\'s own resumes so screens can hide them', async () => {
  await withDb(async (userId) => {
    scheduledMessagesDb.create({ userId, sessionId: SESSION_ID, content: '이어서', options: buildResumeOptions({}, 1), scheduledFor: new Date(Date.now() + 60_000) });
    scheduledMessagesService.schedule({ userId, sessionId: SESSION_ID, content: 'mine', scheduledFor: new Date(Date.now() + 120_000).toISOString() });
    const open = scheduledMessagesService.listOpen(userId);
    assert.deepEqual(open.map((row) => [row.content, row.serverCreated, row.createdBy]), [['이어서', true, 'server'], ['mine', false, 'user']]);
  });
});

test('the open list names each row\'s session and project so the "예약" panel can open it (W6)', async () => {
  await withDb(async (userId) => {
    const sessionRow = sessionsDb.getSessionById(SESSION_ID)!;
    const project = projectsDb.getProjectPath(sessionRow.project_path!)!;
    scheduledMessagesService.schedule({ userId, sessionId: SESSION_ID, content: 'mine', scheduledFor: new Date(Date.now() + 120_000).toISOString() });
    const [row] = scheduledMessagesService.listOpen(userId);
    assert.equal(row.sessionTitle, 'Everyday session');
    assert.equal(row.provider, 'claude');
    assert.equal(row.projectPath, sessionRow.project_path);
    assert.equal(row.projectId, project.project_id);
    assert.equal(row.projectName, path.basename(sessionRow.project_path!), 'no custom name: the folder name');
  });
});

// --- Claude's tools ---------------------------------------------------------

test('schedule_message stores Claude\'s request for this session with the turn\'s permission mode, and returns the local time', async () => {
  await inZone('Asia/Seoul', async () => {
    await withDb(async (userId) => {
      const now = new Date('2026-11-04T06:30:00.000Z');
      const context = { sessionId: SESSION_ID, userId, runOptions: { permissionMode: 'acceptEdits', model: 'haiku', naruAuto: 'rate_limit_resume', naruAutoAttempt: 1, cwd: '/x' } };
      const result = await scheduleFromTool({ content: 'README 첫 줄을 읽어서 알려 줘', in_minutes: 5 }, context, now);
      assert.equal(result.scheduled, true);
      assert.equal(result.local, '2026-11-04 15:35');
      assert.equal(result.now, '2026-11-04 15:30');
      assert.equal(result.inMinutes, 5);
      assert.equal(result.timeZone, 'Asia/Seoul');

      const row = scheduledMessagesDb.getById(result.id)!;
      assert.equal(row.session_id, SESSION_ID);
      assert.equal(row.created_by, 'claude');
      // naru (2026-12-10): the turn's model is not copied — it runs on the conversation's model then.
      assert.deepEqual(JSON.parse(row.options), { permissionMode: 'acceptEdits' }, 'never marked as naru\'s own resume');
      assert.equal(result.conversation, 'this conversation');
      assert.match(result.runsOn, /conversation's model/);

      const daily = await scheduleFromTool({ content: '오늘 할 일 정리', at: '08:00', repeat: 'weekdays' }, context, now);
      assert.equal(daily.local, '2026-11-05 08:00');
      assert.equal(daily.repeat, 'weekdays 08:00');
      const titled = await scheduleFromTool({ content: '[운영 예약] 길게 쓴 요청', title: '  일본어   유튜브 업로드 ', in_minutes: 10 }, context, now);
      assert.equal(titled.title, '일본어 유튜브 업로드');
      assert.deepEqual(JSON.parse(scheduledMessagesDb.getById(titled.id)!.options), { permissionMode: 'acceptEdits', naruTitle: '일본어 유튜브 업로드' });
      assert.equal(listFromTool(context, now).scheduled.find((entry) => entry.id === titled.id)?.title, '일본어 유튜브 업로드');
      const every = await scheduleFromTool({ content: '빌드 확인', every_minutes: 30 }, context, now);
      assert.equal(every.repeat, 'every 30 min');
      assert.equal(every.local, '2026-11-04 16:00');
    });
  });
});

test('list_scheduled and cancel_scheduled only see this session\'s user and Claude schedules', async () => {
  await withDb(async (userId) => {
    const context = { sessionId: SESSION_ID, userId, runOptions: {} };
    const mine = await scheduleFromTool({ content: 'later', in_minutes: 10 }, context);
    const resume = scheduledMessagesDb.create({ userId, sessionId: SESSION_ID, content: '이어서', options: buildResumeOptions({}, 1), scheduledFor: new Date(Date.now() + 60_000) });
    const elsewhere = await scheduleFromTool({ content: 'other', in_minutes: 10 }, { ...context, sessionId: OTHER_SESSION });

    assert.deepEqual(listFromTool(context).scheduled.map((row) => [row.id, row.by]), [[mine.id, 'claude']]);
    assert.throws(() => cancelFromTool(resume.id, context), /No schedule/);
    assert.throws(() => cancelFromTool(elsewhere.id, context), /No schedule/);
    assert.deepEqual(cancelFromTool(mine.id, context), { cancelled: true, id: mine.id });
    assert.equal(scheduledMessagesDb.getById(mine.id)!.status, 'cancelled');
    assert.equal(listFromTool(context).scheduled.length, 0);
  });
});

test('the SDK tool reports a bad time as a tool error instead of throwing', async () => {
  await withDb(async (userId) => {
    const [scheduleTool] = createScheduleTools({ sessionId: SESSION_ID, userId, runOptions: {} }) as unknown as Array<{ name: string; handler: (args: unknown, extra: unknown) => Promise<{ isError?: boolean; content: Array<{ text: string }> }> }>;
    assert.equal(scheduleTool.name, 'schedule_message');
    const bad = await scheduleTool.handler({ content: 'x', in_minutes: 5, at: '08:00' }, {});
    assert.equal(bad.isError, true);
    assert.match(bad.content[0].text, /not both/);
    const good = await scheduleTool.handler({ content: 'x', in_minutes: 5 }, {});
    assert.equal(good.isError, undefined);
    assert.equal(JSON.parse(good.content[0].text).scheduled, true);
  });
});

test('naru sessions do not get CronCreate, and keep the user\'s own disallowed tools and ScheduleWakeup/Monitor', () => {
  assert.deepEqual(NARU_DISALLOWED_TOOLS, ['CronCreate']);
  assert.deepEqual(mapCliOptionsToSDK({}).disallowedTools, ['CronCreate']);
  const withUser = mapCliOptionsToSDK({ toolsSettings: { allowedTools: [], disallowedTools: ['WebFetch', 'CronCreate'], skipPermissions: false } });
  assert.deepEqual(withUser.disallowedTools, ['WebFetch', 'CronCreate']);
  assert.ok(!withUser.disallowedTools.includes('ScheduleWakeup'));
  assert.ok(!withUser.disallowedTools.includes('Monitor'));
});

// --- hub ----------------------------------------------------------------------

test('the hub lists every computer\'s schedules, each remote row tagged and routed back to its computer', async () => {
  resetHubHealth();
  const RM = { id: 'rm-1', name: 'RM', origin: 'https://rm-x.tail1.ts.net' };
  const REMOTE_ID = 'abcdefab-1111-4222-8333-444455556666';
  const realFetch = globalThis.fetch;
  const remoteCalls: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith('http://127.0.0.1')) return realFetch(input, init);
    if (url.endsWith('/api/auth/tailscale')) return new Response(JSON.stringify({ token: 'T' }), { status: 200 });
    remoteCalls.push(url);
    if (url.includes('/api/scheduled-messages')) {
      return new Response(JSON.stringify({ success: true, data: [{ id: REMOTE_ID, sessionId: 'remote-session', content: 'RM job', scheduledFor: '2026-11-04T07:00:00.000Z', status: 'pending', serverCreated: false }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  try {
    await withDb(async () => {
      saveRemoteComputers([RM]);
      const app = express();
      app.use('/api', createHubAggregateMiddleware());
      app.get('/api/scheduled-messages', (_request, response) => response.json({ success: true, data: [{ id: 'local-1', sessionId: 'local-session', content: 'Mac job', scheduledFor: '2026-11-04T08:00:00.000Z', status: 'missed', serverCreated: false }] }));
      const server = app.listen(0);
      try {
        const port = (server.address() as { port: number }).port;
        const merged = await (await realFetch(`http://127.0.0.1:${port}/api/scheduled-messages`)).json() as { success: boolean; data: Array<{ id: string; computerId?: string; computerName?: string }> };
        assert.equal(merged.success, true);
        assert.deepEqual(merged.data.map((row) => [row.id, row.computerId ?? null, row.computerName ?? null]), [[REMOTE_ID, 'rm-1', 'RM'], ['local-1', null, null]], 'soonest first, the remote one labelled');
        assert.equal(ownerOf(REMOTE_ID), 'rm-1', 'a hub DELETE of this id goes to RM');

        // One session's schedules are not merged: routing sends that request to the session's computer.
        remoteCalls.length = 0;
        const one = await (await realFetch(`http://127.0.0.1:${port}/api/scheduled-messages?sessionId=local-session`)).json() as { data: unknown[] };
        assert.equal(one.data.length, 1);
        assert.equal(remoteCalls.length, 0);
      } finally {
        server.close();
      }
    });
  } finally {
    globalThis.fetch = realFetch;
    resetHubHealth();
  }
});

test('an existing scheduled_messages table gains the new columns without losing rows', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'everyday-migrate-'));
  const previous = process.env.DATABASE_PATH;
  closeConnection();
  process.env.DATABASE_PATH = path.join(dir, 'auth.db');
  try {
    await initializeDatabase();
    const user = userDb.createUser('old', 'hash');
    sessionsDb.createAppSession(SESSION_ID, 'claude', dir, 'old');
    const { getConnection } = await import('@/modules/database/connection.js');
    const db = getConnection();
    // Make it look like a hub DB from before M11.
    for (const column of ['repeat_kind', 'repeat_time', 'created_by', 'missed_at']) {
      db.exec(`ALTER TABLE scheduled_messages DROP COLUMN ${column}`);
    }
    db.prepare(`INSERT INTO scheduled_messages (id, user_id, session_id, content, options, scheduled_for, status, repeat_every_minutes) VALUES ('old-row', ?, ?, 'old', '{}', '2026-11-04T08:00:00.000Z', 'pending', 15)`).run(user.id, SESSION_ID);
    closeConnection();
    await initializeDatabase();
    const row = scheduledMessagesDb.getById('old-row')!;
    assert.equal(row.content, 'old');
    assert.equal(row.repeat_every_minutes, 15);
    assert.equal(row.repeat_kind, null);
    assert.equal(row.created_by, null);
    assert.equal(row.missed_at, null);
  } finally {
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = previous;
    await rm(dir, { recursive: true, force: true });
  }
});

test('every scheduled turn runs in bypassPermissions, whatever mode was saved with it', async () => {
  const { scheduledRunOptions } = await import('@/modules/scheduled-messages/services/scheduled-message-dispatcher.service.js');
  assert.equal(scheduledRunOptions('{}').permissionMode, 'bypassPermissions', 'nothing saved (the restart script, the API)');
  const saved = scheduledRunOptions(JSON.stringify({ permissionMode: 'default', model: 'haiku', naruAuto: 'limit' }));
  assert.equal(saved.permissionMode, 'bypassPermissions', 'a saved default mode');
  assert.equal(saved.model, 'haiku', 'other options stay');
  assert.equal(saved.naruAuto, 'limit', 'naru resumes stay recognisable');
  assert.equal(scheduledRunOptions('not json').permissionMode, 'bypassPermissions');
});
