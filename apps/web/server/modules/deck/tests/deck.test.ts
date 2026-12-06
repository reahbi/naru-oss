import assert from 'node:assert/strict';
import { once } from 'node:events';
import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';

import { closeConnection, initializeDatabase, projectsDb, scheduledMessagesDb, sessionsDb, userDb, workLogDb } from '@/modules/database/index.js';
import type { WorkLogRow } from '@/modules/database/index.js';
import { buildDeckSessions, createDeckRouter, deckStateOf, normalizeDeckSettings } from '@/modules/deck/index.js';
import { ingestTranscript } from '@/modules/flow/index.js';

// naru (M15, specs/deck.md §5–§6, §10): the deck rows one computer answers.

const SID = '33333333-4444-5555-6666-777777777777';
const NOW = Date.parse('2026-11-15T12:00:00.000Z');

const row = (extra: Partial<WorkLogRow> = {}): WorkLogRow => ({
  session_id: SID, turn_index: 0, project_path: null, started_at: '2026-11-15T11:50:00.000Z', ended_at: '2026-11-15T11:55:00.000Z',
  ask: '조사해줘', answer: '조사했습니다.', preview: '조사했습니다.', tool_count: 1, files: '[]', commits: '[]', outcome: 'done', waiting: null,
  asks_user: 0, kind: null, head: null, body: null, topic_changed: null, summarized_at: null, anchor: null, links: '[]', ...extra,
});
const board = (extra: Record<string, unknown> = {}) => ({ state: 'idle', waitingKind: null, lastActivityAt: '2026-11-15T11:55:00.000Z', readAt: null, ...extra });

test('deck states: finished unread / opened, running, asking, stopped, limit', () => {
  assert.deepEqual(deckStateOf(row(), null, NOW), { state: 'new', waiting: null }, 'a finished turn nobody opened');
  assert.deepEqual(deckStateOf(row(), board({ readAt: '2026-11-15T11:56:00.000Z' }), NOW), { state: 'seen', waiting: null }, 'opened after it ended');
  assert.deepEqual(deckStateOf(row({ outcome: 'running', ended_at: '2026-11-15T11:59:30.000Z' }), null, NOW).state, 'run');
  assert.deepEqual(deckStateOf(row({ outcome: 'running', waiting: 'question' }), null, NOW), { state: 'wait', waiting: 'question' });
  assert.deepEqual(deckStateOf(row({ asks_user: 1 }), null, NOW), { state: 'wait', waiting: 'confirm' }, 'a reply that ends by asking');
  assert.deepEqual(deckStateOf(row({ outcome: 'stopped' }), null, NOW).state, 'stop');
  assert.deepEqual(deckStateOf(row({ outcome: 'limit' }), null, NOW).state, 'limit');
  assert.deepEqual(deckStateOf(row(), board({ state: 'approval_wait', waitingKind: 'approval', lastActivityAt: '2026-11-15T11:58:00.000Z' }), NOW), { state: 'wait', waiting: 'approval' }, 'the board knows it waits on the user');
});

async function withDb(run: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'naru-deck-'));
  const previous = process.env.DATABASE_PATH;
  closeConnection();
  process.env.DATABASE_PATH = path.join(dir, 'auth.db');
  await initializeDatabase();
  try {
    await run(dir);
  } finally {
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = previous;
    await rm(dir, { recursive: true, force: true });
  }
}

let clock = Date.now() - 30 * 60_000;
const at = () => new Date((clock += 60_000)).toISOString();
const jsonl = (rows: unknown[]) => rows.map((value) => JSON.stringify(value)).join('\n') + '\n';

async function addSession(dir: string, sessionId: string, folder: string, rows: Array<['user' | 'assistant', string]>, entrypoint = 'sdk-ts') {
  const project = path.join(dir, folder);
  projectsDb.registerProject(project);
  const file = path.join(dir, `${sessionId}.jsonl`);
  sessionsDb.createSession(sessionId, 'claude', project, '첫 메시지', new Date().toISOString(), new Date().toISOString(), file, 'auto');
  await writeFile(file, jsonl(rows.map(([type, text]) => (type === 'user'
    ? { type, sessionId, entrypoint, timestamp: at(), message: { role: 'user', content: text } }
    : { type, sessionId, entrypoint, timestamp: at(), message: { role: 'assistant', content: [{ type: 'text', text }] } }))));
  await ingestTranscript(file, sessionId);
  return file;
}

test('a program calling claude -p (entrypoint sdk-cli) is not on the deck until naru continues it', async () => {
  await withDb(async (dir) => {
    clock = Date.now() - 30 * 60_000;
    const file = await addSession(dir, SID, 'macro', [['user', '사용자 말을 보기로 바꿔라'], ['assistant', '어느 병동을 대상으로 할까요?']], 'sdk-cli');
    await addSession(dir, '55555555-6666-7777-8888-999999999999', 'macro', [['user', '매크로 고쳐줘'], ['assistant', '고쳤습니다.']], 'cli');
    assert.deepEqual(buildDeckSessions({ boardSnapshot: () => null }).map((r) => r.sessionId), ['55555555-6666-7777-8888-999999999999'], 'the terminal session stays, the scripted call goes');
    await appendFile(file, jsonl([
      { type: 'user', sessionId: SID, entrypoint: 'sdk-ts', timestamp: at(), message: { role: 'user', content: '이어서 해줘' } },
      { type: 'assistant', sessionId: SID, entrypoint: 'sdk-ts', timestamp: at(), message: { role: 'assistant', content: [{ type: 'text', text: '이어서 했습니다.' }] } },
    ]));
    await ingestTranscript(file, SID);
    assert.equal(buildDeckSessions({ boardSnapshot: () => null }).length, 2, 'continued in naru, it comes back');
  });
});

test('rows carry the strip lines and the latest turn; test projects stay out', async () => {
  await withDb(async (dir) => {
    clock = Date.now() - 30 * 60_000;
    await addSession(dir, SID, 'naru', [['user', 'mirabox 연동 오픈소스 찾아봐'], ['assistant', 'N4 Pro를 바로 지원하는 오픈소스는 없습니다. 자세히는…']]);
    await addSession(dir, '44444444-5555-6666-7777-888888888888', 'naru-scratch2', [['user', '시험'], ['assistant', '네.']]);
    const digest = workLogDb.getDigest(SID);
    workLogDb.saveSummary(SID, [], {
      session_id: SID, title: '덱 조사', status_line: '조사 끝', next: '설계 문서', waiting: null, topics: '[]', last_turn_index: 0,
      topic_change_streak: 0, summarized_at: new Date().toISOString(), attempts: 0, last_error: null, last_usage: null,
      deck_head: '덱 오픈소스 14개 조사', deck_line: 'N4 Pro 직접 지원은 없고, DeckBridge 방식이 가장 가깝다.', ...(digest ? {} : {}),
    }, null);
    const rows = buildDeckSessions({ boardSnapshot: () => null });
    assert.equal(rows.length, 1, 'naru-scratch is a test project');
    const [deck] = rows;
    assert.equal(deck.state, 'new');
    assert.equal(deck.projectName, 'naru');
    assert.equal(deck.deckHead, '덱 오픈소스 14개 조사');
    assert.equal(deck.next, '설계 문서');
    assert.equal(deck.latest?.ask, 'mirabox 연동 오픈소스 찾아봐');
    assert.equal(deck.latest?.preview, 'N4 Pro를 바로 지원하는 오픈소스는 없습니다.');
    assert.equal(deck.since, deck.latest?.endedAt);
    assert.equal(buildDeckSessions({ boardSnapshot: () => null, now: Date.now() + 2 * 24 * 60 * 60_000 }).length, 0, 'older than a day is not on the deck');
    assert.equal(buildDeckSessions({ boardSnapshot: () => null, busy: new Set([deck.sessionId]) })[0].state, 'run', 'turn ended, agents still running = still working');
    assert.equal(buildDeckSessions({ boardSnapshot: () => null, busy: new Set(['other']) })[0].state, 'new');
    // A schedule the user or Claude set: 예약, with when and what; naru's own limit resume does not count.
    const userId = Number(userDb.createUser('deck', 'hash').id);
    scheduledMessagesDb.create({ userId, sessionId: deck.sessionId, content: '계속', options: { naruAuto: 'rate-limit-resume' }, scheduledFor: new Date(Date.now() + 600_000) });
    assert.equal(buildDeckSessions({ boardSnapshot: () => null })[0].state, 'new', 'naru\'s own resume is not the user\'s plan');
    scheduledMessagesDb.create({ userId, sessionId: deck.sessionId, content: '리포트 보내기', options: {}, scheduledFor: new Date(Date.now() + 3_600_000) });
    const [planned] = buildDeckSessions({ boardSnapshot: () => null });
    assert.equal(planned.state, 'limit', 'scheduled = 예약, not 끝');
    assert.match(planned.schedule ?? '', /리포트 보내기/);
    assert.equal(buildDeckSessions({ boardSnapshot: () => null, busy: new Set([deck.sessionId]) })[0].state, 'run', 'working comes before 예약');
    sessionsDb.updateSessionIsArchived(deck.sessionId, true);
    assert.equal(buildDeckSessions({ boardSnapshot: () => null }).length, 0, 'an archived session is off the deck');
  });
});

test('settings: unknown values fall back; the route round-trips', async () => {
  assert.deepEqual(normalizeDeckSettings({ style: 'neon', seenHours: 7, keepSeats: 'yes' }), normalizeDeckSettings({}));
  assert.equal(normalizeDeckSettings({}).noteStay, true, 'notes stay until seen by default');
  assert.equal(normalizeDeckSettings({ noteStay: false }).noteStay, false);
  assert.deepEqual(normalizeDeckSettings({ hidden: [{ key: 'c/s1', at: '2026-11-15T12:00:00Z' }, { key: '', at: 'x' }, { key: 'c/s1', at: '2026-11-15T13:00:00Z' }] }).hidden, [{ key: 'c/s1', at: '2026-11-15T13:00:00Z' }]);
  await withDb(async () => {
    const app = express().use('/api/deck', createDeckRouter({ boardSnapshot: () => null }));
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/deck`;
      const saved = await (await fetch(`${base}/settings`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ style: 'plain', seenHours: 24, sideBottom: 'clock' }) })).json() as Record<string, unknown>;
      assert.equal(saved.style, 'plain');
      assert.equal(saved.seenHours, 24);
      assert.deepEqual(await (await fetch(`${base}/settings`)).json(), saved);
      const list = await (await fetch(`${base}/sessions`)).json() as { sessions: unknown[] };
      assert.deepEqual(list.sessions, []);
      // A deck is "connected" once the desktop app's deck link reads the settings (it sends x-naru-deck).
      const before = await (await fetch(`${base}/status`)).json() as { connected: boolean; pluginInstalled: boolean };
      assert.equal(before.connected, false);
      assert.equal(typeof before.pluginInstalled, 'boolean');
      await fetch(`${base}/settings`, { headers: { 'x-naru-deck': '1' } });
      assert.equal(((await (await fetch(`${base}/status`)).json()) as { connected: boolean }).connected, true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
