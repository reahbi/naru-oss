import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, projectsDb, scheduledMessagesDb, sessionsDb, userDb } from '@/modules/database/index.js';
import { describeRepeat, nextOccurrence, readRepeatRule } from '@/modules/scheduled-messages/schedule-time.js';
import { scheduledMessagesService } from '@/modules/scheduled-messages/services/scheduled-messages.service.js';

// naru (일정 화면, 2026-11-09): weekly repeats, run limits, pause and edit.

const SESSION_ID = 'schedule-screen-session';

async function withDb(run: (userId: number) => void | Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(tmpdir(), 'naru-schedule-screen-'));
  const previous = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = path.join(dir, 'auth.db');
  closeConnection();
  await initializeDatabase();
  try {
    const userId = Number(userDb.createUser('schedule-user', 'hash').id);
    projectsDb.createProjectPath('/tmp/schedule-project', 'schedule-project');
    sessionsDb.createAppSession(SESSION_ID, 'claude', '/tmp/schedule-project', 'schedule');
    await run(userId);
  } finally {
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = previous;
    await rm(dir, { recursive: true, force: true });
  }
}

const daily = (time: string) => ({ kind: 'daily', time });

test('a weekly rule lands on its weekday and rejects a bad one', () => {
  const rule = readRepeatRule({ kind: 'weekly', time: '09:30', weekday: 3 });
  assert.ok(rule);
  const next = nextOccurrence(rule, new Date(2026, 10, 9, 10, 0));
  assert.equal(next.getDay(), 3);
  assert.equal(next.getDate(), 11);
  assert.equal(describeRepeat(rule, null), 'weekly Wed 09:30');
  assert.equal(readRepeatRule({ kind: 'weekly', time: '09:30', weekday: 9 }), null);
  assert.equal(readRepeatRule({ kind: 'weekly', time: '09:30' }), null);
});

test('a run limit sends the last run and then ends the repeat', async () => {
  await withDb((userId) => {
    const created = scheduledMessagesService.schedule({ userId, sessionId: SESSION_ID, content: 'digest', repeat: daily('08:00'), maxRuns: 2 });
    const due = new Date(new Date(created.scheduledFor).getTime() + 1000);
    assert.equal(scheduledMessagesDb.claimDue(due).length, 1);
    assert.equal(scheduledMessagesDb.getById(created.id)?.status, 'pending');
    assert.equal(scheduledMessagesDb.getById(created.id)?.run_count, 1);
    const second = new Date(new Date(scheduledMessagesDb.getById(created.id)!.scheduled_for).getTime() + 1000);
    assert.equal(scheduledMessagesDb.claimDue(second).length, 1, 'the last allowed run still goes out');
    assert.equal(scheduledMessagesDb.getById(created.id)?.status, 'sent');
  });
});

test('a paused repeat is not claimed and restarts from a future slot', async () => {
  await withDb((userId) => {
    const created = scheduledMessagesService.schedule({ userId, sessionId: SESSION_ID, content: 'digest', repeat: daily('08:00') });
    const pausedAt = new Date(created.scheduledFor);
    assert.ok(scheduledMessagesService.setPaused(userId, created.id, true).pausedAt);
    const late = new Date(pausedAt.getTime() + 3 * 86_400_000);
    assert.equal(scheduledMessagesDb.claimDue(late).length, 0);
    const resumed = scheduledMessagesService.setPaused(userId, created.id, false, late);
    assert.equal(resumed.pausedAt, null);
    assert.ok(new Date(resumed.scheduledFor) > late, 'the slots it slept through are not sent');
  });
});

test('only a repeat can be paused', async () => {
  await withDb((userId) => {
    const once = scheduledMessagesService.schedule({ userId, sessionId: SESSION_ID, content: 'once', scheduledFor: new Date(Date.now() + 60_000).toISOString() });
    assert.throws(() => scheduledMessagesService.setPaused(userId, once.id, true), /already been sent/);
  });
});

test('an edit replaces the request and timing and starts the count over', async () => {
  await withDb((userId) => {
    const created = scheduledMessagesService.schedule({ userId, sessionId: SESSION_ID, content: 'old', repeat: daily('08:00'), maxRuns: 3 });
    scheduledMessagesDb.claimDue(new Date(new Date(created.scheduledFor).getTime() + 1000));
    const updated = scheduledMessagesService.update(userId, created.id, {
      content: 'new',
      options: { naruTitle: '아침 뉴스' },
      repeat: { kind: 'weekly', time: '10:00', weekday: 1 },
      maxRuns: 5,
    });
    assert.equal(updated.content, 'new');
    assert.deepEqual(updated.repeat, { kind: 'weekly', time: '10:00', weekday: 1 });
    assert.equal(updated.maxRuns, 5);
    assert.equal(updated.runCount, 0);
    assert.equal(updated.options.naruTitle, '아침 뉴스');
    assert.equal(new Date(updated.scheduledFor).getDay(), 1);
  });
});

test('validate rejects a bad form without saving', async () => {
  await withDb((userId) => {
    assert.throws(() => scheduledMessagesService.validate({ content: 'x', repeat: { kind: 'weekly', time: '10:00', weekday: 8 } }), /repeat must be/);
    assert.throws(() => scheduledMessagesService.validate({ content: 'x', repeat: daily('08:00'), maxRuns: 0 }), /maxRuns/);
    assert.equal(scheduledMessagesService.listOpen(userId).length, 0);
  });
});
