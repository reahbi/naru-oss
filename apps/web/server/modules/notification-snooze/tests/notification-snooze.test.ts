import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase } from '@/modules/database/index.js';
import { claimDueSnoozes, createSnoozeToken, snooze, verifySnoozeToken } from '@/modules/notification-snooze/index.js';

async function withDb(run: () => Promise<void> | void) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'naru-snooze-'));
  const previous = process.env.DATABASE_PATH;
  closeConnection();
  process.env.DATABASE_PATH = path.join(dir, 'auth.db');
  await initializeDatabase();
  try {
    await run();
  } finally {
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = previous;
    await rm(dir, { recursive: true, force: true });
  }
}

test('a snooze token is bound to its user, tag and lifetime, and cannot be altered', async () => {
  await withDb(() => {
    const now = Date.parse('2026-10-27T00:00:00Z');
    const token = createSnoozeToken(7, 'claude:s1:card.review', now);
    assert.equal(verifySnoozeToken(token, 'claude:s1:card.review', now + 1000), '7');
    assert.equal(verifySnoozeToken(token, 'claude:s2:card.review', now), null, 'other tag');
    assert.equal(verifySnoozeToken(token, 'claude:s1:card.review', now + 8 * 24 * 3600 * 1000), null, 'expired');
    const [body, mac] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ u: '1', t: 'claude:s1:card.review', e: now + 1e9 })).toString('base64url');
    assert.equal(verifySnoozeToken(`${forged}.${mac}`, 'claude:s1:card.review', now), null, 'tampered body');
    assert.equal(verifySnoozeToken(`${body}.x${mac.slice(1)}`, 'claude:s1:card.review', now), null, 'tampered mac');
  });
});

test('snoozed notifications come back once, when due', async () => {
  await withDb(() => {
    const now = Date.parse('2026-10-27T00:00:00Z');
    snooze(7, { title: 'Fix login', body: 'Claude: Needs your review', data: { tag: 't1', sessionId: 's1' } }, 60, now);
    assert.deepEqual(claimDueSnoozes(now + 59 * 60_000), []);
    const due = claimDueSnoozes(now + 61 * 60_000);
    assert.equal(due.length, 1);
    assert.equal(due[0].userId, 7);
    assert.equal(due[0].payload.body, 'Claude: Needs your review');
    assert.deepEqual(claimDueSnoozes(now + 120 * 60_000), [], 'sent once');
  });
});
