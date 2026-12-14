import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase } from '@/modules/database/index.js';
import { normalizeUrlPattern, pageCommentsDb } from '@/modules/side-view/page-comments.db.js';

async function withDb(fn: (dir: string) => Promise<void> | void) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-page-comments-'));
  const prevDb = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = path.join(dir, 'test.db');
  closeConnection();
  await initializeDatabase();
  try {
    await fn(dir);
  } finally {
    closeConnection();
    if (prevDb === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDb;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('T3c: normalizeUrlPattern strips query and hash so pins match across reloads', () => {
  assert.equal(normalizeUrlPattern('http://localhost:3001/dashboard/?tab=1#top'), 'http://localhost:3001/dashboard');
  assert.equal(normalizeUrlPattern('http://localhost:3001/'), 'http://localhost:3001');
});

test('T3c: page_comments CRUD, filtering by URL/status, reply, and resolve work end-to-end', async () => {
  await withDb((dir) => {
    const c1 = pageCommentsDb.create({
      projectPath: dir,
      sessionId: 'sess-1',
      url: 'http://localhost:3001/settings?tab=voice',
      selector: '[data-naru="save-btn"]',
      xPct: 0.42,
      yPct: 0.18,
      note: 'Make this button slightly larger',
    });
    assert.equal(c1.status, 'open');
    assert.equal(c1.url_pattern, 'http://localhost:3001/settings');

    const c2 = pageCommentsDb.create({
      projectPath: dir,
      sessionId: 'sess-1',
      url: 'http://localhost:3001/other',
      note: 'Check spacing',
    });

    const settingsOnly = pageCommentsDb.list({ projectPath: dir, url: 'http://localhost:3001/settings#section' });
    assert.equal(settingsOnly.length, 1);
    assert.equal(settingsOnly[0].id, c1.id);

    const updated = pageCommentsDb.update(c1.id, { status: 'resolved', reply: 'Increased padding to px-4.' });
    assert.equal(updated?.status, 'resolved');
    assert.equal(updated?.reply, 'Increased padding to px-4.');

    const openOnly = pageCommentsDb.list({ projectPath: dir, status: 'open' });
    assert.equal(openOnly.length, 1);
    assert.equal(openOnly[0].id, c2.id);

    assert.equal(pageCommentsDb.remove(c2.id), true);
    assert.equal(pageCommentsDb.list({ projectPath: dir, status: 'open' }).length, 0);
  });
});
