import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, scheduledMessagesDb, sessionsDb, userDb } from '@/modules/database/index.js';
import {
  collectInterruptedWork,
  dismissInterruptedWork,
  freezeOutstandingWork,
  listInterruptedWork,
  resetInterruptedWorkForTest,
  saveOutstandingWork,
} from '@/modules/rate-limit-resume/index.js';
import { AUTONOMOUS_LOOP_TITLE, isNaruLoopWakeup, listFromTool, loopWakeupFromHook } from '@/modules/scheduled-messages/scheduled-messages.tool.js';
import { readScheduleTitle } from '@/modules/scheduled-messages/schedule-time.js';
import {
  dispatchDueScheduledMessages,
  restartWindowFor,
  setRestartWindowForTest,
} from '@/modules/scheduled-messages/services/scheduled-message-dispatcher.service.js';
import { scheduledMessagesService } from '@/modules/scheduled-messages/services/scheduled-messages.service.js';
import { chatRunRegistry } from '@/modules/websocket/index.js';

// naru (M12, specs/handoff.md §5.4): schedules survive restarts — /loop wakeups, restart lateness, cut-off notices.

const SESSION_ID = 'restart-session';
const OTHER_SESSION = 'restart-other';

async function withDb(run: (userId: number) => void | Promise<void>): Promise<void> {
  const previous = process.env.DATABASE_PATH;
  const dir = await mkdtemp(path.join(tmpdir(), 'restart-schedule-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(dir, 'auth.db');
  await initializeDatabase();
  resetInterruptedWorkForTest();
  setRestartWindowForTest(null);
  try {
    const user = userDb.createUser('scheduler', 'hash');
    sessionsDb.createAppSession(SESSION_ID, 'claude', dir, 'Restart session');
    sessionsDb.createAppSession(OTHER_SESSION, 'claude', dir, 'Other session');
    await run(Number(user.id));
  } finally {
    setRestartWindowForTest(null);
    chatRunRegistry.clearAll();
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = previous;
    await rm(dir, { recursive: true, force: true });
  }
}

type RunCall = { command: string; options: Record<string, unknown> };
function createRuntime(runs: RunCall[], busy = false) {
  return {
    hasRuntime: () => true,
    hasBackgroundWork: () => busy,
    run: async (_provider: string, command: string, options: Record<string, unknown>) => {
      runs.push({ command, options });
    },
    abort: async () => true,
  } as never;
}

const context = (userId: number) => ({ sessionId: SESSION_ID, userId, runOptions: { model: 'haiku', permissionMode: 'default' } });

// --- /loop wakeups ------------------------------------------------------------

test('a /loop wakeup becomes a naru schedule and Claude is told to end the turn', async () => {
  await withDb(async (userId) => {
    const now = new Date('2026-11-05T08:00:00.000Z');
    const output = loopWakeupFromHook({ delaySeconds: 1200, prompt: '/loop ping.txt 크기를 지켜봐', reason: 'idle', noop: true }, context(userId), now) as {
      hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string };
    };
    assert.equal(output.hookSpecificOutput?.permissionDecision, 'deny');
    assert.match(output.hookSpecificOutput?.permissionDecisionReason ?? '', /survives restarts/);

    const rows = scheduledMessagesService.listForSession(userId, SESSION_ID).filter((row) => row.status === 'pending');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].content, '/loop ping.txt 크기를 지켜봐');
    assert.equal(rows[0].scheduledFor, '2026-11-05T08:20:00.000Z');
    assert.equal(rows[0].createdBy, 'claude');
    assert.equal(rows[0].options.naruLoop, true);
    // naru (2026-12-10): no model copied from the turn — the loop runs on the conversation's model then.
    assert.equal(rows[0].options.model, undefined);
    assert.equal(rows[0].options.permissionMode, 'default');
    // Claude sees it in its own list like any other schedule it set.
    assert.equal(listFromTool(context(userId), now).scheduled.length, 1);
  });
});

test('the next wakeup replaces the one before, delays are clamped like Claude\'s own, and stop cancels it', async () => {
  await withDb(async (userId) => {
    const now = new Date('2026-11-05T08:00:00.000Z');
    loopWakeupFromHook({ delaySeconds: 1200, prompt: '/loop check' }, context(userId), now);
    loopWakeupFromHook({ delaySeconds: 5, prompt: '/loop check' }, context(userId), now);
    let pending = scheduledMessagesService.listForSession(userId, SESSION_ID).filter((row) => row.status === 'pending');
    assert.equal(pending.length, 1);
    assert.equal(pending[0].scheduledFor, '2026-11-05T08:01:00.000Z');

    loopWakeupFromHook({ delaySeconds: 99_999, prompt: '/loop check' }, context(userId), now);
    pending = scheduledMessagesService.listForSession(userId, SESSION_ID).filter((row) => row.status === 'pending');
    assert.equal(pending[0].scheduledFor, '2026-11-05T09:00:00.000Z');

    // A schedule the user set in the same session is not touched by the loop.
    scheduledMessagesService.schedule({ userId, sessionId: SESSION_ID, content: 'mine', scheduledFor: '2026-11-05T10:00:00.000Z' });
    assert.deepEqual(loopWakeupFromHook({ stop: true }, context(userId), now), {});
    pending = scheduledMessagesService.listForSession(userId, SESSION_ID).filter((row) => row.status === 'pending');
    assert.deepEqual(pending.map((row) => row.content), ['mine']);
  });
});

test('an autonomous /loop run is stored too: the sentinel as its content, named for the list', async () => {
  // naru (specs/claude-tools.md §3.2): its wakeups run up to an hour, longer than naru holds a quiet process.
  await withDb(async (userId) => {
    const now = new Date('2026-11-25T10:00:00.000Z');
    const output = loopWakeupFromHook({ delaySeconds: 2700, prompt: '<<autonomous-loop-dynamic>>' }, context(userId), now) as any;
    assert.equal(output.hookSpecificOutput.permissionDecision, 'deny');
    const [row] = scheduledMessagesService.listForSession(userId, SESSION_ID);
    assert.equal(row.content, '<<autonomous-loop-dynamic>>');
    assert.equal(row.scheduledFor, '2026-11-25T10:45:00.000Z');
    assert.equal(readScheduleTitle(row.options as Record<string, unknown>), AUTONOMOUS_LOOP_TITLE);
  });
  assert.equal(isNaruLoopWakeup({ prompt: '/loop x', delaySeconds: 60 }), true);
  assert.equal(isNaruLoopWakeup({ prompt: '<<autonomous-loop-dynamic>>' }), true);
  assert.equal(isNaruLoopWakeup({ stop: true }), false);

});

test('a /loop run waits for a busy session instead of cutting into it, then goes when it is free', async () => {
  await withDb(async (userId) => {
    const now = new Date('2026-11-05T08:00:00.000Z');
    loopWakeupFromHook({ delaySeconds: 60, prompt: '/loop check' }, context(userId), new Date(now.getTime() - 60_000));

    const runs: RunCall[] = [];
    assert.equal(await dispatchDueScheduledMessages(createRuntime(runs, true), now), 1);
    assert.equal(runs.length, 0);
    const deferred = scheduledMessagesService.listForSession(userId, SESSION_ID)[0];
    assert.equal(deferred.status, 'pending');
    assert.equal(deferred.scheduledFor, '2026-11-05T08:01:00.000Z');

    assert.equal(await dispatchDueScheduledMessages(createRuntime(runs), new Date('2026-11-05T08:01:30.000Z')), 1);
    assert.deepEqual(runs.map((run) => run.command), ['/loop check']);
    assert.equal(runs[0].options.permissionMode, 'bypassPermissions');
  });
});

// --- restart lateness -------------------------------------------------------

test('a restart window exists only when the computer stayed up while the server was down', () => {
  const alive = '2026-11-05T08:00:00.000Z';
  const aliveMs = Date.parse(alive);
  const start = aliveMs + 20 * 60_000;
  assert.deepEqual(restartWindowFor(alive, aliveMs - 86_400_000, start), { from: aliveMs, to: start });
  // Booted after the server was last seen: the computer was off.
  assert.equal(restartWindowFor(alive, aliveMs + 60_000, start), null);
  assert.equal(restartWindowFor(null, 0, start), null);
  assert.equal(restartWindowFor('not a time', 0, start), null);
});

test('schedules due during a server restart are sent late; ones due while the computer was off stay missed', async () => {
  await withDb(async (userId) => {
    const downSince = Date.parse('2026-11-05T08:00:00.000Z');
    const now = new Date('2026-11-05T08:20:00.000Z');
    const during = scheduledMessagesService.schedule({ userId, sessionId: SESSION_ID, content: 'during restart', scheduledFor: '2026-11-05T08:05:00.000Z' });
    const daily = scheduledMessagesService.schedule({ userId, sessionId: OTHER_SESSION, content: 'every day', scheduledFor: '2026-11-05T08:10:00.000Z', repeat: { kind: 'daily', time: '17:10' } });
    const before = scheduledMessagesService.schedule({ userId, sessionId: OTHER_SESSION, content: 'before the stop', scheduledFor: '2026-11-05T07:40:00.000Z' });

    setRestartWindowForTest({ from: downSince, to: now.getTime() });
    const runs: RunCall[] = [];
    await dispatchDueScheduledMessages(createRuntime(runs), now);
    assert.deepEqual(runs.map((run) => run.command).sort(), ['during restart', 'every day']);
    assert.equal(scheduledMessagesDb.getById(during.id)!.status, 'sent');
    // The repeat went once and moved to its next time.
    const next = scheduledMessagesDb.getById(daily.id)!;
    assert.equal(next.status, 'pending');
    assert.ok(Date.parse(next.scheduled_for) > now.getTime());
    // Due before the server went down (it was off, or it should have gone then): the M11 rule stands.
    assert.equal(scheduledMessagesDb.getById(before.id)!.status, 'missed');
  });
});

test('without a restart window the M11 missed rule is unchanged', async () => {
  await withDb(async (userId) => {
    const late = scheduledMessagesService.schedule({ userId, sessionId: SESSION_ID, content: 'off', scheduledFor: '2026-11-05T08:05:00.000Z' });
    const runs: RunCall[] = [];
    await dispatchDueScheduledMessages(createRuntime(runs), new Date('2026-11-05T08:20:00.000Z'));
    assert.equal(runs.length, 0);
    assert.equal(scheduledMessagesDb.getById(late.id)!.status, 'missed');
  });
});

// --- cut-off notices ----------------------------------------------------------

test('background work outstanding at a stop becomes a notice on its session; nothing is run again', async () => {
  await withDb(async () => {
    saveOutstandingWork([
      { sessionId: SESSION_ID, tasks: [
        { taskId: 'a1', taskType: 'local_agent', description: '빌드 확인' },
        { taskId: 'b1', taskType: 'local_bash', description: 'npm test' },
        { taskId: 'n1', taskType: 'local_bash', description: 'inside an agent', nested: true },
      ] },
      { sessionId: OTHER_SESSION, tasks: [{ taskId: 'n2', taskType: 'local_bash', description: 'nested only', nested: true }] },
    ]);
    // Stopping ends the processes, which report their tasks gone — that must not erase the list.
    freezeOutstandingWork();
    saveOutstandingWork([]);

    const now = new Date('2026-11-05T09:00:00.000Z');
    const cut = collectInterruptedWork(now);
    assert.equal(cut.length, 1);
    assert.equal(cut[0].sessionId, SESSION_ID);
    assert.deepEqual(cut[0].tasks, [{ kind: 'agent', description: '빌드 확인' }, { kind: 'command', description: 'npm test' }]);
    assert.equal(listInterruptedWork(SESSION_ID, now).length, 1);
    assert.equal(listInterruptedWork(OTHER_SESSION, now).length, 0);

    // A second start finds nothing new; the notice stays until dismissed.
    assert.equal(collectInterruptedWork(now).length, 0);
    assert.equal(listInterruptedWork(null, now).length, 1);
    assert.equal(dismissInterruptedWork(SESSION_ID, now), true);
    assert.equal(listInterruptedWork(null, now).length, 0);
    assert.equal(dismissInterruptedWork(SESSION_ID, now), false);
  });
});

test('work that finished before the stop leaves no notice, and old notices drop out after a week', async () => {
  await withDb(async () => {
    saveOutstandingWork([{ sessionId: SESSION_ID, tasks: [{ taskId: 'a1', taskType: 'local_agent', description: 'done' }] }]);
    saveOutstandingWork([]);
    assert.equal(collectInterruptedWork(new Date('2026-11-05T09:00:00.000Z')).length, 0);

    saveOutstandingWork([{ sessionId: SESSION_ID, tasks: [{ taskId: 'w1', taskType: 'local_workflow', description: 'review', workflowName: 'review' }] }]);
    const cut = collectInterruptedWork(new Date('2026-11-05T09:00:00.000Z'));
    assert.equal(cut[0].tasks[0].kind, 'workflow');
    assert.equal(listInterruptedWork(null, new Date('2026-11-13T09:00:00.000Z')).length, 0);
  });
});
