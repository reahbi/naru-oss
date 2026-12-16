import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';

import { closeConnection, initializeDatabase, projectsDb, sessionsDb, workLogDb } from '@/modules/database/index.js';
import { closeDay, createDayDigests, createFlowRouter, createSummarizer, dayRange, ingestTranscript } from '@/modules/flow/index.js';
import type { SummaryModel } from '@/modules/flow/index.js';

// naru (M10, specs/flow.md §7): a day's digest is made from session summaries only, and again only when they change.

const SID = '33333333-4444-5555-6666-777777777777';
const settings = () => ({ enabled: true, quietMinutes: 5, route: 'subscription' as const });

async function withDb(run: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'naru-digest-'));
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

function recordingModel(handler: (prompt: string, system: string) => unknown): SummaryModel & { calls: Array<{ prompt: string; system: string }> } {
  const calls: Array<{ prompt: string; system: string }> = [];
  const model = (async (prompt: string, _route: string, job?: { system: string }) => {
    const system = job?.system ?? 'turns';
    calls.push({ prompt, system });
    return { output: handler(prompt, system), usage: { ms: 1, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, costUsd: 0, route: 'subscription' as const } };
  }) as unknown as SummaryModel & { calls: Array<{ prompt: string; system: string }> };
  model.calls = calls;
  return model;
}

const answer = (prompt: string, system: string) => {
  if (system.startsWith('한 프로젝트')) {
    return { sentence: '로그인을 고치고 배포했다.', waiting: [{ sessionId: SID, text: 'iOS 배포 여부' }, { sessionId: 'unknown', text: 'x' }], sessions: [{ sessionId: SID, lines: ['로그인 수정', '배포'] }], decisions: ['쿠키는 서버에서 확인'], outputs: ['커밋 1'] };
  }
  if (system.startsWith('한 컴퓨터')) {
    const projectPath = /projectPath: ([^)]+)\)/.exec(prompt)?.[1] ?? '';
    return { sentence: '오늘은 repo 로그인 수정.', projects: [{ projectPath, line: '로그인 수정·배포', waiting: ['iOS'] }, { projectPath: '/nope', line: 'x', waiting: [] }] };
  }
  return { turns: [{ index: 0, kind: 'build', head: '로그인 수정', body: '쿠키' }], title: '로그인', topicChanged: false, status: '배포 끝', next: '', waiting: 'iOS 배포 여부' };
};

async function setUp(dir: string, turns: Array<[string, string]>) {
  const project = path.join(dir, 'repo');
  projectsDb.registerProject(project);
  const file = path.join(dir, `${SID}.jsonl`);
  sessionsDb.createSession(SID, 'claude', project, 'x', new Date().toISOString(), new Date().toISOString(), file, 'auto');
  let clock = Date.now() - 2 * 60 * 60 * 1000;
  const at = () => new Date((clock += 60_000)).toISOString();
  const rows = turns.flatMap(([ask, reply]) => [
    { type: 'user', sessionId: SID, timestamp: at(), message: { role: 'user', content: ask } },
    { type: 'assistant', sessionId: SID, timestamp: at(), message: { role: 'assistant', content: [{ type: 'text', text: reply }] } },
  ]);
  await writeFile(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
  await ingestTranscript(file, SID);
  return { project, file, rows };
}

test('a project day is made from summaries, kept while nothing changes, made again after a new summary', async () => {
  await withDb(async (dir) => {
    const { project } = await setUp(dir, [['로그인 고쳐줘', '고쳤습니다.']]);
    const model = recordingModel(answer);
    const summarizer = createSummarizer({ model, settings });
    await summarizer.summarize(SID);
    const today = dayRange(undefined)!;
    const digests = createDayDigests({ language: () => 'ko', model, settings, today: () => today });
    const scope = { kind: 'project' as const, projectPath: project };

    const first = digests.get(scope, today);
    assert.equal(first.digest, null);
    assert.equal(first.building, true, 'the first ask starts a build');
    await digests.rebuild(scope, today);
    const made = digests.get<{ sentence: string; waiting: unknown[]; sessions: unknown[] }>(scope, today);
    assert.equal(made.digest?.sentence, '로그인을 고치고 배포했다.');
    assert.equal(made.digest?.waiting.length, 1, 'waiting items of unknown sessions are dropped');
    assert.equal(made.stale, false);
    assert.equal(made.building, false);
    const projectCalls = () => model.calls.filter((call) => call.system.startsWith('한 프로젝트')).length;
    assert.equal(projectCalls(), 1);
    const promptText = model.calls.find((call) => call.system.startsWith('한 프로젝트'))!.prompt;
    assert.match(promptText, /로그인 수정: 쿠키/, 'the input is the summary lines');
    assert.doesNotMatch(promptText, /고쳤습니다/, 'not the transcript answers when a summary exists');

    digests.get(scope, today);
    assert.equal(projectCalls(), 1, 'nothing new, no call');

    // A newer session summary makes the digest stale.
    workLogDb.saveSummary(SID, [], { ...workLogDb.getDigest(SID)!, summarized_at: new Date(Date.now() + 1000).toISOString() }, null);
    const stale = digests.get(scope, today);
    assert.equal(stale.stale, true);
    assert.equal(stale.building, true);
    await digests.rebuild(scope, today);
    assert.equal(projectCalls(), 2);

    // The computer's day uses the project's day as input.
    await digests.rebuild({ kind: 'computer' }, today);
    const computer = digests.get<{ sentence: string; projects: Array<{ projectPath: string }> }>({ kind: 'computer' }, today);
    assert.equal(computer.digest?.sentence, '오늘은 repo 로그인 수정.');
    assert.deepEqual(computer.digest?.projects.map((item) => item.projectPath), [project], 'unknown projects are dropped');
    assert.match(model.calls.at(-1)!.prompt, /로그인을 고치고 배포했다/);
  });
});

test('a past day is served as stored; the day close runs once', async () => {
  await withDb(async (dir) => {
    const { project } = await setUp(dir, [['하나', '했습니다.']]);
    const model = recordingModel(answer);
    const summarizer = createSummarizer({ model, settings });
    const range = dayRange(undefined)!;
    const tomorrow = dayRange(undefined, Date.parse(range.to) + 6 * 60 * 60 * 1000)!;
    const digests = createDayDigests({ language: () => 'ko', model, settings, today: () => tomorrow });

    const result = await closeDay({ range, digests, summarize: (sessionId) => summarizer.summarize(sessionId) });
    assert.deepEqual(result, { sessions: 1, projects: 1 }, 'summaries first, then the digests');
    const callsAfterClose = model.calls.length;
    assert.equal(callsAfterClose, 3, 'one summary, one project day, one computer day');
    assert.deepEqual(await closeDay({ range, digests, summarize: (sessionId) => summarizer.summarize(sessionId) }), { sessions: 0, projects: 0 }, 'only once');

    workLogDb.saveSummary(SID, [], { ...workLogDb.getDigest(SID)!, summarized_at: new Date(Date.now() + 1000).toISOString() }, null);
    const view = digests.get({ kind: 'project', projectPath: project }, range);
    assert.equal(view.stale, false, 'a past day stays as it was fixed');
    assert.equal(model.calls.length, callsAfterClose);
  });
});

test('API: GET /digest answers at once; POST /digest/rebuild waits for the new one', async () => {
  await withDb(async (dir) => {
    const { project } = await setUp(dir, [['하나', '했습니다.']]);
    const model = recordingModel(answer);
    const summarizer = createSummarizer({ model, settings });
    await summarizer.summarize(SID);
    const today = dayRange(undefined)!;
    const digests = createDayDigests({ language: () => 'ko', model, settings, today: () => today });
    const projectId = projectsDb.getProjectPath(project)!.project_id;
    const app = express().use('/api/flow', createFlowRouter({ boardSnapshot: () => null, summarizer, digests }));
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/flow`;
      assert.equal((await fetch(`${base}/digest?scope=project`)).status, 400, 'a project scope needs its id');
      const rebuilt = await (await fetch(`${base}/digest/rebuild`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scope: 'project', projectId, date: today.date }) })).json() as { digest: { sentence: string } };
      assert.equal(rebuilt.digest.sentence, '로그인을 고치고 배포했다.');
      const got = await (await fetch(`${base}/digest?scope=project&projectId=${projectId}&date=${today.date}`)).json() as { digest: { sentence: string }; stale: boolean };
      assert.equal(got.stale, false);
      const computer = await (await fetch(`${base}/digest?scope=computer`)).json() as { building: boolean };
      assert.equal(computer.building, true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      summarizer.stop();
    }
  });
});

test('an English-speaking owner gets the day digests asked in English, labels included', async () => {
  await withDb(async (dir) => {
    const { project } = await setUp(dir, [['fix the login', 'Fixed.']]);
    const model = recordingModel((prompt, system) => {
      if (system.startsWith('Sum up one day\'s work in one project')) {
        return { sentence: 'Fixed the login and deployed.', waiting: [], sessions: [{ sessionId: SID, lines: ['login fix'] }], decisions: [], outputs: [] };
      }
      if (system.startsWith('Sum up one day\'s work on one computer')) {
        const projectPath = /projectPath: ([^)]+)\)/.exec(prompt)?.[1] ?? '';
        return { sentence: 'Today: the login fix.', projects: [{ projectPath, line: 'login fix', waiting: [] }] };
      }
      return { turns: [{ index: 0, kind: 'build', head: 'Login fix', body: 'cookie' }], title: 'Login', topicChanged: false, status: 'deployed', next: 'ship iOS', waiting: 'whether to ship iOS' };
    });
    await createSummarizer({ model, settings, language: () => 'en' }).summarize(SID);
    const today = dayRange(undefined)!;
    const digests = createDayDigests({ language: () => 'en', model, settings, today: () => today });

    await digests.rebuild({ kind: 'project', projectPath: project }, today);
    await digests.rebuild({ kind: 'computer' }, today);
    const turnCall = model.calls[0];
    assert.match(turnCall.prompt, /^Current title: /, 'the turn summary input is labelled in English');
    const projectCall = model.calls.find((call) => call.system.startsWith('Sum up one day\'s work in one project'))!;
    assert.match(projectCall.prompt, new RegExp(`^## Session ${SID} — Login\\nStatus: deployed\\nNext: ship iOS\\nWaiting for: whether to ship iOS`));
    assert.ok(model.calls.some((call) => call.system.startsWith('Sum up one day\'s work on one computer')));
    for (const call of model.calls.slice(1)) {
      assert.doesNotMatch(call.system, /[가-힣]/, 'no Korean instruction');
      assert.doesNotMatch(call.prompt, /세션|상태:|다음:|기다리는 것/, 'no Korean label');
    }
    assert.equal(digests.get<{ sentence: string }>({ kind: 'computer' }, today).digest?.sentence, 'Today: the login fix.');
  });
});
