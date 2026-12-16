import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, scheduledMessagesDb, sessionDraftsDb, sessionsDb, userDb } from '@/modules/database/index.js';
import {
  closeScheduledMessageDispatcher,
  dispatchDueScheduledMessages,
  dispatchQueuedMessages,
  initializeScheduledMessageDispatcher,
} from '@/modules/scheduled-messages/services/scheduled-message-dispatcher.service.js';
import { scheduledMessagesService } from '@/modules/scheduled-messages/services/scheduled-messages.service.js';
import { chatRunRegistry } from '@/modules/websocket/index.js';
import { writeResumeAfterWeekly } from '@/modules/rate-limit-resume/index.js';

const SESSION_ID = 'scheduled-session';

async function withIsolatedDatabase(runTest: (userId: number) => void | Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'scheduled-messages-'));

  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await initializeDatabase();

  try {
    const user = userDb.createUser('scheduler', 'hash');
    sessionsDb.createAppSession(SESSION_ID, 'claude', tempDirectory, 'Scheduled session');
    await runTest(Number(user.id));
  } finally {
    chatRunRegistry.clearAll();
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

type RunCall = { provider: string; command: string; options: Record<string, unknown> };

function createRuntime(
  runs: RunCall[],
  behaviour: 'ok' | 'throw' = 'ok',
  aborts: string[] = [],
  hasBackgroundWork: (sessionId: string) => boolean = () => false,
) {
  return {
    hasRuntime: () => true,
    hasBackgroundWork,
    run: async (provider: string, command: string, options: Record<string, unknown>) => {
      if (behaviour === 'throw') {
        throw new Error('provider exploded');
      }
      runs.push({ provider, command, options });
    },
    abort: async (_provider: string, sessionId: string) => {
      aborts.push(sessionId);
      return true;
    },
  } as never;
}

test('a message due in the past is sent on the next pass, not skipped', async () => {
  await withIsolatedDatabase(async (userId) => {
    // The server was down when this came due.
    scheduledMessagesService.schedule({
      userId,
      sessionId: SESSION_ID,
      content: 'run the nightly checks',
      scheduledFor: new Date(Date.now() - 60_000).toISOString(),
    });

    const runs: RunCall[] = [];
    const sent = await dispatchDueScheduledMessages(createRuntime(runs));

    assert.equal(sent, 1);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].command, 'run the nightly checks');
    assert.equal(scheduledMessagesDb.listForSession(userId, SESSION_ID)[0].status, 'sent');
  });
});

test('a queued message is sent by the server without a browser connection', async () => {
  await withIsolatedDatabase(async (userId) => {
    sessionDraftsDb.saveDraft(userId, SESSION_ID, {
      text: '',
      queuedMessage: {
        content: 'continue on the VPS',
        options: { model: 'claude-opus-5' },
        attachments: [{ path: '/tmp/upload.png' }],
      },
    });

    const runs: RunCall[] = [];
    assert.equal(await dispatchQueuedMessages(createRuntime(runs)), 1);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].command, 'continue on the VPS');
    assert.equal(runs[0].options.model, 'claude-opus-5');
    assert.deepEqual(runs[0].options.attachments, []);
    assert.equal(sessionDraftsDb.getDrafts(userId).length, 0);
  });
});

test('a queued message stays pending while its session is busy', async () => {
  await withIsolatedDatabase(async (userId) => {
    sessionDraftsDb.saveDraft(userId, SESSION_ID, {
      text: '',
      queuedMessage: { content: 'send after this run' },
    });
    chatRunRegistry.startRun({
      appSessionId: SESSION_ID,
      provider: 'claude',
      providerSessionId: null,
      connection: null,
      userId,
    });

    const runs: RunCall[] = [];
    assert.equal(await dispatchQueuedMessages(createRuntime(runs)), 0);
    assert.equal(runs.length, 0);
    assert.deepEqual(sessionDraftsDb.getDrafts(userId)[0]?.queuedMessage, {
      content: 'send after this run',
    });
  });
});

test('a queued message waits for background work its session\'s last turn left running', async () => {
  await withIsolatedDatabase(async (userId) => {
    sessionDraftsDb.saveDraft(userId, SESSION_ID, {
      text: '',
      queuedMessage: { content: 'send after the background job' },
    });
    // Turn A ended, so its run is completed, but it backgrounded a command
    // that is still running under A's CLI process.
    const runA = chatRunRegistry.startRun({
      appSessionId: SESSION_ID,
      provider: 'claude',
      providerSessionId: null,
      connection: null,
      userId,
    });
    runA!.writer.sendComplete({ exitCode: 0 });
    assert.equal(chatRunRegistry.isProcessing(SESSION_ID), false);

    let backgroundWork = true;
    const runs: RunCall[] = [];
    const runtime = createRuntime(runs, 'ok', [], (sessionId) => sessionId === SESSION_ID && backgroundWork);

    // Starting B now would replace that process and stop the command.
    assert.equal(await dispatchQueuedMessages(runtime), 0);
    assert.equal(runs.length, 0);
    assert.deepEqual(sessionDraftsDb.getDrafts(userId)[0]?.queuedMessage, {
      content: 'send after the background job',
    });

    // Once the work has reported back, B goes on the next pass.
    backgroundWork = false;
    assert.equal(await dispatchQueuedMessages(runtime), 1);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].command, 'send after the background job');
    assert.equal(sessionDraftsDb.getDrafts(userId).length, 0);
  });
});

/** Lets the run-settled microtask and the detached turn it starts finish. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function startBusyRun(userId: number, sessionId = SESSION_ID) {
  return chatRunRegistry.startRun({
    appSessionId: sessionId,
    provider: 'claude',
    providerSessionId: null,
    connection: null,
    userId,
  });
}

// Upstream #1697: before this, a queued message went only on the 30 s poll.
test('a queued message is sent as soon as the run it waited on settles, not on the next poll', async () => {
  await withIsolatedDatabase(async (userId) => {
    const runs: RunCall[] = [];
    initializeScheduledMessageDispatcher(createRuntime(runs));
    // The catch-up pass that init starts finds nothing; only the settle can send.
    await settle();
    try {
      const run = startBusyRun(userId);
      sessionDraftsDb.saveDraft(userId, SESSION_ID, { text: '', queuedMessage: { content: 'send when this turn ends' } });
      await settle();
      assert.equal(runs.length, 0, 'the session is still busy');

      run!.writer.sendComplete({ exitCode: 0 });
      await settle();

      assert.equal(runs.length, 1);
      assert.equal(runs[0].command, 'send when this turn ends');
      assert.equal(sessionDraftsDb.getDrafts(userId).length, 0);
    } finally {
      closeScheduledMessageDispatcher();
    }
  });
});

test('a closed dispatcher no longer sends on run settle, even one settling in the same tick', async () => {
  await withIsolatedDatabase(async (userId) => {
    const runs: RunCall[] = [];
    initializeScheduledMessageDispatcher(createRuntime(runs));
    await settle();

    const run = startBusyRun(userId);
    sessionDraftsDb.saveDraft(userId, SESSION_ID, { text: '', queuedMessage: { content: 'left for the poll' } });
    // Same tick: the settle notification is still pending when we close.
    run!.writer.sendComplete({ exitCode: 0 });
    closeScheduledMessageDispatcher();
    await settle();

    assert.equal(runs.length, 0);
    assert.deepEqual(sessionDraftsDb.getDrafts(userId)[0]?.queuedMessage, { content: 'left for the poll' });
  });
});

test('a session-scoped pass leaves other sessions\' queued turns for the poll', async () => {
  await withIsolatedDatabase(async (userId) => {
    sessionsDb.createAppSession('other-session', 'claude', '/tmp', 'Other session');
    sessionDraftsDb.saveDraft(userId, SESSION_ID, { text: '', queuedMessage: { content: 'mine' } });
    sessionDraftsDb.saveDraft(userId, 'other-session', { text: '', queuedMessage: { content: 'theirs' } });

    const runs: RunCall[] = [];
    assert.equal(await dispatchQueuedMessages(createRuntime(runs), { sessionId: SESSION_ID }), 1);
    assert.deepEqual(runs.map((run) => run.command), ['mine']);
    assert.deepEqual(sessionDraftsDb.getDrafts(userId).find((draft) => draft.scope === 'other-session')?.queuedMessage, { content: 'theirs' });
  });
});

test('follow-ups queued during one turn are all sent, once, in order, as the next turn', async () => {
  await withIsolatedDatabase(async (userId) => {
    for (const content of ['follow-up A', 'follow-up B', 'follow-up C']) {
      sessionDraftsDb.appendQueuedMessage(userId, SESSION_ID, { content, options: { model: 'opus' }, attachments: [] });
    }

    const runs: RunCall[] = [];
    assert.equal(await dispatchQueuedMessages(createRuntime(runs)), 1);
    assert.equal(await dispatchQueuedMessages(createRuntime(runs)), 0, 'nothing is left to send');

    assert.equal(runs.length, 1);
    assert.equal(runs[0].command, 'follow-up A\n\nfollow-up B\n\nfollow-up C');
    assert.equal(runs[0].options.model, 'opus');
    assert.equal(sessionDraftsDb.getDrafts(userId).length, 0);
  });
});

test('a draft-text save after the queued message was sent does not send it again', async () => {
  await withIsolatedDatabase(async (userId) => {
    sessionDraftsDb.appendQueuedMessage(userId, SESSION_ID, { content: 'send me once', attachments: [] });
    const runs: RunCall[] = [];
    assert.equal(await dispatchQueuedMessages(createRuntime(runs)), 1);

    // The composer keeps saving its text while the user types the next
    // follow-up; its copy of the queue still holds the message just sent.
    sessionDraftsDb.saveDraftText(userId, SESSION_ID, 'typing the next one');

    assert.equal(await dispatchQueuedMessages(createRuntime(runs)), 0);
    assert.deepEqual(runs.map((run) => run.command), ['send me once']);
  });
});

test('a due message interrupts a run in progress instead of failing', async () => {
  await withIsolatedDatabase(async (userId) => {
    scheduledMessagesService.schedule({
      userId,
      sessionId: SESSION_ID,
      content: 'the schedule wins',
      scheduledFor: new Date(Date.now() - 1_000).toISOString(),
    });
    chatRunRegistry.startRun({
      appSessionId: SESSION_ID,
      provider: 'claude',
      providerSessionId: null,
      connection: null,
      userId,
    });

    const runs: RunCall[] = [];
    const aborts: string[] = [];
    assert.equal(await dispatchDueScheduledMessages(createRuntime(runs, 'ok', aborts)), 1);

    assert.deepEqual(aborts, [SESSION_ID]);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].command, 'the schedule wins');
    assert.equal(scheduledMessagesDb.listForSession(userId, SESSION_ID)[0].status, 'sent');
  });
});

test('a message that is not due yet is left alone', async () => {
  await withIsolatedDatabase(async (userId) => {
    scheduledMessagesService.schedule({
      userId,
      sessionId: SESSION_ID,
      content: 'later',
      scheduledFor: new Date(Date.now() + 3_600_000).toISOString(),
    });

    const runs: RunCall[] = [];
    assert.equal(await dispatchDueScheduledMessages(createRuntime(runs)), 0);
    assert.equal(runs.length, 0);
    assert.equal(scheduledMessagesDb.listForSession(userId, SESSION_ID)[0].status, 'pending');
  });
});

test('a due message is claimed once, so overlapping passes cannot double-send it', async () => {
  await withIsolatedDatabase(async (userId) => {
    scheduledMessagesService.schedule({
      userId,
      sessionId: SESSION_ID,
      content: 'only once',
      scheduledFor: new Date(Date.now() - 1_000).toISOString(),
    });

    const runs: RunCall[] = [];
    const runtime = createRuntime(runs);
    await Promise.all([
      dispatchDueScheduledMessages(runtime),
      dispatchDueScheduledMessages(runtime),
    ]);

    assert.equal(runs.length, 1);
  });
});

test('the composer settings it was scheduled with travel with it', async () => {
  await withIsolatedDatabase(async (userId) => {
    scheduledMessagesService.schedule({
      userId,
      sessionId: SESSION_ID,
      content: 'with options',
      options: { model: 'claude-opus-5', permissionMode: 'plan' },
      scheduledFor: new Date(Date.now() - 1_000).toISOString(),
    });

    const runs: RunCall[] = [];
    await dispatchDueScheduledMessages(createRuntime(runs));

    assert.equal(runs[0].options.model, 'claude-opus-5');
    // 2026-11-04: every scheduled turn runs in bypassPermissions (nobody is there to approve).
    assert.equal(runs[0].options.permissionMode, 'bypassPermissions');
  });
});

test('a provider failure is recorded on the message instead of vanishing', async () => {
  await withIsolatedDatabase(async (userId) => {
    scheduledMessagesService.schedule({
      userId,
      sessionId: SESSION_ID,
      content: 'will fail',
      scheduledFor: new Date(Date.now() - 1_000).toISOString(),
    });

    await dispatchDueScheduledMessages(createRuntime([], 'throw'));

    const row = scheduledMessagesDb.listForSession(userId, SESSION_ID)[0];
    assert.equal(row.status, 'failed');
    assert.match(row.failure_reason ?? '', /provider exploded/);
  });
});

test('a cancelled message never fires', async () => {
  await withIsolatedDatabase(async (userId) => {
    const scheduled = scheduledMessagesService.schedule({
      userId,
      sessionId: SESSION_ID,
      content: 'never mind',
      scheduledFor: new Date(Date.now() - 1_000).toISOString(),
    });
    scheduledMessagesService.cancel(userId, scheduled.id);

    const runs: RunCall[] = [];
    assert.equal(await dispatchDueScheduledMessages(createRuntime(runs)), 0);
    assert.equal(runs.length, 0);
  });
});

test('a failed message can be dismissed, and stays dismissed', async () => {
  await withIsolatedDatabase(async (userId) => {
    const scheduled = scheduledMessagesService.schedule({
      userId,
      sessionId: SESSION_ID,
      content: 'will fail',
      scheduledFor: new Date(Date.now() - 1_000).toISOString(),
    });
    await dispatchDueScheduledMessages(createRuntime([], 'throw'));
    assert.equal(scheduledMessagesDb.listForSession(userId, SESSION_ID)[0].status, 'failed');

    scheduledMessagesService.cancel(userId, scheduled.id);

    assert.equal(scheduledMessagesDb.listForSession(userId, SESSION_ID)[0].status, 'cancelled');
  });
});

test('cancelling something that already fired is refused', async () => {
  await withIsolatedDatabase(async (userId) => {
    const scheduled = scheduledMessagesService.schedule({
      userId,
      sessionId: SESSION_ID,
      content: 'gone',
      scheduledFor: new Date(Date.now() - 1_000).toISOString(),
    });
    await dispatchDueScheduledMessages(createRuntime([]));

    assert.throws(
      () => scheduledMessagesService.cancel(userId, scheduled.id),
      (error: Error & { code?: string }) => error.code === 'SCHEDULED_MESSAGE_NOT_PENDING',
    );
  });
});

test('one user cannot cancel another user\'s scheduled message', async () => {
  await withIsolatedDatabase(async (userId) => {
    const scheduled = scheduledMessagesService.schedule({
      userId,
      sessionId: SESSION_ID,
      content: 'mine',
      scheduledFor: new Date(Date.now() + 3_600_000).toISOString(),
    });

    assert.throws(
      () => scheduledMessagesService.cancel(userId + 1, scheduled.id),
      (error: Error & { code?: string }) => error.code === 'SCHEDULED_MESSAGE_NOT_PENDING',
    );
    assert.equal(scheduledMessagesDb.listForSession(userId, SESSION_ID)[0].status, 'pending');
  });
});

test('scheduling validates its input', async () => {
  await withIsolatedDatabase(async (userId) => {
    const base = { userId, sessionId: SESSION_ID, scheduledFor: new Date(Date.now() + 1000).toISOString() };

    assert.throws(
      () => scheduledMessagesService.schedule({ ...base, content: '   ' }),
      (error: Error & { code?: string }) => error.code === 'CONTENT_REQUIRED',
    );
    assert.throws(
      () => scheduledMessagesService.schedule({ ...base, content: 'hi', scheduledFor: 'not a date' }),
      (error: Error & { code?: string }) => error.code === 'INVALID_SCHEDULE_TIME',
    );
    assert.throws(
      () => scheduledMessagesService.schedule({
        ...base,
        content: 'hi',
        scheduledFor: new Date(Date.now() + 400 * 24 * 3600 * 1000).toISOString(),
      }),
      (error: Error & { code?: string }) => error.code === 'SCHEDULE_TOO_FAR_AHEAD',
    );
    assert.throws(
      () => scheduledMessagesService.schedule({ ...base, sessionId: 'nope', content: 'hi' }),
      (error: Error & { code?: string }) => error.code === 'SESSION_NOT_FOUND',
    );
  });
});

// naru (M2): "이어서" resumes naru schedules itself after a plan limit.
test('a naru resume is skipped, not forced in, when the session is running again', async () => {
  await withIsolatedDatabase(async (userId) => {
    scheduledMessagesDb.create({
      userId,
      sessionId: SESSION_ID,
      content: '이어서',
      options: { permissionMode: 'bypassPermissions', naruAuto: 'rate_limit_resume', naruAutoAttempt: 1 },
      scheduledFor: new Date(Date.now() - 1000),
    });
    chatRunRegistry.startRun({ appSessionId: SESSION_ID, provider: 'claude', providerSessionId: null, connection: null, userId });

    const runs: RunCall[] = [];
    const aborts: string[] = [];
    await dispatchDueScheduledMessages(createRuntime(runs, 'ok', aborts));
    assert.equal(runs.length, 0);
    assert.equal(aborts.length, 0, 'the running turn is not interrupted');
    const row = scheduledMessagesDb.listForSession(userId, SESSION_ID)[0];
    // naru (2026-12-16): quietly — cancelled, not a red "Not sent" banner; the reason stays on the row.
    assert.equal(row.status, 'cancelled');
    assert.match(row.failure_reason ?? '', /Skipped/);
  });
});

test('a naru resume on an idle session runs with the original mode and tools settings', async () => {
  await withIsolatedDatabase(async (userId) => {
    scheduledMessagesDb.create({
      userId,
      sessionId: SESSION_ID,
      content: '이어서',
      options: { permissionMode: 'default', toolsSettings: { skipPermissions: false, allowedTools: [] }, naruAuto: 'rate_limit_resume', naruAutoAttempt: 1 },
      scheduledFor: new Date(Date.now() - 1000),
    });
    const runs: RunCall[] = [];
    await dispatchDueScheduledMessages(createRuntime(runs));
    assert.equal(runs.length, 1);
    assert.equal(runs[0].command, '이어서');
    assert.equal(runs[0].options.permissionMode, 'bypassPermissions', 'a resume runs unattended too');
    assert.deepEqual(runs[0].options.toolsSettings, { skipPermissions: false, allowedTools: [] });
    assert.equal(runs[0].options.naruAutoAttempt, 1);
  });
});

// naru (2026-11-29): a weekly-limit resume is held back unless Settings > About turned it on.
test('a weekly-limit resume is not sent while resuming after the weekly limit is off', async () => {
  await withIsolatedDatabase(async (userId) => {
    scheduledMessagesDb.create({
      userId,
      sessionId: SESSION_ID,
      content: '이어서',
      options: { permissionMode: 'default', naruAuto: 'rate_limit_resume', naruAutoAttempt: 1, naruLimitWindow: 'weekly' },
      scheduledFor: new Date(Date.now() - 1000),
    });
    const runs: RunCall[] = [];
    await dispatchDueScheduledMessages(createRuntime(runs));
    assert.equal(runs.length, 0, 'off by default');
    const row = scheduledMessagesDb.listForSession(userId, SESSION_ID)[0];
    assert.equal(row.status, 'failed');
    assert.match(row.failure_reason ?? '', /weekly limit is off/);

    writeResumeAfterWeekly(true);
    scheduledMessagesDb.create({
      userId,
      sessionId: SESSION_ID,
      content: '이어서',
      options: { permissionMode: 'default', naruAuto: 'rate_limit_resume', naruAutoAttempt: 1, naruLimitWindow: 'weekly' },
      scheduledFor: new Date(Date.now() - 1000),
    });
    await dispatchDueScheduledMessages(createRuntime(runs));
    assert.equal(runs.length, 1, 'sent once the switch is on');
  });
});

// naru: a scheduled turn that waits (on an approval, say) must not hold up another session's.
test('a waiting scheduled run does not block another session\'s due message', async () => {
  await withIsolatedDatabase(async (userId) => {
    const OTHER = 'scheduled-session-2';
    sessionsDb.createAppSession(OTHER, 'claude', '/tmp', 'Other session');
    scheduledMessagesDb.create({ userId, sessionId: SESSION_ID, content: 'slow one', options: {}, scheduledFor: new Date(Date.now() - 2000) });
    scheduledMessagesDb.create({ userId, sessionId: OTHER, content: 'quick one', options: {}, scheduledFor: new Date(Date.now() - 1000) });
    const started: string[] = [];
    let releaseSlow: () => void = () => undefined;
    const runtime = {
      hasRuntime: () => true,
      hasBackgroundWork: () => false,
      run: async (_provider: string, command: string) => {
        started.push(command);
        if (command === 'slow one') {
          await new Promise<void>((resolve) => { releaseSlow = resolve; });
        }
      },
      abort: async () => true,
    } as never;
    const pass = dispatchDueScheduledMessages(runtime, new Date(), { waitForRuns: false });
    assert.equal(await pass, 2);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(started.sort(), ['quick one', 'slow one'], 'both started although the first is still running');
    releaseSlow();
  });
});

test('a repeating message stays pending and moves to its next slot, skipping missed ones', async () => {
  await withIsolatedDatabase(async (userId) => {
    const now = new Date('2026-09-23T15:37:00.000Z');
    // Due at 15:04, then 15:19 and 15:34 were missed while the server was down.
    // naru (M11): the latest slot (15:34) is three minutes back, so it is still sent.
    scheduledMessagesService.schedule({
      userId,
      sessionId: SESSION_ID,
      content: 'soak monitor',
      scheduledFor: '2026-09-23T15:04:00.000Z',
      repeatEveryMinutes: 15,
    });

    const runs: RunCall[] = [];
    assert.equal(await dispatchDueScheduledMessages(createRuntime(runs), now), 1);
    assert.equal(runs.length, 1, 'missed slots are not sent in a burst');

    const [row] = scheduledMessagesDb.listForSession(userId, SESSION_ID);
    assert.equal(row.status, 'pending');
    assert.equal(new Date(row.scheduled_for).toISOString(), '2026-09-23T15:49:00.000Z');
    assert.equal(row.repeat_every_minutes, 15);
  });
});

test('a repeating message skips a busy session instead of interrupting it', async () => {
  await withIsolatedDatabase(async (userId) => {
    scheduledMessagesService.schedule({
      userId,
      sessionId: SESSION_ID,
      content: 'soak monitor',
      scheduledFor: new Date(Date.now() - 1_000).toISOString(),
      repeatEveryMinutes: 15,
    });
    chatRunRegistry.startRun({
      appSessionId: SESSION_ID,
      provider: 'claude',
      providerSessionId: null,
      connection: null,
      userId,
    });

    const runs: RunCall[] = [];
    const aborts: string[] = [];
    await dispatchDueScheduledMessages(createRuntime(runs, 'ok', aborts));

    assert.deepEqual(aborts, []);
    assert.equal(runs.length, 0);
    const [row] = scheduledMessagesDb.listForSession(userId, SESSION_ID);
    assert.equal(row.status, 'pending');
    assert.match(row.failure_reason ?? '', /busy/);
  });
});

test('a repeating message skips a session that is holding background work', async () => {
  await withIsolatedDatabase(async (userId) => {
    scheduledMessagesService.schedule({
      userId,
      sessionId: SESSION_ID,
      content: 'soak monitor',
      scheduledFor: new Date(Date.now() - 1_000).toISOString(),
      repeatEveryMinutes: 15,
    });

    const runs: RunCall[] = [];
    const runtime = { ...(createRuntime(runs) as object), hasBackgroundWork: () => true } as never;
    await dispatchDueScheduledMessages(runtime);

    assert.equal(runs.length, 0);
    assert.equal(scheduledMessagesDb.listForSession(userId, SESSION_ID)[0].status, 'pending');
  });
});

test('a failed repeating send is recorded but keeps the schedule, and clears on the next success', async () => {
  await withIsolatedDatabase(async (userId) => {
    const message = scheduledMessagesService.schedule({
      userId,
      sessionId: SESSION_ID,
      content: 'soak monitor',
      scheduledFor: new Date(Date.now() - 1_000).toISOString(),
      repeatEveryMinutes: 15,
    });

    await dispatchDueScheduledMessages(createRuntime([], 'throw'));
    let [row] = scheduledMessagesDb.listForSession(userId, SESSION_ID);
    assert.equal(row.status, 'pending');
    assert.match(row.failure_reason ?? '', /provider exploded/);

    const runs: RunCall[] = [];
    await dispatchDueScheduledMessages(createRuntime(runs), new Date(Date.parse(row.scheduled_for) + 1_000));
    [row] = scheduledMessagesDb.listForSession(userId, SESSION_ID);
    assert.equal(runs.length, 1);
    assert.equal(row.failure_reason, null);
    assert.equal(row.id, message.id);
  });
});

test('a repeat interval outside 5 minutes to a week is refused', async () => {
  await withIsolatedDatabase(async (userId) => {
    for (const repeatEveryMinutes of [0, 4, 7.5, 7 * 24 * 60 + 1, 'often']) {
      assert.throws(
        () => scheduledMessagesService.schedule({
          userId,
          sessionId: SESSION_ID,
          content: 'x',
          scheduledFor: new Date(Date.now() + 60_000).toISOString(),
          repeatEveryMinutes,
        }),
        /repeatEveryMinutes/,
      );
    }
  });
});

// naru (2026-11-25): a dev server or Monitor Claude left running used to hold a
// queued message for as long as the process stayed held (30 minutes and more).
test('a queued message does not wait for a backgrounded command or monitor, only for agents and workflows', async () => {
  await withIsolatedDatabase(async (userId) => {
    const runA = chatRunRegistry.startRun({
      appSessionId: SESSION_ID,
      provider: 'claude',
      providerSessionId: null,
      connection: null,
      userId,
    });
    runA!.writer.sendComplete({ exitCode: 0 });

    let tasks: Array<{ taskType: string }> = [{ taskType: 'local_agent' }, { taskType: 'local_bash' }];
    const runs: RunCall[] = [];
    const runtime = {
      ...(createRuntime(runs, 'ok', [], () => tasks.length > 0) as object),
      listBackgroundTasks: () => tasks,
    } as never;

    sessionDraftsDb.saveDraft(userId, SESSION_ID, { text: '', queuedMessage: { content: 'after the agent' } });
    // An agent is still out: it reports back with a turn of its own first.
    assert.equal(await dispatchQueuedMessages(runtime), 0);
    tasks = [{ taskType: 'local_workflow' }];
    assert.equal(await dispatchQueuedMessages(runtime), 0);
    assert.equal(runs.length, 0);

    // Only a dev server and a monitor are left: they may never end.
    tasks = [{ taskType: 'local_bash' }, { taskType: 'monitor' }];
    assert.equal(await dispatchQueuedMessages(runtime), 1);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].command, 'after the agent');
    assert.equal(sessionDraftsDb.getDrafts(userId).length, 0);
  });
});

test('queued messages of sessions this computer does not have are listed for the hub relay', async () => {
  await withIsolatedDatabase(async (userId) => {
    const remoteId = '0c9f1c2e-1111-4a4a-9b9b-123456789abc';
    sessionDraftsDb.saveDraft(userId, SESSION_ID, { text: '', queuedMessage: { content: 'local one' } });
    sessionDraftsDb.saveDraft(userId, remoteId, { text: '', queuedMessage: { content: 'for Windows' } });

    assert.deepEqual(sessionDraftsDb.listQueuedMessages().map((row) => row.sessionId), [SESSION_ID]);
    assert.deepEqual(sessionDraftsDb.listQueuedMessagesWithoutLocalSession().map((row) => row.sessionId), [remoteId]);
  });
});
