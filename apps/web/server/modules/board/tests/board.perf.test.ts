import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { closeConnection, getConnection, initializeDatabase, projectsDb, sessionsDb } from '@/modules/database/index.js';
import { presentCard, presentCards } from '@/modules/board/board.present.js';
import { createBoardService, type Card, type CardStore } from '@/modules/board/board.service.js';
import { createDbCardStore } from '@/modules/board/board.store.js';

test('listFinishedUnread caches across polls and invalidates on writes/drops', () => {
  const rows = new Map<string, Card>();
  let listCalls = 0;
  const store: CardStore = {
    getCard: (id) => rows.get(id) ?? null,
    saveCard: (card) => { rows.set(card.sessionId, card); return card; },
    listCards: () => { listCalls += 1; return [...rows.values()]; },
    dropCard: (id) => { rows.delete(id); },
    recordTransition: () => {},
  };
  let clock = 1_700_000_000_000;
  const board = createBoardService({ store, now: () => (clock += 1000) });

  board.onTurnStarted('s1', { projectPath: '/p' });
  board.onTurnSettled('s1', 'done');

  assert.equal(board.listFinishedUnread().length, 1);
  assert.equal(listCalls, 1);
  // Repeated polls hit the cache with zero store scans.
  assert.equal(board.listFinishedUnread().length, 1);
  assert.equal(board.listFinishedUnread().length, 1);
  assert.equal(listCalls, 1);

  // Marking read invalidates the cache.
  board.markRead('s1');
  assert.equal(board.listFinishedUnread().length, 0);
  assert.equal(listCalls, 2);

  // Another turn settled + dropped invalidates the cache cleanly.
  board.onTurnStarted('s2', { projectPath: '/p' });
  board.onTurnSettled('s2', 'done');
  assert.equal(board.listFinishedUnread().length, 1);
  board.dropCard('s2');
  assert.equal(board.listFinishedUnread().length, 0);
});

test('listCards with recentDays keeps all non-done cards and recent done cards while hiding ancient done cards', () => {
  const rows = new Map<string, Card>();
  const store: CardStore = {
    getCard: (id) => rows.get(id) ?? null,
    saveCard: (card) => { rows.set(card.sessionId, card); return card; },
    listCards: () => [...rows.values()],
    dropCard: (id) => { rows.delete(id); },
    recordTransition: () => {},
  };
  const nowMs = Date.parse('2026-12-11T00:00:00.000Z');
  const day = 24 * 60 * 60 * 1000;
  let clock = nowMs - 30 * day;
  const board = createBoardService({ store, now: () => clock });

  // 30 days ago: one old done card and one old idle card
  board.onTurnStarted('old-done', { projectPath: '/p', firstLine: 'old done' });
  board.markDone('old-done');
  board.onTurnStarted('old-idle', { projectPath: '/p', firstLine: 'old idle' });
  board.onTurnSettled('old-idle', 'done');

  // 2 days ago: recent done card
  clock = nowMs - 2 * day;
  board.onTurnStarted('recent-done', { projectPath: '/p', firstLine: 'recent done' });
  board.markDone('recent-done');

  clock = nowMs;
  const recentIds = board.listCards(null, { recentDays: 7 }).map((c) => c.sessionId);
  assert.deepEqual(recentIds.sort(), ['old-idle', 'recent-done']);
  // Full query still retains old-done in storage (nothing deleted).
  assert.equal(board.listCards(null).length, 3);
});

test('presentCards batches lookups, filters registered projects, and omits server-only lastRunOptions', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-board-present-'));
  const dbPath = path.join(dir, 'auth.db');
  const prevPath = process.env.DATABASE_PATH;
  try {
    closeConnection();
    process.env.DATABASE_PATH = dbPath;
    await initializeDatabase();

    projectsDb.createProjectPath('/reg-proj', 'Registered');
    getConnection().prepare('UPDATE projects SET isRegistered = 1, isArchived = 0 WHERE project_path = ?').run('/reg-proj');
    projectsDb.createProjectPath('/unreg-proj', 'Unregistered');
    getConnection().prepare('UPDATE projects SET isRegistered = 0, isArchived = 0 WHERE project_path = ?').run('/unreg-proj');

    getConnection().prepare(
      'INSERT INTO sessions (session_id, provider, project_path, custom_name) VALUES (?, ?, ?, ?)',
    ).run('sess-reg', 'gemini', '/reg-proj', 'Gemini Task');

    const board = createBoardService({ store: createDbCardStore() });
    board.onTurnStarted('sess-reg', {
      projectPath: '/reg-proj',
      firstLine: 'hello',
      runOptions: { permissionMode: 'bypassPermissions', model: 'gemini-4-neon' },
    });
    board.onTurnStarted('sess-unreg', {
      projectPath: '/unreg-proj',
      firstLine: 'hidden',
      runOptions: { permissionMode: 'default' },
    });

    const single = presentCard(board.getCard('sess-reg')!);
    assert.equal('lastRunOptions' in single, false);
    assert.equal(single.sessionTitle, 'Gemini Task');
    assert.equal(single.provider, 'gemini');
    assert.equal(single.projectName, 'Registered');

    const batched = presentCards(board.listCards(null), {
      isRegisteredProjectPath: (p) => p === '/reg-proj',
    });
    assert.equal(batched.length, 1);
    assert.deepEqual(batched[0], single);
  } finally {
    closeConnection();
    if (prevPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevPath;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
