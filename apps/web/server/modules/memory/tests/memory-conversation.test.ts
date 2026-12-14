import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createMemoryConversations, createMemoryStore, type Memory, matchProject, renderMemoryIndex } from '@/modules/memory/index.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'memconv-'));
const P = { kind: 'project' as const, projectId: 'proj' };
const mem = (name: string, description = `${name} 설명`, body = `${name} 본문`): Memory => ({
  name, description, body, meta: { type: 'project', created: '2026-12-01', updated: '2026-12-01', source: 'claude', by: 'ai' },
});

function setup(opts: { enabled?: (id: string | null) => boolean } = {}) {
  const store = createMemoryStore({ root: tmp(), git: false });
  const rows = new Map<string, { project_id: string | null; text: string; seen: Record<string, string> }>();
  const snapshots = {
    get: (id: string) => rows.get(id) ?? null,
    create(row: { session_id: string; project_id: string | null; text: string; seen: Record<string, string> }) {
      if (!rows.has(row.session_id)) rows.set(row.session_id, { project_id: row.project_id, text: row.text, seen: row.seen });
      return rows.get(row.session_id)!;
    },
    setSeen: (id: string, seen: Record<string, string>) => {
      const row = rows.get(id);
      if (row) row.seen = seen;
    },
  };
  const conv = createMemoryConversations({
    store,
    snapshots,
    resolveProject: async (cwd) => (cwd === '/w/proj' ? 'proj' : null),
    enabled: opts.enabled ?? (() => true),
  });
  return { store, conv, rows };
}

test('대화가 시작될 때 목차를 찍고, 기억이 바뀌어도 그 대화의 지시문은 그대로다(캐시 유지)', async () => {
  const { store, conv } = setup();
  store.put(P, mem('trap', '워크트리 node_modules 링크를 커밋하지 말 것'));
  const first = await conv.instructionsFor({ appSessionId: 'A', cwd: '/w/proj' });
  assert.match(first!, /# Project memory \(naru\)/);
  assert.match(first!, /- trap \(project\): 워크트리 node_modules/);
  store.put(P, mem('later'));
  assert.equal(await conv.instructionsFor({ appSessionId: 'A', cwd: '/w/proj' }), first);
  // 새 대화는 새 목차
  assert.match((await conv.instructionsFor({ appSessionId: 'B', cwd: '/w/proj' }))!, /- later/);
});

test('다른 대화가 저장 · 고침 · 잊기를 하면 다음 차례에 한 번만 "[기억 바뀜]"이 실린다', async () => {
  const { store, conv } = setup();
  store.put(P, mem('keep'));
  store.put(P, mem('edit'));
  store.put(P, mem('drop'));
  await conv.instructionsFor({ appSessionId: 'B', cwd: '/w/proj' });
  assert.equal(conv.changesFor('B'), null, '바뀐 게 없으면 없음');

  store.put(P, mem('fresh', '새로 배운 함정'));
  store.put(P, mem('edit', 'edit 설명', '고친 본문'));
  store.forget(P, 'drop');
  store.put({ kind: 'global' }, mem('tone', '말투는 짧게'));
  const notice = conv.changesFor('B');
  assert.ok(notice);
  assert.match(notice.text, /^\[기억 바뀜\]/);
  assert.match(notice.text, /새로 2: fresh, tone\(전역\)/);
  assert.match(notice.text, /고침 1: edit/);
  assert.doesNotMatch(notice.text, /새로 배운 함정/, '설명은 싣지 않는다(v2)');
  assert.match(notice.text, /지움\(쓰지 말 것\): drop/);
  assert.doesNotMatch(notice.text, /keep/);

  // 전해지기 전에는 다시 나온다(차례가 실패해도 잃지 않음), 전해진 뒤에는 없다.
  assert.equal(conv.changesFor('B')?.text, notice.text);
  notice.delivered();
  assert.equal(conv.changesFor('B'), null);
});

test('나루 프로젝트 밖 폴더 · 끈 프로젝트 · 아이디 없는 첫 차례', async () => {
  const off = setup({ enabled: (id) => id !== 'proj' });
  off.store.put(P, mem('x'));
  assert.equal(await off.conv.instructionsFor({ appSessionId: 'A', cwd: '/w/proj' }), null, '끈 프로젝트는 싣지 않는다');
  assert.equal(off.rows.size, 0);

  const { store, conv, rows } = setup();
  assert.equal(await conv.instructionsFor({ appSessionId: 'A', cwd: '/elsewhere' }), null, '프로젝트 밖은 싣지도 찍지도 않는다');
  assert.equal(rows.size, 0);
  store.put(P, mem('x'));
  const firstTurn = await conv.instructionsFor({ appSessionId: null, cwd: '/w/proj' });
  assert.match(firstTurn!, /- x /);
  assert.equal(rows.size, 0, '아이디가 생기기 전에는 찍어 두지 않는다');
  assert.equal(conv.changesFor(null), null);
});

test('기억이 없으면 "아직 없음"으로 자리만 알린다', () => {
  const store = createMemoryStore({ root: tmp(), git: false });
  const text = renderMemoryIndex(store, 'proj');
  assert.match(text, /## This project\n\(아직 없음\)/);
  assert.match(text, /every project\)\n\(아직 없음\)/);
});

test('폴더 → 프로젝트: 같은 폴더가 먼저, 아니면 가장 깊은 상위 프로젝트', () => {
  const projects = [
    { projectId: 'root', projectPath: '/w' },
    { projectId: 'app', projectPath: '/w/app' },
    { projectId: 'appx', projectPath: '/w/appx' },
  ];
  assert.equal(matchProject('/w/app', projects), 'app');
  assert.equal(matchProject('/w/app/src/deep', projects), 'app');
  assert.equal(matchProject('/w/appx', projects), 'appx', '/w/app 이 /w/appx 를 품지 않는다');
  assert.equal(matchProject('/w/other', projects), 'root');
  assert.equal(matchProject('/elsewhere', projects), null);
});
