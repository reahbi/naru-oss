import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';

import { closeConnection, initializeDatabase, scheduledMessagesDb, sessionsDb, userDb } from '@/modules/database/index.js';
import { createLimitResumeFeature } from '@/modules/naru-turn/features/limit-resume.feature.js';
import { createNaruTurnRunner } from '@/modules/naru-turn/naru-turn.service.js';
import { matchModel, namedModel } from '@/modules/providers/services/model-names.js';
import { readRunModelOnly } from '@/modules/providers/services/provider-runtime.service.js';
import { FALLBACK_MARKER, runScheduleFallback } from '@/modules/scheduled-messages/schedule-fallback.js';
import {
  modelLabel,
  placeSchedule,
  readScheduleModels,
  resolveNamedModel,
  writeScheduleModels,
  type Catalog,
  type ModelDependencies,
} from '@/modules/scheduled-messages/schedule-models.js';
import scheduledMessagesRoutes from '@/modules/scheduled-messages/scheduled-messages.routes.js';
import { cancelFromTool, listFromTool, scheduleFromTool } from '@/modules/scheduled-messages/scheduled-messages.tool.js';
import {
  dispatchDueScheduledMessages,
  setScheduleProviderReadyForTest,
} from '@/modules/scheduled-messages/services/scheduled-message-dispatcher.service.js';
import { scheduledMessagesService } from '@/modules/scheduled-messages/services/scheduled-messages.service.js';
import { chatRunRegistry } from '@/modules/websocket/index.js';
import type { LLMProvider, ProviderRuntimeContext } from '@/shared/types.js';

// naru (2026-12-10, specs/everyday-flow.md §5.4.1): a schedule runs on the model the user named, else
// Settings › Schedules › 1st model, else the conversation's; the 2nd model takes over at the limit.

const SESSION_ID = 'model-schedule-session';
const GEMINI_SESSION = 'model-schedule-gemini';

const CATALOGS: Partial<Record<LLMProvider, Catalog>> = {
  claude: {
    DEFAULT: 'opus[1m]',
    OPTIONS: [
      { value: 'default', label: 'Default (recommended)' },
      { value: 'sonnet', label: 'Sonnet' },
      { value: 'opus', label: 'Opus' },
      { value: 'opus[1m]', label: 'Opus (1M context)' },
      { value: 'haiku', label: 'Haiku' },
      { value: 'opusplan', label: 'Opus Plan' },
    ],
  },
  gemini: {
    DEFAULT: 'gemini-4-neon',
    OPTIONS: [
      { value: 'auto', label: 'Auto' },
      { value: 'gemini-4-neon', label: 'Gemini 4 Neon' },
      { value: 'gemini-4-carbon', label: 'Gemini 4 Carbon' },
      { value: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)' },
      { value: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
    ],
  },
  codex: { DEFAULT: 'gpt-5.6-sol', OPTIONS: [{ value: 'gpt-5.6-sol', label: 'GPT-5.6 Sol' }, { value: 'gpt-5.6-luna', label: 'GPT-5.6 Luna' }] },
};

function fakeDeps(ready: Partial<Record<LLMProvider, boolean>> = { claude: true, gemini: true, codex: true }) {
  const created: Array<{ provider: LLMProvider; projectPath: string; firstMessage: string; sessionId: string }> = [];
  let next = 0;
  const deps: ModelDependencies = {
    catalog: async (provider) => CATALOGS[provider] ?? null,
    ready: async (provider) => Boolean(ready[provider]),
    createSession: async (provider, projectPath, firstMessage) => {
      next += 1;
      const sessionId = `new-${provider}-${next}`;
      sessionsDb.createAppSession(sessionId, provider, projectPath, firstMessage.slice(0, 40));
      created.push({ provider, projectPath, firstMessage, sessionId });
      return sessionId;
    },
  };
  return { deps, created };
}

let projectDir = '';
async function withDb(run: (userId: number) => void | Promise<void>): Promise<void> {
  const previous = process.env.DATABASE_PATH;
  const dir = await mkdtemp(path.join(tmpdir(), 'schedule-models-'));
  projectDir = dir;
  closeConnection();
  process.env.DATABASE_PATH = path.join(dir, 'auth.db');
  await initializeDatabase();
  try {
    const user = userDb.createUser('scheduler', 'hash');
    sessionsDb.createAppSession(SESSION_ID, 'claude', dir, 'Claude conversation');
    sessionsDb.createAppSession(GEMINI_SESSION, 'gemini', dir, 'Gemini conversation');
    await run(Number(user.id));
  } finally {
    setScheduleProviderReadyForTest(null);
    chatRunRegistry.clearAll();
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = previous;
    await rm(dir, { recursive: true, force: true });
  }
}

type RunCall = { provider: string; command: string; options: Record<string, unknown> };
function createRuntime(runs: RunCall[]) {
  return {
    hasRuntime: () => true,
    hasBackgroundWork: () => false,
    run: async (provider: string, command: string, options: Record<string, unknown>) => {
      runs.push({ provider, command, options });
    },
    abort: async () => true,
  } as never;
}

// --- names --------------------------------------------------------------------

test('a model is named the way people write it, with or without the AI', () => {
  assert.deepEqual(namedModel('소넷'), { provider: 'claude', token: 'sonnet', say: 'Claude Sonnet' });
  assert.deepEqual(namedModel('Claude Sonnet'), { provider: 'claude', token: 'sonnet', say: 'Claude Sonnet' });
  assert.deepEqual(namedModel('제미나이 네온'), { provider: 'gemini', token: 'neon', say: 'Gemini Neon' });
  assert.deepEqual(namedModel('안티그레이비티 네온으로'), { provider: 'gemini', token: 'neon', say: 'Gemini Neon' });
  assert.deepEqual(namedModel('codex'), { provider: 'codex', token: null, say: 'Codex' });
  assert.deepEqual(namedModel('제미나이 오퍼스'), { provider: 'gemini', token: 'opus', say: 'Gemini Opus' }, 'an AI named first wins over the model word\'s own AI');
  assert.equal(namedModel('내일 아침'), null);
  assert.equal(namedModel(''), null);
});

test('the user\'s default model wins among the models a word fits', () => {
  const options = CATALOGS.claude!.OPTIONS;
  assert.equal(matchModel(options, 'opus'), 'opus');
  assert.equal(matchModel(options, 'opus', 'opus[1m]'), 'opus[1m]');
  assert.equal(matchModel(options, 'opus', 'sonnet'), 'opus', 'a default the word does not fit is ignored');
  assert.equal(matchModel(CATALOGS.gemini!.OPTIONS, 'neon'), 'gemini-4-neon', 'orchestrator bundles come last');
});

test('named models resolve against this computer\'s lists', async () => {
  const { deps } = fakeDeps();
  assert.deepEqual(await resolveNamedModel('소넷', 'claude', deps), { provider: 'claude', model: 'sonnet', label: 'Claude Sonnet' });
  assert.deepEqual(await resolveNamedModel('오퍼스로', 'claude', deps), { provider: 'claude', model: 'opus[1m]', label: 'Claude Opus (1M context)' });
  assert.deepEqual(await resolveNamedModel('제미나이 네온', 'claude', deps), { provider: 'gemini', model: 'gemini-4-neon', label: 'Gemini 4 Neon' });
  assert.deepEqual(await resolveNamedModel('gemini-4-carbon', 'claude', deps), { provider: 'gemini', model: 'gemini-4-carbon', label: 'Gemini 4 Carbon' });
  assert.deepEqual(await resolveNamedModel('코덱스', 'claude', deps), { provider: 'codex', model: 'gpt-5.6-sol', label: 'Codex GPT-5.6 Sol' });
  assert.deepEqual(await resolveNamedModel('Claude Opus 5.5', 'gemini', deps), { provider: 'gemini', model: 'claude-opus-5-5', label: 'Gemini Claude Opus 5.5' }, 'an exact name in the conversation\'s own list first');
  assert.equal(await resolveNamedModel('없는 모델', 'claude', deps), null);
  assert.equal(modelLabel('gemini', 'gemini-4-neon', CATALOGS.gemini), 'Gemini 4 Neon');
  assert.equal(modelLabel('claude', 'mystery'), 'Claude mystery');
});

// --- settings -----------------------------------------------------------------

test('the 1st and 2nd model are stored as one setting, checked, and cleared together', async () => {
  await withDb(() => {
    assert.deepEqual(readScheduleModels(), { primary: null, fallback: null });
    const saved = writeScheduleModels({ primary: { provider: 'gemini', model: 'gemini-4-neon' }, fallback: { provider: 'claude', model: 'sonnet' } });
    assert.deepEqual(readScheduleModels(), saved);
    assert.deepEqual(writeScheduleModels({ primary: null, fallback: { provider: 'claude', model: 'sonnet' } }).primary, null);
    assert.throws(() => writeScheduleModels({ primary: { provider: 'gpt', model: 'x' } }), /primary must be/);
    assert.throws(() => writeScheduleModels({ fallback: { provider: 'claude', model: '' } }), /fallback must be/);
    writeScheduleModels({ primary: null, fallback: null });
    assert.deepEqual(readScheduleModels(), { primary: null, fallback: null });
  });
});

// --- where a schedule goes ----------------------------------------------------

test('nothing named and no 1st model: the conversation\'s model at the time, nothing stored', async () => {
  await withDb(async () => {
    const { deps } = fakeDeps();
    const placed = await placeSchedule({ sessionId: SESSION_ID, firstMessage: 'x' }, deps);
    assert.deepEqual(placed, { sessionId: SESSION_ID, provider: 'claude', options: {}, conversation: 'this', source: 'conversation', runsOn: null });
  });
});

test('a model of the conversation\'s AI runs there for that run only; another AI gets a new conversation of the project', async () => {
  await withDb(async () => {
    const { deps, created } = fakeDeps();
    const same = await placeSchedule({ sessionId: SESSION_ID, named: { provider: 'claude', model: 'sonnet' }, firstMessage: 'x' }, deps);
    assert.deepEqual(same.options, { model: 'sonnet', naruRunModelOnly: true });
    assert.equal(same.sessionId, SESSION_ID);
    assert.equal(same.runsOn, 'Claude Sonnet');

    const other = await placeSchedule({ sessionId: SESSION_ID, named: { provider: 'gemini', model: 'gemini-4-neon' }, firstMessage: '뉴스 정리' }, deps);
    assert.equal(other.conversation, 'new');
    assert.equal(other.provider, 'gemini');
    assert.deepEqual(other.options, { model: 'gemini-4-neon' }, 'its own model from the first turn');
    assert.deepEqual(created.map((entry) => [entry.provider, entry.projectPath, entry.firstMessage]), [['gemini', sessionsDb.getSessionById(SESSION_ID)!.project_path, '뉴스 정리']]);
  });
});

test('a named AI that is not ready is refused; a 1st model that is not ready is skipped', async () => {
  await withDb(async () => {
    const { deps, created } = fakeDeps({ claude: true, gemini: false });
    await assert.rejects(placeSchedule({ sessionId: SESSION_ID, named: { provider: 'gemini', model: 'gemini-4-neon' }, firstMessage: 'x' }, deps), /Gemini is not ready/);

    writeScheduleModels({ primary: { provider: 'gemini', model: 'gemini-4-neon' }, fallback: null });
    const skipped = await placeSchedule({ sessionId: SESSION_ID, firstMessage: 'x' }, deps);
    assert.equal(skipped.conversation, 'this');
    assert.equal(skipped.primarySkipped, 'Gemini 4 Neon');
    assert.deepEqual(skipped.options, {});
    assert.equal(created.length, 0);

    writeScheduleModels({ primary: { provider: 'claude', model: 'haiku' }, fallback: null });
    const primary = await placeSchedule({ sessionId: SESSION_ID, firstMessage: 'x' }, deps);
    assert.equal(primary.source, 'primary');
    assert.deepEqual(primary.options, { model: 'haiku', naruRunModelOnly: true });
  });
});

// --- the tool -----------------------------------------------------------------

test('schedule_message takes the model the user named and tells where it runs', async () => {
  await withDb(async (userId) => {
    const { deps } = fakeDeps();
    const context = { sessionId: SESSION_ID, userId, runOptions: { permissionMode: 'acceptEdits', model: 'opus', effort: 'xhigh' } };

    const sonnet = await scheduleFromTool({ content: '리포트 정리', in_minutes: 30, model: '소넷' }, context, new Date(), deps);
    assert.equal(sonnet.runsOn, 'Claude Sonnet');
    assert.equal(sonnet.conversation, 'this conversation');
    assert.deepEqual(JSON.parse(scheduledMessagesDb.getById(sonnet.id)!.options), { permissionMode: 'acceptEdits', model: 'sonnet', naruRunModelOnly: true });

    const neon = await scheduleFromTool({ content: '뉴스 정리', title: '아침 뉴스', at: '08:00', repeat: 'daily', model: '제미나이 네온' }, context, new Date(), deps);
    assert.match(neon.conversation, /new conversation/);
    const row = scheduledMessagesDb.getById(neon.id)!;
    assert.notEqual(row.session_id, SESSION_ID);
    assert.equal(sessionsDb.getSessionById(row.session_id)!.provider, 'gemini');
    assert.deepEqual(JSON.parse(row.options), { permissionMode: 'acceptEdits', model: 'gemini-4-neon', naruScheduledFrom: SESSION_ID, naruTitle: '아침 뉴스' });

    // The conversation that asked still lists and cancels it.
    assert.deepEqual(listFromTool(context).scheduled.map((entry) => entry.id).sort(), [sonnet.id, neon.id].sort());
    assert.deepEqual(cancelFromTool(neon.id, context), { cancelled: true, id: neon.id });

    await assert.rejects(scheduleFromTool({ content: 'x', in_minutes: 5, model: '없는 모델' }, context, new Date(), deps), /No model "없는 모델"/);
    await assert.rejects(scheduleFromTool({ content: 'x', in_minutes: 0, model: '제미나이' }, context, new Date(), deps), /at least 1/);
    assert.equal(sessionsDb.getSessionById('new-gemini-2'), null, 'a bad time opens no conversation');
  });
});

// --- sending ------------------------------------------------------------------

test('a due schedule carries its mark, its run-only model, or the conversation\'s depth', async () => {
  await withDb(async (userId) => {
    sessionsDb.setSessionEffort(SESSION_ID, 'high');
    const due = new Date(Date.now() - 60_000).toISOString();
    const plain = scheduledMessagesService.schedule({ userId, sessionId: SESSION_ID, content: 'plain', scheduledFor: due });
    const named = scheduledMessagesService.schedule({ userId, sessionId: GEMINI_SESSION, content: 'named', scheduledFor: due, options: { model: 'gemini-4-carbon', naruRunModelOnly: true } });
    const resume = scheduledMessagesService.schedule({ userId, sessionId: GEMINI_SESSION, content: 'resume', scheduledFor: due, options: { naruAuto: 'rate_limit_resume', naruAutoAttempt: 1 } });

    const runs: RunCall[] = [];
    await dispatchDueScheduledMessages(createRuntime(runs), new Date());
    const byCommand = Object.fromEntries(runs.map((run) => [run.command, run.options]));
    assert.deepEqual(byCommand.plain.naruSchedule, { id: plain.id });
    assert.equal(byCommand.plain.effort, 'high', 'the conversation\'s depth');
    assert.equal(byCommand.plain.model, undefined);
    assert.deepEqual(byCommand.named.naruSchedule, { id: named.id });
    assert.equal(byCommand.named.model, 'gemini-4-carbon');
    assert.equal(byCommand.named.naruRunModelOnly, true);
    assert.equal(byCommand.resume.naruSchedule, undefined, 'naru\'s own resume is not a schedule of the user');
    assert.equal(readRunModelOnly(byCommand.named), 'gemini-4-carbon');
    assert.equal(readRunModelOnly(byCommand.plain), null);
  });
});

test('a schedule whose AI is not ready goes to a 2nd model of another AI instead of running', async () => {
  await withDb(async (userId) => {
    writeScheduleModels({ primary: null, fallback: { provider: 'gemini', model: 'gemini-4-neon' } });
    setScheduleProviderReadyForTest(async (provider) => provider !== 'claude');
    const row = scheduledMessagesService.schedule({ userId, sessionId: SESSION_ID, content: '빌드 확인', scheduledFor: new Date(Date.now() - 60_000).toISOString() });

    const runs: RunCall[] = [];
    await dispatchDueScheduledMessages(createRuntime(runs), new Date());
    assert.equal(runs.length, 0, 'not started on the AI that is not ready');
    const handed = scheduledMessagesDb.listPendingForUser(userId).find((candidate) => candidate.id !== row.id)!;
    assert.ok(handed, 'a hand-over row');
    assert.equal(sessionsDb.getSessionById(handed.session_id)!.provider, 'gemini');
    assert.equal(handed.content, '빌드 확인', 'the request itself: nothing was started');
    const options = JSON.parse(handed.options);
    assert.equal(options.naruAuto, FALLBACK_MARKER);
    assert.deepEqual(options.naruSchedule, { id: row.id, fallback: true });
    assert.equal(options.model, 'gemini-4-neon');
  });
});

// --- the 2nd model at the limit -----------------------------------------------

test('at the limit the 2nd model continues in the conversation (same AI) or takes the request to a new one', async () => {
  await withDb(async (userId) => {
    const original = scheduledMessagesService.schedule({ userId, sessionId: SESSION_ID, content: '로그 정리해 줘', options: { naruTitle: '로그' }, scheduledFor: new Date(Date.now() + 60_000).toISOString() });
    const runOptions = { permissionMode: 'bypassPermissions', model: 'opus', naruSchedule: { id: original.id } };
    const { deps, created } = fakeDeps();
    const woken: number[] = [];
    const common = { ready: deps.ready, createSession: deps.createSession, language: () => 'ko', now: () => Date.parse('2026-12-10T00:00:00Z'), wake: (ms: number) => { woken.push(ms); } };

    assert.deepEqual(await runScheduleFallback({ provider: 'claude', sessionId: SESSION_ID, userId, runOptions, reason: 'limit' }, { ...common, models: () => ({ fallback: null }) }), { handled: false, reason: 'no 2nd model set' });
    assert.equal((await runScheduleFallback({ provider: 'claude', sessionId: SESSION_ID, userId, runOptions, reason: 'limit' }, { ...common, models: () => ({ fallback: { provider: 'claude', model: 'opus' } }) })).handled, false, 'the 2nd model is the one that stopped');
    assert.equal((await runScheduleFallback({ provider: 'claude', sessionId: SESSION_ID, userId, runOptions: { ...runOptions, naruSchedule: { id: original.id, fallback: true } }, reason: 'limit' }, { ...common, models: () => ({ fallback: { provider: 'claude', model: 'sonnet' } }) })).handled, false, 'once per run');

    const same = await runScheduleFallback({ provider: 'claude', sessionId: SESSION_ID, userId, runOptions, reason: 'limit' }, { ...common, models: () => ({ fallback: { provider: 'claude', model: 'sonnet' } }) });
    assert.equal(same.handled, true);
    const sameRow = scheduledMessagesDb.getById((same as { scheduleId: string }).scheduleId)!;
    assert.equal(sameRow.session_id, SESSION_ID);
    assert.equal(sameRow.content, '이어서');
    assert.deepEqual(JSON.parse(sameRow.options), { permissionMode: 'bypassPermissions', model: 'sonnet', naruRunModelOnly: true, naruAuto: FALLBACK_MARKER, naruSchedule: { id: original.id, fallback: true } });
    assert.equal(sameRow.scheduled_for, '2026-12-10T00:00:02.000Z');
    assert.deepEqual(woken, [2200], 'the dispatcher looks again when it is due, not at its next poll');

    const other = await runScheduleFallback({ provider: 'claude', sessionId: SESSION_ID, userId, runOptions, reason: 'limit' }, { ...common, models: () => ({ fallback: { provider: 'gemini', model: 'gemini-4-neon' } }) });
    assert.equal(other.handled, true);
    const otherRow = scheduledMessagesDb.getById((other as { scheduleId: string }).scheduleId)!;
    assert.equal(created.at(-1)?.provider, 'gemini');
    assert.equal(created.at(-1)?.firstMessage, '로그', 'named after the schedule');
    assert.match(otherRow.content, /^이 일은 예약 작업이에요\. .*\n\n로그 정리해 줘$/s);
    assert.equal(JSON.parse(otherRow.options).naruTitle, '로그');
    // Handed over again (a daily job): the same conversation on the 2nd model, not a new one.
    const again = await runScheduleFallback({ provider: 'claude', sessionId: SESSION_ID, userId, runOptions, reason: 'limit' }, { ...common, models: () => ({ fallback: { provider: 'gemini', model: 'gemini-4-neon' } }) });
    assert.equal((again as { sessionId: string }).sessionId, (other as { sessionId: string }).sessionId);
    assert.equal(created.filter((entry) => entry.provider === 'gemini').length, 1);
    assert.equal(JSON.parse(scheduledMessagesDb.getById(original.id)!.options).naruFallbackSessionId, (other as { sessionId: string }).sessionId);

    assert.equal((await runScheduleFallback({ provider: 'claude', sessionId: SESSION_ID, userId, runOptions, reason: 'limit' }, { ...common, ready: async () => false, models: () => ({ fallback: { provider: 'gemini', model: 'gemini-4-neon' } }) })).handled, false, 'the 2nd AI is not ready either');
    assert.equal((await runScheduleFallback({ provider: 'claude', sessionId: SESSION_ID, userId, runOptions: { model: 'opus' }, reason: 'limit' }, { ...common, models: () => ({ fallback: { provider: 'claude', model: 'sonnet' } }) })).handled, false, 'not a scheduled run');
  });
});

test('the limit piece hands a scheduled turn to the 2nd model instead of waiting for the window', async () => {
  const created: unknown[] = [];
  const handed: unknown[] = [];
  const make = (handled: boolean) => createLimitResumeFeature(['codex'], {
    resolvers: { codex: async () => Date.now() + 3600_000 },
    schedules: { create: (row: never) => { created.push(row); return { scheduled_for: 'later' } as never; } } as never,
    sessionExists: () => true,
    notifyFailed: () => {},
    resumeAfterWeekly: () => false,
    scheduleFallback: async (input) => {
      handed.push(input);
      return handled
        ? { handled: true, to: { provider: 'gemini', model: 'gemini-4-neon' }, conversation: 'new', sessionId: 'n', scheduleId: 's' }
        : { handled: false, reason: 'no 2nd model set' };
    },
  });
  const options = { sessionId: 'app-1', naruPurpose: 'chat', cwd: '/p', model: 'gpt-5.6-sol', naruSchedule: { id: 'sched-1' } };
  const run = async (handled: boolean) => {
    const runner = createNaruTurnRunner({ features: [make(handled)], isRegistered: () => false });
    const writer = { userId: 7, isWebSocketWriter: true, send() {}, setSessionId: (id: string) => id };
    await runner.run({ provider: 'codex', command: 'x', options, writer: writer as never, context: {} as ProviderRuntimeContext, invoke: async (_w, c) => { c.turn!.settled({ outcome: 'failed', limit: { stopped: true } }); } });
  };
  await run(true);
  assert.equal(created.length, 0, 'no wait-and-resume');
  assert.deepEqual((handed[0] as { runOptions: unknown; reason: string }).reason, 'limit');
  assert.deepEqual((handed[0] as { runOptions: Record<string, unknown> }).runOptions.naruSchedule, { id: 'sched-1' }, 'the mark reaches the limit piece');
  await run(false);
  assert.equal(created.length, 1, 'no 2nd model: resumed when the window reopens, as before');
});

// --- the screens' routes --------------------------------------------------------

async function withApp(userId: number, run: (base: string) => Promise<void>) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as unknown as { user: { id: number } }).user = { id: userId }; next(); });
  app.use('/api/scheduled-messages', scheduledMessagesRoutes);
  app.use((error: { statusCode?: number; message: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(error.statusCode ?? 500).json({ error: error.message });
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/scheduled-messages`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const json = (method: string, body: unknown) => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
type ApiBody = { data: Record<string, unknown> & { options: Record<string, unknown> } };
const read = async (response: Response) => (await response.json()) as ApiBody;

test('the settings route reads and writes the 1st and 2nd model; a composer\'s own model is not a choice', async () => {
  await withDb(async (userId) => {
    await withApp(userId, async (base) => {
      assert.deepEqual((await read(await fetch(`${base}/settings`))).data, { primary: null, fallback: null });
      const put = await fetch(`${base}/settings`, json('PUT', { primary: { provider: 'claude', model: 'haiku' }, fallback: null }));
      assert.equal(put.status, 200);
      assert.deepEqual(readScheduleModels().primary, { provider: 'claude', model: 'haiku' });
      assert.equal((await fetch(`${base}/settings`, json('PUT', { primary: { provider: 'nope', model: 'x' } }))).status, 400);

      // The composer sends the model it is on: dropped, and the 1st model (haiku, same AI) applies.
      const composed = await fetch(base, json('POST', { sessionId: SESSION_ID, content: '나중에', scheduledFor: new Date(Date.now() + 600_000).toISOString(), options: { model: 'opus', effort: 'xhigh', permissionMode: 'default', naruAuto: 'x' } }));
      assert.equal(composed.status, 201);
      const body = (await read(composed)).data;
      assert.equal(body.conversation, 'this');
      assert.deepEqual(body.options, { permissionMode: 'default', model: 'haiku', naruRunModelOnly: true });

      // A model picked on the screen wins.
      const picked = await fetch(base, json('POST', { sessionId: SESSION_ID, content: '골라서', scheduledFor: new Date(Date.now() + 600_000).toISOString(), modelChoice: { provider: 'claude', model: 'sonnet' } }));
      const pickedBody = (await read(picked)).data;
      assert.deepEqual(pickedBody.options, { model: 'sonnet', naruRunModelOnly: true });

      // Edited on the schedule screen: another model of the same AI, or back to the conversation's.
      const id = pickedBody.id as string;
      const edit = (modelChoice: unknown) => fetch(`${base}/${id}`, json('PATCH', { content: '골라서', scheduledFor: new Date(Date.now() + 600_000).toISOString(), options: { model: 'sonnet', naruRunModelOnly: true, naruTitle: 't' }, modelChoice }));
      assert.equal((await edit({ provider: 'claude', model: 'haiku' })).status, 200);
      assert.deepEqual(JSON.parse(scheduledMessagesDb.getById(id)!.options), { naruTitle: 't', model: 'haiku', naruRunModelOnly: true });
      assert.equal((await edit(null)).status, 200);
      assert.deepEqual(JSON.parse(scheduledMessagesDb.getById(id)!.options), { naruTitle: 't' });
      assert.equal((await edit({ provider: 'gemini', model: 'gemini-4-neon' })).status, 400, 'another AI needs a new schedule');
    });
  });
});

test('a run-only model wins over the conversation\'s recorded model in the runtime, and only then', async () => {
  const { createProviderRuntimeService } = await import('@/modules/providers/services/provider-runtime.service.js');
  const seen: Array<string | undefined> = [];
  const provider = {
    id: 'codex',
    runtime: { run: async (_command: string, options: Record<string, unknown>, _writer: unknown, context: ProviderRuntimeContext) => { seen.push(await context.resolveResumeModel('s', options.model as string)); } },
  };
  const service = createProviderRuntimeService({
    resolveProvider: () => provider as never,
    resolveResumeModel: async () => 'recorded-model',
    turns: { run: (input: { invoke: (writer: unknown, context: unknown) => unknown; writer: unknown; context: unknown }) => input.invoke(input.writer, input.context) } as never,
  });
  await service.run('codex', 'x', { model: 'gpt-5.6-luna', naruRunModelOnly: true }, {} as never);
  await service.run('codex', 'x', { model: 'gpt-5.6-luna' }, {} as never);
  assert.deepEqual(seen, ['gpt-5.6-luna', 'recorded-model']);
});
