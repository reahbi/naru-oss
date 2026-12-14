import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  applyTidyOps,
  checkTidyOps,
  createMemoryStore,
  createMemoryTidier,
  type Memory,
  renderTidyMaterial,
  tidyCap,
  type TidyModel,
} from '@/modules/memory/index.js';

const P = { kind: 'project' as const, projectId: 'proj' };
const mem = (name: string, meta: Partial<Memory['meta']> = {}, body = `${name} 규칙\n**Why:** 이유\n2026-11-01 커밋 abc1234 배포 완료`): Memory => ({
  name, description: `${name} 설명`, body, meta: { type: 'project', created: '2026-12-01', updated: '2026-12-01', source: 'claude', by: 'ai', ...meta },
});
const newStore = (now = () => new Date(2026, 11, 9, 4, 30)) => createMemoryStore({ root: fs.mkdtempSync(path.join(os.tmpdir(), 'memtidy-')), git: false, now });
const material = (memories: Memory[]) => ({ memories, userLines: [{ day: '2026-12-08', text: '그 질문은 밤 배포로 하자' }], commits: ['fix: 로그인 고침'], usage: {} });

test('하루 상한: 활성 기억의 25%, 20개까지, 적어도 1', () => {
  assert.equal(tidyCap(2), 1);
  assert.equal(tidyCap(40), 10);
  assert.equal(tidyCap(200), 20);
});

test('재료: 기억에 번호 · 본문 줄 번호, 사용자 말 · 커밋 제목에 번호', () => {
  const text = renderTidyMaterial(material([mem('a', { by: 'user', pinned: true, open: '2026-12-03' })]), '2026-12-09');
  assert.match(text, /M1 a \(project · user · pinned · open since 2026-12-03 · updated 2026-12-01 · never used\) — a 설명/);
  assert.match(text, / {2}1\| a 규칙\n {2}2\| \*\*Why:\*\* 이유/);
  assert.match(text, /U1 \[2026-12-08\] 그 질문은 밤 배포로 하자/);
  assert.match(text, /C1 fix: 로그인 고침/);
});

test('검사: 사용자 기억 · 고정 기억 · 근거 없음 · 모르는 id · 범위 밖 줄 · 두 번 건드림은 그 연산만 버린다', () => {
  const ms = [mem('ai-1'), mem('user-1', { by: 'user' }), mem('pinned-1', { pinned: true }), mem('ai-2'), mem('open-1', { open: '2026-12-03' }), mem('ai-3'), mem('ai-4'), mem('ai-5')];
  const out = checkTidyOps({ ops: [
    { op: 'forget', id: 2, reason: 'stale', why: 'U1' },             // user → 버림
    { op: 'trim', id: 3, keep_lines: [1], why: '진행 기록' },        // pinned → 버림
    { op: 'forget', id: 1, reason: 'done', why: '끝났음' },          // 근거 표시 없음 → 버림
    { op: 'forget', id: 99, reason: 'done', why: 'C1' },            // 모르는 id
    { op: 'forget', id: 1, reason: 'done', why: 'C7' },             // 없는 커밋을 댐
    { op: 'trim', id: 4, keep_lines: [1, 2, 3], why: '다 남김' },     // 전부 남김 → 버림
    { op: 'trim', id: 4, keep_lines: [1, 2], why: '3줄은 진행 기록' }, // 받음
    { op: 'forget', id: 4, reason: 'done', why: 'C1' },             // 두 번 건드림
    { op: 'close', id: 5, why: 'U1' },                              // 받음
    { op: 'merge', ids: [1, 2], keep: 1, why: 'M2와 같은 말' },       // 사용자 기억을 AI 것으로 → 버림
  ] }, material(ms));
  assert.deepEqual(out.accepted.map((o) => o.op), ['trim', 'close']);
  assert.equal(out.rejected.length, 8);
  assert.equal(out.full, true, '8개면 상한 2');
});

test('사용자 기억끼리는 합칠 수 있고 남는 글은 그대로', () => {
  const ms = [mem('u1', { by: 'user' }), mem('u2', { by: 'user' }), mem('a1'), mem('a2'), mem('a3'), mem('a4'), mem('a5'), mem('a6')];
  const out = checkTidyOps({ ops: [{ op: 'merge', ids: [1, 2], keep: 1, why: 'M1과 M2는 같은 말' }] }, material(ms));
  assert.equal(out.accepted.length, 1);
});

test('적용: 합침 · 대체 · 줄임(원본 사본) · 닫음 · 잊음 · 목차에서 뺌, 지운 쪽에 이유', () => {
  const store = newStore();
  const ms = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((n) => mem(n, n === 'e' ? { open: '2026-12-03' } : {}));
  ms.forEach((m) => store.put(P, m));
  const list = store.list(P);
  const done = applyTidyOps(store, P, list, [
    { op: 'merge', ids: [1, 2], keep: 1, why: 'M2' },
    { op: 'replace', old: 3, new: 4, why: 'M4' },
    { op: 'trim', id: 4, keep_lines: [1, 2], why: '진행 기록' },
    { op: 'close', id: 5, why: 'U1' },
    { op: 'forget', id: 6, reason: 'stale', why: 'C1' },
    { op: 'cool', id: 7, why: '오래 안 씀' },
  ], '2026-12-09');
  assert.equal(done.length, 6);
  assert.match(done[0], /^합침: b → a/);
  const gone = Object.fromEntries(store.listForgotten(P).map((m) => [m.name, m.meta]));
  assert.equal(gone.b.replaced_by, 'a');
  assert.equal(gone.b.reason, 'duplicate');
  assert.equal(gone.c.replaced_by, 'd');
  assert.equal(gone.e.reason, 'resolved');
  assert.equal(gone.f.reason, 'stale');
  assert.equal(store.get(P, 'd')!.body, 'd 규칙\n**Why:** 이유');
  assert.ok(fs.existsSync(path.join(store.root, 'projects', 'proj', 'forgotten', 'trimmed', 'd.2026-12-09.md')), '줄이기 전 원본 사본');
  assert.equal(store.get(P, 'g')!.meta.cooled, '2026-12-09');
  assert.doesNotMatch(store.index(P).text, /- g /, '뺀 것은 목차에 없고');
  assert.ok(store.get(P, 'g'), '파일은 남는다');
});

test('적용 중 하나라도 실패하면 그 프로젝트 전부 되돌린다', () => {
  const store = newStore();
  ['a', 'b'].forEach((n) => store.put(P, mem(n)));
  const list = store.list(P);
  store.forget(P, 'b'); // 모델이 본 뒤 사라짐
  assert.throws(() => applyTidyOps(store, P, list, [
    { op: 'forget', id: 1, reason: 'stale', why: 'C1' },
    { op: 'forget', id: 2, reason: 'stale', why: 'C1' },
  ], '2026-12-09'));
  assert.ok(store.get(P, 'a'), 'a가 되돌아왔다');
  assert.deepEqual(store.listForgotten(P).map((m) => m.name), ['b']);
});

function runner(opts: { store: ReturnType<typeof newStore>; ops?: unknown; lines?: { day: string; text: string }[]; now?: () => Date; applyNow?: boolean }) {
  const calls: string[] = [];
  const model: TidyModel = async (prompt) => { calls.push(prompt); return { output: opts.ops ?? { ops: [] } }; };
  const tidier = createMemoryTidier({
    store: opts.store,
    model,
    projects: () => [{ projectId: 'proj', projectPath: '/w/proj' }],
    userLines: async () => opts.lines ?? [],
    commits: async () => ['fix: 로그인 고침'],
    now: opts.now,
    applyNow: opts.applyNow,
    log: () => {},
  });
  return { tidier, calls };
}

test('일 없는 날은 모델을 부르지 않는다', async () => {
  let t = new Date(2026, 11, 9, 4, 30);
  const store = newStore(() => t);
  store.put(P, mem('a'));
  const first = runner({ store, now: () => t, applyNow: true });
  await first.tidier.runOnce();
  assert.equal(first.calls.length, 1, '기억이 바뀐 날은 부른다');
  t = new Date(2026, 11, 10, 4, 30);
  await first.tidier.runOnce();
  assert.equal(first.calls.length, 1, '그 뒤 아무 일 없으면 부르지 않는다');
  const withTalk = runner({ store, now: () => new Date(2026, 11, 11, 4, 30), lines: [{ day: '2026-12-10', text: '이건 이제 필요 없어' }], applyNow: true });
  await withTalk.tidier.runOnce();
  assert.equal(withTalk.calls.length, 1, '대화가 있던 날은 부른다');
});

test('첫 주는 만들기만 하고 일지에만 쓴다, 그 뒤에는 목차에서 내리기만 적용하고 지우기는 제안으로 남긴다', async () => {
  let t = new Date(2026, 11, 9, 4, 30);
  const store = newStore(() => t);
  for (const n of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']) store.put(P, mem(n));
  const ops = { ops: [{ op: 'forget', id: 1, reason: 'stale', why: 'C1' }, { op: 'cool', id: 2, why: 'unused' }] };
  const { tidier } = runner({ store, ops, now: () => t });
  const run = await tidier.runOnce();
  assert.equal(run!.dryRun, true);
  assert.ok(store.get(P, 'a'), '첫날은 지우지 않는다');
  const journal = fs.readFileSync(path.join(store.root, 'journal', '2026-12.md'), 'utf8');
  assert.match(journal, /만들기만\(첫 주\)\n- 잊음: a — stale \(C1\)/);

  assert.equal(store.get(P, 'b')!.meta.cooled, undefined);

  t = new Date(2026, 11, 16, 4, 30);
  store.put(P, mem('i'));
  const later = await tidier.runOnce();
  assert.equal(later!.dryRun, false);
  assert.ok(store.get(P, 'a'), '지우기는 자동으로 하지 않는다(v2)');
  assert.ok(store.get(P, 'b')!.meta.cooled, '목차에서 내리기는 적용');
  const after = fs.readFileSync(path.join(store.root, 'journal', '2026-12.md'), 'utf8');
  assert.match(after, /- 제안\(적용 안 함\) 잊음: a — stale \(C1\)/);
  assert.match(after, /- 목차에서 뺌: b/);
});

test('이틀 연속 하루 상한을 꽉 채우면 그 프로젝트 정돈을 멈춘다', async () => {
  let t = new Date(2026, 11, 9, 4, 30);
  const store = newStore(() => t);
  for (const n of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']) store.put(P, mem(n));
  const ops = () => ({ ops: [1, 2, 3, 4].map((id) => ({ op: 'cool', id, why: 'unused' })) });
  const r1 = runner({ store, ops: ops(), now: () => t, applyNow: true });
  await r1.tidier.runOnce();
  t = new Date(2026, 11, 10, 4, 30);
  store.put(P, mem('i'));
  const second = await r1.tidier.runOnce();
  assert.equal(second!.results[0].paused, true);
  t = new Date(2026, 11, 11, 4, 30);
  store.put(P, mem('j'));
  await r1.tidier.runOnce();
  assert.equal(r1.calls.length, 2, '멈춘 뒤에는 부르지 않는다');
  r1.tidier.resume('proj');
  t = new Date(2026, 11, 12, 4, 30);
  store.put(P, mem('k'));
  await r1.tidier.runOnce();
  assert.equal(r1.calls.length, 3);
});

test('되살린 기억은 고정되어 정돈이 다시 건드리지 못한다', async () => {
  const store = newStore();
  for (const n of ['a', 'b', 'c', 'd']) store.put(P, mem(n));
  store.forget(P, 'a', { reason: 'stale' });
  store.restore(P, 'a');
  const list = store.list(P);
  const out = checkTidyOps({ ops: [{ op: 'forget', id: list.findIndex((m) => m.name === 'a') + 1, reason: 'stale', why: 'C1' }] }, { memories: list, userLines: [], commits: ['x'] });
  assert.equal(out.accepted.length, 0);
  assert.match(out.rejected[0].why, /pinned/);
});

test('Codex용 엄격한 답 꼴: 모든 칸 필수, 빠질 수 있는 칸은 null 허용, null은 걷어 읽는다', async () => {
  const { strictSchema, withoutNulls, TIDY_SCHEMA } = await import('@/modules/memory/index.js');
  const strict = strictSchema(TIDY_SCHEMA) as { additionalProperties: boolean; properties: { ops: { items: { required: string[]; properties: Record<string, { type: unknown; enum?: unknown[] }> } } } };
  assert.equal(strict.additionalProperties, false);
  const item = strict.properties.ops.items;
  assert.deepEqual(item.required.sort(), ['id', 'ids', 'keep', 'keep_lines', 'new', 'old', 'op', 'reason', 'why']);
  assert.deepEqual(item.properties.id.type, ['integer', 'null']);
  assert.deepEqual(item.properties.op.type, 'string', '필수 칸은 그대로');
  assert.ok(item.properties.reason.enum!.includes(null));
  assert.deepEqual(withoutNulls({ ops: [{ op: 'cool', id: 3, ids: null, why: 'x' }] }), { ops: [{ op: 'cool', id: 3, why: 'x' }] });
});

test('주 1회 전역 정돈: 두 프로젝트 이상이 가진 같은 사실을 전역 하나로, 프로젝트 쪽은 전역을 가리킨다', async () => {
  const { checkPromotions, collectGlobalCandidates, tidyGlobal } = await import('@/modules/memory/index.js');
  const store = newStore();
  const A = { kind: 'project' as const, projectId: 'a' };
  const B = { kind: 'project' as const, projectId: 'b' };
  store.put(A, mem('test-phone', { type: 'reference' }));
  store.put(B, mem('note20-phone', { type: 'reference' }));
  store.put(B, mem('user-tone', { type: 'feedback', by: 'user' }));
  store.put(A, mem('project-only', { type: 'project' }));
  const projects = [{ projectId: 'a', projectPath: '/w/a' }, { projectId: 'b', projectPath: '/w/b' }];
  const { refs, prompt } = collectGlobalCandidates(store, projects);
  assert.doesNotMatch(prompt, /project-only/, 'project 종류는 후보가 아니다');
  const tag = (name: string) => refs.find((r) => r.memory.name === name)!.tag;

  const bad = checkPromotions({ ops: [
    { op: 'promote', refs: [tag('note20-phone'), tag('user-tone')], keep: tag('note20-phone'), why: '같은 프로젝트 둘' },
    { op: 'promote', refs: [tag('test-phone'), tag('user-tone')], keep: tag('test-phone'), why: '사용자 것을 AI 것으로' },
  ] }, refs, 0);
  assert.equal(bad.accepted.length, 0);

  const model: TidyModel = async () => ({ output: { ops: [{ op: 'promote', refs: [tag('test-phone'), tag('note20-phone')], keep: tag('note20-phone'), why: '같은 시험 폰' }] } });
  const dry = await tidyGlobal({ store, projects, model, dryRun: true });
  assert.match(dry[0], /전역으로: note20-phone ← test-phone, note20-phone/);
  assert.equal(store.list({ kind: 'global' }).length, 0, '만들기만');
  await tidyGlobal({ store, projects, model, dryRun: false });
  assert.ok(store.get({ kind: 'global' }, 'note20-phone'));
  assert.equal(store.listForgotten(A)[0].meta.replaced_by, 'global:note20-phone');
  assert.equal(store.listForgotten(B)[0].meta.reason, 'promoted');
});
