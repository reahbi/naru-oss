import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, getConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import {
  DEFAULT_IDLE_ARCHIVE_DAYS,
  archiveIdleSessions,
  readIdleArchiveDays,
  writeIdleArchiveDays,
} from '@/modules/naru-idle-archive/index.js';

/**
 * naru: the sweep that hides sessions nobody has written to for a while.
 *
 * The age comparison runs in SQLite over ISO timestamps, which is exactly the
 * kind of thing that looks right and silently matches nothing, so the window
 * is exercised against real rows rather than a mocked clock.
 */

async function withIsolatedDatabase(runTest: () => void | Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'idle-archive-'));

  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await initializeDatabase();

  try {
    await runTest();
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

/** Backdates a session the way a quiet conversation ages: by its `updated_at`. */
function setLastActivityDaysAgo(sessionId: string, days: number): void {
  const updatedAt = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  getConnection()
    .prepare('UPDATE sessions SET updated_at = ? WHERE session_id = ?')
    .run(updatedAt, sessionId);
}

test('the sweep archives sessions past the window and leaves the rest alone', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createSession('session-stale', 'claude', '/workspace/bridge', 'Stale');
    sessionsDb.createSession('session-yesterday', 'claude', '/workspace/bridge', 'Yesterday');
    sessionsDb.createSession('session-now', 'claude', '/workspace/bridge', 'Now');
    setLastActivityDaysAgo('session-stale', 5);
    setLastActivityDaysAgo('session-yesterday', 1);

    const { idleDays, archived } = archiveIdleSessions();

    assert.equal(idleDays, DEFAULT_IDLE_ARCHIVE_DAYS);
    assert.deepEqual(archived, ['session-stale']);
    assert.deepEqual(
      sessionsDb.getArchivedSessions().map((session) => session.session_id),
      ['session-stale'],
    );
    assert.deepEqual(
      sessionsDb.getAllSessions().map((session) => session.session_id).sort(),
      ['session-now', 'session-yesterday'],
    );
  });
});

test('the window is read from app config, and 0 turns the sweep off', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createSession('session-stale', 'claude', '/workspace/bridge', 'Stale');
    setLastActivityDaysAgo('session-stale', 10);

    assert.equal(writeIdleArchiveDays(0), 0);
    assert.equal(readIdleArchiveDays(), 0);
    assert.deepEqual(archiveIdleSessions().archived, []);
    assert.deepEqual(sessionsDb.getArchivedSessions(), []);

    assert.equal(writeIdleArchiveDays(7), 7);
    assert.deepEqual(archiveIdleSessions().archived, ['session-stale']);
  });
});

test('an unusable window falls back to the default, and a long one is clamped', async () => {
  await withIsolatedDatabase(() => {
    assert.equal(writeIdleArchiveDays('not a number'), DEFAULT_IDLE_ARCHIVE_DAYS);
    assert.equal(writeIdleArchiveDays(-3), 0);
    assert.equal(writeIdleArchiveDays(100_000), 365);
    assert.equal(writeIdleArchiveDays(2.7), 2);
  });
});

test('a session already archived is not announced again', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createSession('session-stale', 'claude', '/workspace/bridge', 'Stale');
    setLastActivityDaysAgo('session-stale', 4);
    sessionsDb.updateSessionIsArchived('session-stale', true);

    assert.deepEqual(archiveIdleSessions().archived, []);
  });
});
