// naru (artifacts/memory-v2/PLAN-FINAL.md): v2 layers — a thin always-loaded index, the rest searched
// and attached when the user's message matches; the daily tidy only takes notes out of the index.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createMemoryConversations, createMemoryStore, createMemoryTidier, type Memory, type TidyModel } from '@/modules/memory/index.js';
import { isAlwaysLoaded, relevantMemories, searchMemories } from '@/modules/memory/memory.layers.js';
import { createMemoryActions } from '@/modules/memory/memory.tools.js';

const P = { kind: 'project' as const, projectId: 'proj' };
const mem = (name: string, description: string, meta: Partial<Memory['meta']> = {}, body = `${name} 본문`): Memory => ({
  name, description, body, meta: { type: 'project', created: '2026-12-01', updated: '2026-12-01', source: 'claude', by: 'ai', ...meta },
});
const newStore = (now?: () => Date) => createMemoryStore({ root: fs.mkdtempSync(path.join(os.tmpdir(), 'memlayers-')), git: false, ...(now ? { now } : {}) });

/** A project like the real ones: two rules the user set in conversations, imported "user" notes, traps. */
function seed(store: ReturnType<typeof newStore>) {
  store.put(P, mem('no-friday-deploy', '금요일 오후에는 배포하지 않는다', { type: 'feedback', by: 'user', source: 'claude' }));
  store.put(P, mem('reply-korean', '답변은 한국어로', { type: 'feedback', by: 'user', source: 'gemini' }));
  store.put(P, mem('imported-tone', '말투는 짧게 (들여온 기억)', { type: 'feedback', by: 'user', source: 'claude-import' }));
  store.put(P, mem('note20-adb-unlock', 'Note20 시험 폰이 잠기면 adb로 키체인 PIN을 넣어 푼다', { type: 'reference' }));
  store.put(P, mem('windows-ssh-powershell', 'Windows PC에 SSH로 PowerShell을 돌릴 때는 EncodedCommand로 보낸다', { type: 'reference' }));
  store.put(P, mem('hub-update-dirty-folder', '허브 업데이트는 공용 main 폴더를 그대로 빌드한다 — git status부터', { type: 'project' }));
  store.put(P, mem('asked-colour', '버튼 색을 정해 달라고 물어 둠', { open: '2026-12-10' }));
  store.put(P, mem('marked-always', '사용자가 늘 보기로 올린 함정', { always: true }));
}

function conversations(store: ReturnType<typeof newStore>, layers = true) {
  const rows = new Map<string, { project_id: string | null; text: string; seen: Record<string, string> }>();
  const conv = createMemoryConversations({
    store,
    snapshots: {
      get: (id) => rows.get(id) ?? null,
      create: (row) => { if (!rows.has(row.session_id)) rows.set(row.session_id, row); return rows.get(row.session_id)!; },
      setSeen: (id, seen) => { const r = rows.get(id); if (r) r.seen = seen; },
    },
    resolveProject: async () => 'proj',
    enabled: () => true,
    layers: () => layers,
  });
  return { conv, rows };
}

test('늘 싣는 층: 대화에서 사용자가 시킨 것 · 늘 보기 · 답 기다림만, 들여온 "사용자" 기억은 아니다', () => {
  const store = newStore();
  seed(store);
  const always = store.list(P).filter(isAlwaysLoaded).map((m) => m.name).sort();
  assert.deepEqual(always, ['asked-colour', 'marked-always', 'no-friday-deploy', 'reply-korean']);
});

test('층을 켠 목차: 늘 싣는 것은 설명까지, 나머지는 이름만, 끄면 예전 그대로', () => {
  const store = newStore();
  seed(store);
  const layered = store.index(P, { layers: true });
  assert.match(layered.text, /- no-friday-deploy/);
  assert.doesNotMatch(layered.text, /Note20 시험 폰이 잠기면|말투는 짧게/, '검색층은 설명을 싣지 않는다');
  assert.match(layered.text, /그 밖에 4개는 이름만\(내용은 memory_read, 낱말로는 memory_search\): hub-update-dirty-folder, imported-tone, note20-adb-unlock, windows-ssh-powershell$/m);
  assert.equal(layered.total, 8);
  const plain = store.index(P);
  assert.match(plain.text, /note20-adb-unlock/);
  assert.doesNotMatch(plain.text, /memory_search/);
  assert.ok(layered.bytes < plain.bytes);
});

test('검색: 한국어 어미가 붙어도 찾고, 이름에 맞으면 더 위', () => {
  const store = newStore();
  seed(store);
  const hits = searchMemories(store.list(P), 'note20 폰이 잠겼어');
  assert.equal(hits[0].memory.name, 'note20-adb-unlock');
  assert.equal(searchMemories(store.list(P), 'powershell 명령').at(0)?.memory.name, 'windows-ssh-powershell');
  assert.deepEqual(searchMemories(store.list(P), '안녕'), []);
});

test('자동으로 붙는 것은 분명히 맞을 때만: 잡담 · 한 낱말 겹침은 붙지 않는다', () => {
  const store = newStore();
  seed(store);
  const searched = store.list(P).filter((m) => !isAlwaysLoaded(m));
  assert.deepEqual(relevantMemories(searched, '좋아 그렇게 진행해 줘', new Set()), []);
  assert.deepEqual(relevantMemories(searched, '버튼 하나 고쳐 줘', new Set()), []);
  assert.deepEqual(relevantMemories(searched, 'Note20 시험 폰이 잠기면 adb로 푸는 법 알려 줘', new Set()).map((m) => m.name), ['note20-adb-unlock']);
  assert.deepEqual(relevantMemories(searched, 'Note20 시험 폰이 잠기면 adb로 푸는 법 알려 줘', new Set(['note20-adb-unlock'])), []);
});

test('대화: 맞는 기억을 그 차례 앞에 [관련 기억]으로 한 번만 붙이고, 본 적 없는 검색층 기억이 바뀌어도 알리지 않는다', async () => {
  const store = newStore();
  seed(store);
  const { conv } = conversations(store);
  const index = await conv.instructionsFor({ appSessionId: 'A', cwd: '/w' });
  assert.match(index!, /the others only by name/);
  assert.doesNotMatch(index!, /Note20 시험 폰이 잠기면/);

  const first = conv.changesFor('A', 'Note20 시험 폰이 잠기면 adb로 푸는 법 알려 줘')!;
  assert.match(first.text, /^\[관련 기억\][^\n]*\n- note20-adb-unlock: Note20 시험 폰이 잠기면/);
  first.delivered();
  assert.equal(conv.changesFor('A', 'Note20 시험 폰이 또 잠기면 adb로 푸는 거지?'), null, '같은 대화에서는 한 번만');

  // 본 적 없는 검색층 기억이 바뀜 → 알리지 않음. 이미 붙인 기억이 바뀜 → 알림.
  store.put(P, mem('windows-ssh-powershell', 'Windows SSH 바뀐 설명', { type: 'reference' }));
  assert.equal(conv.changesFor('A', '좋아'), null);
  store.put(P, mem('note20-adb-unlock', 'Note20 잠금 푸는 법 바뀜', { type: 'reference' }));
  assert.match(conv.changesFor('A', '좋아')!.text, /고침 1: note20-adb-unlock/);
});

test('층을 끄면 붙이지 않는다(기본값)', async () => {
  const store = newStore();
  seed(store);
  const { conv } = conversations(store, false);
  await conv.instructionsFor({ appSessionId: 'A', cwd: '/w' });
  assert.equal(conv.changesFor('A', 'Note20 시험 폰이 잠기면 adb로 푸는 법 알려 줘'), null);
});

test('"[기억 바뀜]"은 짧다: 열네 개가 바뀌어도 400바이트 안', async () => {
  const store = newStore();
  for (let i = 0; i < 14; i += 1) store.put(P, mem(`memory-number-${i}`, `아주 긴 설명 ${'가나다라마바사 '.repeat(10)}`));
  const { conv } = conversations(store, false);
  await conv.instructionsFor({ appSessionId: 'A', cwd: '/w' });
  for (let i = 0; i < 14; i += 1) store.put(P, mem(`memory-number-${i}`, `바뀐 설명 ${i} ${'아자차카타파하 '.repeat(10)}`));
  const notice = conv.changesFor('A')!.text;
  assert.match(notice, /고침 14: .* 외 9개/);
  assert.ok(Buffer.byteLength(notice, 'utf8') < 400, `${Buffer.byteLength(notice, 'utf8')} bytes`);
});

test('memory_search 도구: 위 다섯 개, 못 찾으면 이름 목록; 읽은 기억은 다시 붙이지 않는다', async () => {
  const store = newStore();
  seed(store);
  const { conv } = conversations(store);
  await conv.instructionsFor({ appSessionId: 'S1', cwd: '/w' });
  const actions = createMemoryActions({ store, conversations: conv, appSessionId: () => 'S1', provider: 'claude', projectId: 'proj', turnPrompt: () => null, outside: () => null });
  const found = actions.search({ query: 'windows powershell ssh' }).content[0].text;
  assert.match(found, /^- windows-ssh-powershell \(reference\): Windows PC에 SSH/);
  assert.match(actions.search({ query: 'zzzz' }).content[0].text, /Nothing matched "zzzz"\. All memories here: .*note20-adb-unlock/);
  actions.read({ name: 'note20-adb-unlock' });
  assert.equal(conv.changesFor('S1', 'Note20 시험 폰이 잠기면 adb로 푸는 법 알려 줘'), null);
});

test('저장 상한은 목차 상한과 따로: 층을 켜도 80개까지 저장된다', () => {
  const store = newStore();
  for (let i = 0; i < 79; i += 1) store.put(P, mem(`filler-${i}`, `채움 ${i} 고유어${i}x 다른말${i}y 셋째${i}z`));
  const { conv } = conversations(store);
  const actions = createMemoryActions({ store, conversations: conv, appSessionId: () => null, provider: 'claude', projectId: 'proj', turnPrompt: () => '이거 기억해', outside: () => null });
  const ok = actions.save({ name: 'last-one', description: '80번째 기억', body: '본문 **Why:** 이유', type: 'project' });
  assert.match(ok.content[0].text, /^Saved/);
  const no = actions.save({ name: 'one-too-many', description: '81번째', body: '본문 **Why:** 이유', type: 'project' });
  assert.match(no.content[0].text, /already has 80 memories/);
});

test('일요 전역 정돈은 적용 모드에서도 제안만 한다', async () => {
  const t = new Date(2026, 11, 20, 4, 30); // 일요일
  const store = newStore(() => t);
  const A = { kind: 'project' as const, projectId: 'a' };
  const B = { kind: 'project' as const, projectId: 'b' };
  store.put(A, mem('test-phone', '시험 폰', { type: 'reference' }));
  store.put(B, mem('note20-phone', '시험 폰', { type: 'reference' }));
  let global = 0;
  const model: TidyModel = async (_prompt, job) => {
    if (/promote/.test(JSON.stringify(job.schema))) {
      global += 1;
      return { output: { ops: [{ op: 'promote', refs: ['P1.M1', 'P2.M1'], keep: 'P2.M1', why: '같은 시험 폰' }] } };
    }
    return { output: { ops: [] } };
  };
  const tidier = createMemoryTidier({
    store, model, now: () => t, applyNow: true, log: () => {},
    projects: () => [{ projectId: 'a', projectPath: '/w/a' }, { projectId: 'b', projectPath: '/w/b' }],
    userLines: async () => [], commits: async () => [],
  });
  const run = await tidier.runOnce();
  assert.equal(global, 1);
  assert.equal(store.list({ kind: 'global' }).length, 0, '전역으로 옮기지 않는다');
  assert.ok(store.get(A, 'test-phone') && store.get(B, 'note20-phone'), '프로젝트 쪽도 그대로');
  assert.ok(run!.global?.length);
});

test('정돈은 지시문 파일을 함께 보고, 지시문을 되풀이할 뿐인 기억은 사용자 것이어도 목차에서 내린다(I 근거만)', async () => {
  const { checkTidyOps, renderTidyMaterial } = await import('@/modules/memory/memory.tidy.js');
  const memories = [
    mem('ui-screenshot', 'every UI change gets before/after screenshots', { by: 'user', source: 'claude-import', type: 'feedback' }),
    mem('own-rule', '사용자가 대화에서 정한 규칙', { by: 'user', type: 'feedback' }),
    mem('pinned-rule', '늘 보기 규칙', { by: 'user', type: 'feedback', always: true }),
    mem('ai-note', 'AI가 저장한 함정'),
  ];
  const material = { memories, userLines: [], commits: [], usage: {}, instructions: [{ name: 'AGENTS.md', text: 'UI를 바꾼 작업은 항상 스크린샷으로 검증한다' }] };
  assert.match(renderTidyMaterial(material, '2026-12-14'), /# Instruction files every conversation already loads\nI1 AGENTS\.md\nUI를 바꾼 작업은/);
  const checked = checkTidyOps({ ops: [
    { op: 'cool', id: 1, why: 'I1 says the same' },
    { op: 'cool', id: 2, why: 'unused for long' },
    { op: 'cool', id: 3, why: 'I1 says the same' },
    { op: 'cool', id: 4, why: 'I2 says the same' },
  ] }, material);
  assert.deepEqual(checked.accepted.map((op) => (op as { id: number }).id), [1]);
  assert.equal(checked.rejected.length, 3);
});

test('목차에서 내린 기억은 이름 목록에서도 빠지고 memory_search로는 찾힌다', () => {
  const store = newStore();
  seed(store);
  const m = store.get(P, 'windows-ssh-powershell')!;
  store.put(P, { ...m, meta: { ...m.meta, cooled: '2026-12-14' } });
  assert.doesNotMatch(store.index(P, { layers: true }).text, /windows-ssh-powershell/);
  assert.equal(searchMemories(store.list(P), 'windows powershell')[0].memory.name, 'windows-ssh-powershell');
});

test('지시문 파일 읽기: 프로젝트 · 전역, 가리키기만 하는 파일과 같은 글은 한 번', async () => {
  const { readInstructionFiles } = await import('@/modules/memory/memory.instructions.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'meminstr-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'meminstr-home-'));
  fs.writeFileSync(path.join(root, 'AGENTS.md'), '# 규칙\n스크린샷으로 검증한다');
  fs.writeFileSync(path.join(root, 'CLAUDE.md'), '@AGENTS.md\n');
  fs.mkdirSync(path.join(home, '.agents'));
  fs.writeFileSync(path.join(home, '.agents', 'AGENTS.md'), '<!-- 기본 동작과 다른 것만 적는다 -->\n답변은 한국어로');
  fs.mkdirSync(path.join(home, '.codex'));
  fs.writeFileSync(path.join(home, '.codex', 'AGENTS.md'), '<!-- 기본 동작과 다른 것만 적는다 -->\n답변은 한국어로');
  const files = readInstructionFiles(root, home);
  assert.deepEqual(files.map((f) => f.name), ['AGENTS.md', '~/.agents/AGENTS.md']);
  assert.doesNotMatch(files[1].text, /기본 동작/, 'HTML 주석은 대화에 실리지 않으므로 빼고 본다');
});
