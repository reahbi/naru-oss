import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';

import { closeConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import { createFlowRouter } from '@/modules/flow/index.js';
import { answerDecision, pendingView, pendingViews } from '@/modules/flow/flow.answer.js';

// naru (2026-11-29): the flow answers what a session waits on in place — a pick question by
// its options, a tool by allow / deny, a plan by "go ahead", a worded question by a reply.

const S = '77777777-8888-9999-aaaa-bbbbbbbbbbbb';
const longRun = { value: false };
const refuse = { value: false };

const pick = {
  requestId: 'r-pick',
  toolName: 'AskUserQuestion',
  input: { questions: [{ question: '담기 단추 색은?', header: '색', multiSelect: false, options: [{ label: '먹색', description: '지금처럼' }, { label: '주홍' }] }] },
};

test('pendingView: a single pick question keeps its options; several questions stay in the chat', () => {
  assert.deepEqual(pendingView(pick), {
    kind: 'pick', requestId: 'r-pick', question: '담기 단추 색은?', header: '색', multi: false,
    options: [{ label: '먹색', description: '지금처럼' }, { label: '주홍', description: null }],
  });
  const two = { requestId: 'r2', toolName: 'AskUserQuestion', input: { questions: [{ question: 'a', options: [{ label: 'x' }] }, { question: 'b', options: [{ label: 'y' }] }] } };
  assert.deepEqual(pendingView(two), { kind: 'chat', requestId: 'r2', toolName: 'AskUserQuestion' });
  assert.deepEqual(pendingView({ requestId: 'r3', toolName: 'Bash', input: { command: 'npm   test\n --run' } }), { kind: 'approval', requestId: 'r3', toolName: 'Bash', summary: 'npm test --run' });
  assert.deepEqual(pendingView({ requestId: 'r4', toolName: 'ExitPlanMode', input: { plan: '\n# 장바구니 붙이기\n1. …' } }), { kind: 'plan', requestId: 'r4', summary: '장바구니 붙이기' });
  assert.equal(pendingView({ toolName: 'Bash' }), null);
  assert.equal(pendingViews([null, pick, 'junk']).length, 1);
});

test('answerDecision: options and own words become the chat panel\'s answers; tools allow or deny', () => {
  const chosen = answerDecision(pick, { choices: ['주홍', '없는 보기'] });
  assert.ok('decision' in chosen);
  assert.deepEqual(chosen.decision.updatedInput?.answers, { '담기 단추 색은?': '주홍' });
  assert.equal(chosen.decision.allow, true);
  // a single-pick question keeps only the first option; own words are added after it
  const own = answerDecision(pick, { choices: ['먹색', '주홍'], text: '조금 더 진하게' });
  assert.ok('decision' in own);
  assert.deepEqual(own.decision.updatedInput?.answers, { '담기 단추 색은?': '먹색, 조금 더 진하게' });
  assert.deepEqual(answerDecision(pick, {}), { error: 'Pick an option or write an answer.' });
  const tool = { requestId: 'r3', toolName: 'Bash', input: { command: 'ls' } };
  assert.deepEqual(answerDecision(tool, { allow: true }), { decision: { allow: true } });
  const denied = answerDecision(tool, { allow: 'yes' });
  assert.ok('decision' in denied && denied.decision.allow === false);
});

async function withServer(run: (base: string, calls: { resolved: unknown[]; replies: unknown[] }, pending: unknown[]) => Promise<void>) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'naru-flow-answer-'));
  const previous = process.env.DATABASE_PATH;
  closeConnection();
  process.env.DATABASE_PATH = path.join(dir, 'auth.db');
  await initializeDatabase();
  const now = new Date().toISOString();
  sessionsDb.createSession(S, 'claude', dir, '가게 홈페이지', now, now, path.join(dir, 'x.jsonl'), 'auto');
  const pending: unknown[] = [pick];
  const calls = { resolved: [] as unknown[], replies: [] as unknown[] };
  const app = express();
  app.use(createFlowRouter({
    boardSnapshot: () => null as never,
    pendingApprovals: (sessionId) => (sessionId === S ? pending : []),
    resolveApproval: (requestId, decision) => { calls.resolved.push({ requestId, decision }); pending.splice(0); },
    sendReply: (input) => {
      if (longRun.value) return new Promise(() => {});
      if (refuse.value) return Promise.resolve({ started: false, error: 'A run was already in progress for this session.' });
      calls.replies.push(input);
      return Promise.resolve({ started: true, error: null });
    },
  }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls, pending);
  } finally {
    server.close();
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = previous;
    await rm(dir, { recursive: true, force: true });
  }
}

const post = (url: string, body: unknown) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('flow routes: read the pending pick, answer it once, send a reply as a new turn', async () => {
  await withServer(async (base, calls) => {
    const listed = (await (await fetch(`${base}/sessions/${S}/pending`)).json()) as { pending: Array<{ kind: string; options: unknown[] }> };
    assert.equal(listed.pending[0].kind, 'pick');
    assert.equal(listed.pending[0].options.length, 2);

    assert.equal((await post(`${base}/sessions/${S}/answer`, { requestId: 'r-pick' })).status, 400);
    assert.equal((await post(`${base}/sessions/${S}/answer`, { requestId: 'r-pick', choices: ['주홍'] })).status, 200);
    assert.deepEqual(calls.resolved, [{ requestId: 'r-pick', decision: { allow: true, updatedInput: { ...pick.input, answers: { '담기 단추 색은?': '주홍' } } } }]);
    // answered once: the request is gone
    assert.equal((await post(`${base}/sessions/${S}/answer`, { requestId: 'r-pick', choices: ['주홍'] })).status, 404);

    assert.equal((await post(`${base}/sessions/${S}/reply`, { content: '  ' })).status, 400);
    assert.equal((await post(`${base}/sessions/${S}/reply`, { content: ' 가 안으로 해 줘 ' })).status, 202);
    assert.deepEqual(calls.replies, [{ sessionId: S, userId: null, content: '가 안으로 해 줘' }]);
    // a turn that never ends (it asks again) still answers: started
    const before = Date.now();
    longRun.value = true;
    assert.equal((await post(`${base}/sessions/${S}/reply`, { content: '이어서' })).status, 202);
    assert.ok(Date.now() - before < 5000);
    // a refusal comes back as it is
    longRun.value = false; refuse.value = true;
    assert.equal((await post(`${base}/sessions/${S}/reply`, { content: '또' })).status, 409);
    assert.equal((await fetch(`${base}/sessions/nope/pending`)).status, 404);
  });
});
