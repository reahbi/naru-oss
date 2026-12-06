import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, inflightTurnsDb, initializeDatabase, scheduledMessagesDb, sessionsDb, userDb, userPreferencesDb } from '@/modules/database/index.js';
import { recoverInterruptedTurns } from '@/modules/rate-limit-resume/index.js';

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
