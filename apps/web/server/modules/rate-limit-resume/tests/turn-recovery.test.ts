import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, inflightTurnsDb, initializeDatabase, scheduledMessagesDb, sessionsDb, userDb, userPreferencesDb } from '@/modules/database/index.js';
import { buildResumeOptions, RECOVERY_MARKER, recoverInterruptedTurns } from '@/modules/rate-limit-resume/index.js';
import { scheduledMessagesService } from '@/modules/scheduled-messages/services/scheduled-messages.service.js';

const SESSION_ID = 'recovery-session';

async function withDb(fn: (userId: number) => void | Promise<void>) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'turn-recovery-'));
  const previous = process.env.DATABASE_PATH;
  closeConnection();
  process.env.DATABASE_PATH = path.join(dir, 'auth.db');
  await initializeDatabase();
  try {
    const user = userDb.createUser('recovery-user', 'hash');
    sessionsDb.createAppSession(SESSION_ID, 'claude', dir, 'Recovery session');
    await fn(Number(user.id));
  } finally {
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = previous;
    await rm(dir, { recursive: true, force: true });
  }
}

test('a turn left running by a server stop is resumed with Continue (or 이어서 in ko) under its original mode', async () => {
  await withDb((userId) => {
    inflightTurnsDb.start({ sessionId: SESSION_ID, userId, runId: 'run-1', options: { permissionMode: 'default', toolsSettings: { skipPermissions: false } } });
    const now = Date.parse('2026-10-27T02:00:00Z');
    assert.equal(recoverInterruptedTurns(now), 1);
    const [row] = scheduledMessagesDb.listForSession(userId, SESSION_ID);
    assert.equal(row.content, 'Continue');
    assert.equal(new Date(row.scheduled_for).getTime(), now + 5000);
    const options = JSON.parse(row.options);
    assert.equal(options.permissionMode, 'default', 'not raised to bypass');
    assert.deepEqual(options.toolsSettings, { skipPermissions: false });
    assert.equal(options.naruAuto, 'turn_recovery');
    assert.equal(inflightTurnsDb.list().length, 0, 'rows are consumed');

    userPreferencesDb.savePreferences(userId, { userLanguage: 'ko' });
    inflightTurnsDb.start({ sessionId: SESSION_ID, userId, runId: 'run-2', options: { permissionMode: 'default' } });
    assert.equal(recoverInterruptedTurns(now), 1);
    const rows = scheduledMessagesDb.listForSession(userId, SESSION_ID);
    assert.equal(rows[rows.length - 1].content, '이어서');
  });
});

test('a finished turn leaves nothing to recover, and a newer run keeps its row', async () => {
  await withDb((userId) => {
    inflightTurnsDb.start({ sessionId: SESSION_ID, userId, runId: 'old', options: {} });
    inflightTurnsDb.start({ sessionId: SESSION_ID, userId, runId: 'new', options: {} });
    inflightTurnsDb.finish(SESSION_ID, 'old');
    assert.equal(inflightTurnsDb.list().length, 1, 'the superseded run does not clear the newer run');
    inflightTurnsDb.finish(SESSION_ID, 'new');
    assert.equal(recoverInterruptedTurns(), 0);
  });
});

test('a recovery turn that is cut off twice more is not resumed again', async () => {
  await withDb((userId) => {
    inflightTurnsDb.start({ sessionId: SESSION_ID, userId, runId: 'r', options: { permissionMode: 'default', naruAuto: 'turn_recovery', naruAutoAttempt: 2 } });
    assert.equal(recoverInterruptedTurns(), 0);
    assert.equal(scheduledMessagesDb.listForSession(userId, SESSION_ID).length, 0);
  });
});

// naru (2026-12-16): a queued or steered message that continued the session after
// the restart makes the waiting "이어서" unnecessary.
test('a new turn cancels only this session\'s pending turn-recovery resume', async () => {
  await withDb((userId) => {
    const other = 'recovery-other';
    sessionsDb.createAppSession(other, 'gemini', os.tmpdir(), 'Other session');
    const due = new Date(Date.now() + 5000);
    const recovery = scheduledMessagesDb.create({ userId, sessionId: SESSION_ID, content: '이어서', options: buildResumeOptions({}, 1, RECOVERY_MARKER), scheduledFor: due });
    const limit = scheduledMessagesDb.create({ userId, sessionId: SESSION_ID, content: '이어서', options: buildResumeOptions({}, 1), scheduledFor: due });
    const mine = scheduledMessagesDb.create({ userId, sessionId: SESSION_ID, content: 'my reminder', options: {}, scheduledFor: due });
    const elsewhere = scheduledMessagesDb.create({ userId, sessionId: other, content: '이어서', options: buildResumeOptions({}, 1, RECOVERY_MARKER), scheduledFor: due });

    assert.equal(scheduledMessagesService.cancelRecoveryResumes(SESSION_ID), 1);
    const status = (id: string) => scheduledMessagesDb.getById(id)?.status;
    assert.equal(status(recovery!.id), 'cancelled');
    assert.equal(status(limit!.id), 'pending', 'a plan-limit resume waits for its window');
    assert.equal(status(mine!.id), 'pending', "the user's own schedule is untouched");
    assert.equal(status(elsewhere!.id), 'pending', 'other sessions keep theirs');
    assert.equal(scheduledMessagesService.cancelRecoveryResumes(SESSION_ID), 0);
  });
});
