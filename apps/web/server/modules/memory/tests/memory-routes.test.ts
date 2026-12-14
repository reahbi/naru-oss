import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';

import { createMemoryRouter, createMemoryStore, estimateTokens, type Memory } from '@/modules/memory/index.js';

const mem = (name: string, meta: Partial<Memory['meta']> = {}): Memory => ({
  name, description: `${name} 설명`, body: `${name} 본문`, meta: { type: 'project', created: '2026-12-01', updated: '2026-12-01', source: 'claude', by: 'ai', ...meta },
});

async function serve() {
  const store = createMemoryStore({ root: fs.mkdtempSync(path.join(os.tmpdir(), 'memroutes-')), git: false });
  const settings = { enabled: true, offProjects: [] as string[] };
  const changes: string[] = [];
  const app = express();
  app.use(express.json());
  app.use('/api/memory', createMemoryRouter({
    store,
    settings: () => ({ ...settings, offProjects: [...settings.offProjects] }),
    setEnabled: (on) => { settings.enabled = on; },
    setProjectOff: (id, off) => { settings.offProjects = off ? [...settings.offProjects, id] : settings.offProjects.filter((x) => x !== id); },
    sessionProject: async (id) => (id === 'S1' ? 'proj' : null),
    lastTidy: () => ({ day: '2026-12-09', dryRun: true, results: [] }),
    emitChange: (c) => changes.push(`${c.kind}:${c.name}`),
  }));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/memory`;
  const call = async (method: string, url: string, body?: unknown) => {
    const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, json: await res.json() as Record<string, any> };
  };
  return { store, call, changes, settings, close: () => server.close() };
}

test('토큰 어림: 영어는 4글자, 한글은 1.5글자에 하나', () => {
  assert.equal(estimateTokens('abcd'.repeat(10)), 10);
  assert.equal(estimateTokens('가나다'), 2);
});

test('기억 n 창: 목록 · 지운 기억 · 전역 · 대화마다 토큰 · 스위치', async () => {
  const s = await serve();
  try {
    s.store.put({ kind: 'project', projectId: 'proj' }, mem('a', { by: 'user' }));
    s.store.put({ kind: 'project', projectId: 'proj' }, mem('b'));
    s.store.forget({ kind: 'project', projectId: 'proj' }, 'b');
    const r = await s.call('GET', '/projects/proj');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.memories.map((m: { name: string }) => m.name), ['a']);
    assert.equal(r.json.memories[0].by, 'user');
    assert.deepEqual(r.json.forgotten.map((m: { name: string }) => m.name), ['b']);
    assert.ok(r.json.tokens > 0);
    assert.equal(r.json.enabled, true);
    const session = await s.call('GET', '/sessions/S1');
    assert.deepEqual(session.json, { projectId: 'proj', count: 1, enabled: true });
    assert.equal((await s.call('GET', '/sessions/none')).json.projectId, null);
  } finally {
    s.close();
  }
});

test('잊기 · 되살리기 · 한 줄 고치기(사용자 것이 됨) · [저장]', async () => {
  const s = await serve();
  try {
    s.store.put({ kind: 'project', projectId: 'proj' }, mem('a'));
    assert.equal((await s.call('POST', '/projects/proj/forget', { name: 'a' })).status, 200);
    assert.equal(s.store.get({ kind: 'project', projectId: 'proj' }, 'a'), null);
    const back = await s.call('POST', '/projects/proj/restore', { name: 'a' });
    assert.equal(back.json.memory.pinned, true);
    const fixed = await s.call('PATCH', '/projects/proj/memories/a', { description: '고친 한 줄' });
    assert.equal(fixed.json.memory.description, '고친 한 줄');
    assert.equal(fixed.json.memory.by, 'user');
    assert.equal((await s.call('PATCH', '/projects/proj/memories/a', { description: 'token ghp_' + 'x'.repeat(36) })).status, 400);
    const saved = await s.call('POST', '/projects/proj/memories', { description: '배포는 밤에', body: '배포는 밤 10시 뒤에 한다.', sessionId: 'S1' });
    assert.equal(saved.json.memory.by, 'user');
    assert.equal(saved.json.memory.type, 'feedback');
    assert.equal(saved.json.memory.name, 'memory', '한글뿐인 설명은 기본 이름');
    const again = await s.call('POST', '/projects/proj/memories', { description: '배포는 밤에', body: '두 번째' });
    assert.equal(again.json.memory.name, 'memory-2', '이름이 겹치면 번호');
    assert.deepEqual(s.changes, ['forgotten:a', 'restored:a', 'saved:a', 'saved:memory', 'saved:memory-2']);
  } finally {
    s.close();
  }
});

test('끄기: 전체 스위치와 프로젝트별', async () => {
  const s = await serve();
  try {
    await s.call('PUT', '/projects/proj/enabled', { enabled: false });
    assert.equal((await s.call('GET', '/sessions/S1')).json.enabled, false);
    await s.call('PUT', '/projects/proj/enabled', { enabled: true });
    await s.call('PUT', '/settings', { enabled: false });
    assert.equal((await s.call('GET', '/sessions/S1')).json.enabled, false);
    assert.equal((await s.call('PUT', '/settings', { enabled: 'no' })).status, 400);
    assert.equal((await s.call('GET', '/tidy/last')).json.lastRun.dryRun, true);
  } finally {
    s.close();
  }
});
