import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  closeConnection,
  initializeDatabase,
  sessionsDb,
} from '@/modules/database/index.js';

import {
  buildNotificationPayload,
} from '../services/notification-orchestrator.service.js';

async function withIsolatedDatabase(runTest: () => void | Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const temporaryDirectory = await mkdtemp(path.join(tmpdir(), 'notification-orchestrator-'));
  const databasePath = path.join(temporaryDirectory, 'auth.db');

  closeConnection();
  process.env.DATABASE_PATH = databasePath;
  await initializeDatabase();

  try {
    await runTest();
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

test('notification payload uses the app session id for a provider session id', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('app-session-1', 'claude', '/workspace/demo');
    sessionsDb.assignProviderSessionId('app-session-1', 'claude-native-1');

    const payload = buildNotificationPayload({
      provider: 'claude',
      sessionId: 'claude-native-1',
      kind: 'stop',
      code: 'run.stopped',
      meta: { stopReason: 'completed' },
    });

    assert.equal(payload.data.sessionId, 'app-session-1');
    assert.match(payload.data.tag, /app-session-1/);
  });
});

// codex-parity G14: naru's own notices say `claude`; a Codex conversation's carries Codex.
test('a naru notice about a Codex conversation names Codex and keeps the app session id', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('app-codex-1', 'codex', '/workspace/demo');
    sessionsDb.assignProviderSessionId('app-codex-1', 'codex-thread-1');

    for (const sessionId of ['app-codex-1', 'codex-thread-1']) {
      const payload = buildNotificationPayload({
        provider: 'claude',
        sessionId,
        kind: 'resume_failed',
        code: 'resume.failed',
        meta: { reason: 'x' },
      });
      assert.equal(payload.data.sessionId, 'app-codex-1');
      assert.equal(payload.data.provider, 'codex');
      assert.doesNotMatch(String(payload.body ?? ''), /^Claude:/);
    }
  });
});

// naru (2026-11-25): the hub sends another computer's notifications on to the
// phone app (desktop channel, android only); desktop apps get them directly.
test('a relayed notification reaches android devices only, and a second finished turn is not swallowed', async () => {
  await withIsolatedDatabase(async () => {
    const { userDb, notificationPreferencesDb } = await import('@/modules/database/index.js');
    const { registerDesktopNotificationClient, unregisterDesktopNotificationClient } = await import('../services/desktop-notification-clients.service.js');
    const { resendNotificationPayload, notifyRunStopped } = await import('../services/notification-orchestrator.service.js');

    const user = userDb.createUser('owner', 'hash');
    const userId = Number(user.id);
    notificationPreferencesDb.updatePreferences(userId, {
      channels: { inApp: false, webPush: false, desktop: true, sound: false },
      events: { actionRequired: true, stop: true, error: true, review: true, resumeFailed: true },
    });
    const fakeSocket = () => {
      const messages: unknown[] = [];
      return { OPEN: 1, readyState: 1, messages, send: (text: string) => messages.push(JSON.parse(text)), close: () => {} };
    };
    const phone = fakeSocket();
    const desktop = fakeSocket();
    registerDesktopNotificationClient({ userId, deviceId: 'phone-1', platform: 'android', ws: phone as never });
    registerDesktopNotificationClient({ userId, deviceId: 'desk-1', platform: 'win32', ws: desktop as never });

    try {
      resendNotificationPayload(userId, { title: 'RM · demo', body: 'Claude: done', data: { sessionId: 's1', code: 'run.stopped', tag: 'rm:s1' } }, { channels: ['webPush', 'desktop'], desktopPlatforms: ['android'] });
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(phone.messages.length, 1);
      assert.equal(desktop.messages.length, 0);

      // Two turns of one conversation, the second ending 3.2 s after the first.
      notifyRunStopped({ userId, provider: 'claude', sessionId: 'local-1', stopReason: 'completed' });
      notifyRunStopped({ userId, provider: 'claude', sessionId: 'local-1', stopReason: 'completed' });
      await new Promise((resolve) => setTimeout(resolve, 3200));
      notifyRunStopped({ userId, provider: 'claude', sessionId: 'local-1', stopReason: 'completed' });
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(desktop.messages.length, 2, 'the same turn twice is one notification; the next turn is its own');
    } finally {
      unregisterDesktopNotificationClient(phone as never);
      unregisterDesktopNotificationClient(desktop as never);
    }
  });
});

// naru (cross-model-subagents): a hidden child's news is its parent's; a turn that handed work off is not done yet.
test('sub-agent notifications open the parent, a child\'s own approval is dropped, and a turn waiting on a report stays quiet', async () => {
  await withIsolatedDatabase(async () => {
    const { userDb, notificationPreferencesDb, subagentRunsDb } = await import('@/modules/database/index.js');
    const { registerDesktopNotificationClient, unregisterDesktopNotificationClient } = await import('../services/desktop-notification-clients.service.js');
    const { notifyUserIfEnabled, notifyRunStopped, createNotificationEvent } = await import('../services/notification-orchestrator.service.js');

    const user = userDb.createUser('owner2', 'hash');
    const userId = Number(user.id);
    notificationPreferencesDb.updatePreferences(userId, {
      channels: { inApp: false, webPush: false, desktop: true, sound: false },
      events: { actionRequired: true, stop: true, error: true, review: true, resumeFailed: true },
    });
    sessionsDb.createAppSession('parent-1', 'claude', '/workspace/demo', 'Plan review');
    sessionsDb.createAppSession('child-1', 'gemini', '/workspace/demo', 'security check', false, 'parent-1');
    subagentRunsDb.create({
      id: 'xa_000000000001', parentSessionId: 'parent-1', childSessionId: 'child-1', userId, parentOptions: {},
      provider: 'gemini', model: null, role: 'security check', prompt: 'look', wakeParent: true,
    });
    const messages: unknown[] = [];
    const desktop = { OPEN: 1, readyState: 1, send: (text: string) => messages.push(JSON.parse(text)), close: () => {} };
    registerDesktopNotificationClient({ userId, deviceId: 'desk-2', platform: 'darwin', ws: desktop as never });
    const flush = () => new Promise((resolve) => setTimeout(resolve, 20));
    type Sent = { body?: string; data?: { sessionId?: string; code?: string } };
    const sent = () => messages.map((message) => ((message as { payload?: Sent }).payload ?? message) as Sent);

    try {
      // The child's runtime asks for approval: dropped (the watch sends it as the parent's).
      notifyUserIfEnabled({ userId, event: createNotificationEvent({ provider: 'gemini', sessionId: 'child-1', kind: 'action_required', code: 'permission.required', meta: { toolName: 'Bash' } } as never) } as never);
      // The parent's turn that handed the work off ends: held back until the report comes.
      notifyRunStopped({ userId, provider: 'claude', sessionId: 'parent-1', stopReason: 'completed' });
      await flush();
      assert.equal(sent().length, 0);

      notifyUserIfEnabled({ userId, event: createNotificationEvent({
        provider: 'claude', sessionId: 'parent-1', kind: 'action_required', code: 'subagent.approval',
        meta: { subagentProvider: 'gemini', subagentRole: 'security check', detail: 'Bash' }, dedupeKey: 'subagent:approval:x',
      } as never) } as never);
      await flush();
      assert.equal(sent().length, 1);
      assert.equal(sent()[0].data?.sessionId, 'parent-1');
      assert.equal(sent()[0].data?.code, 'subagent.approval');
      assert.match(String(sent()[0].body), /Gemini · security check/);
      assert.match(String(sent()[0].body), /Bash/);

      // The report came back: the wake turn's end is the one "done".
      subagentRunsDb.finish('xa_000000000001', { status: 'completed', resultText: 'ok' });
      notifyRunStopped({ userId, provider: 'claude', sessionId: 'parent-1', stopReason: 'completed' });
      await flush();
      assert.equal(sent().length, 2);
      assert.equal(sent()[1].data?.code, 'run.stopped');
    } finally {
      unregisterDesktopNotificationClient(desktop as never);
    }
  });
});
