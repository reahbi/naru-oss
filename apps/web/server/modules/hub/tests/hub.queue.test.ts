import assert from 'node:assert/strict';
import test from 'node:test';

import type { QueuedSessionMessageRecord } from '@/modules/database/index.js';

import { dispatchRemoteQueuedMessages, remoteQueuedTurnBlocked, resetRemoteQueueBackoff, type RemoteSendResult } from '../hub.queue.js';

const WIN = { id: 'win', name: 'DESKTOP-ABC1234', origin: 'https://win.example' } as never;
const S1 = '11111111-1111-4111-8111-111111111111';
const S2 = '22222222-2222-4222-8222-222222222222';

function candidate(sessionId: string, content: string): QueuedSessionMessageRecord {
  const queuedMessage = { content, options: { model: 'opus' }, attachments: [] };
  return { userId: 1, sessionId, queuedMessage, claimToken: JSON.stringify(queuedMessage) };
}

function harness(rows: QueuedSessionMessageRecord[], running: unknown[], sendResult: RemoteSendResult = 'started') {
  const sent: Array<{ sessionId: string; content: string; options: Record<string, unknown> }> = [];
  const restored: string[] = [];
  const cleaned: string[] = [];
  const claimed: string[] = [];
  const deps = {
    listCandidates: () => rows,
    ownerOf: async () => 'win',
    findComputer: () => WIN,
    answeringComputers: () => [WIN],
    runningSessions: async () => running as never,
    send: async (_c: unknown, sessionId: string, content: string, options: Record<string, unknown>) => {
      sent.push({ sessionId, content, options });
      return sendResult;
    },
    claim: (row: QueuedSessionMessageRecord) => { claimed.push(row.sessionId); return true; },
    restore: (row: QueuedSessionMessageRecord) => { restored.push(row.sessionId); },
    cleanup: (row: QueuedSessionMessageRecord) => { cleaned.push(row.sessionId); },
  };
  return { deps, sent, restored, cleaned, claimed };
}

test('a queued message of an idle remote session is sent there with its options', async () => {
  resetRemoteQueueBackoff();
  const h = harness([candidate(S1, 'continue on Windows')], []);
  assert.equal(await dispatchRemoteQueuedMessages(h.deps), 1);
  assert.deepEqual(h.sent, [{ sessionId: S1, content: 'continue on Windows', options: { model: 'opus', attachments: [] } }]);
  assert.deepEqual(h.cleaned, [S1]);
  assert.deepEqual(h.restored, []);
});

test('a remote session that is running a turn keeps its queued message', async () => {
  resetRemoteQueueBackoff();
  const h = harness([candidate(S1, 'a'), candidate(S2, 'b')], [
    { sessionId: S1 },
    { sessionId: S2, background: true, tasks: [{ taskType: 'local_bash' }] },
  ]);
  assert.equal(await dispatchRemoteQueuedMessages(h.deps), 1);
  assert.deepEqual(h.sent.map((row) => row.sessionId), [S2], 'only a dev server left: it goes');
  assert.deepEqual(h.claimed, [S2]);
});

test('the rule for background work matches the local one', () => {
  assert.equal(remoteQueuedTurnBlocked(undefined), false);
  assert.equal(remoteQueuedTurnBlocked({ sessionId: S1 }), true);
  assert.equal(remoteQueuedTurnBlocked({ sessionId: S1, background: true, tasks: [{ taskType: 'local_agent' }] }), true);
  assert.equal(remoteQueuedTurnBlocked({ sessionId: S1, background: true, tasks: [{ taskType: 'monitor' }] }), false);
});

test('a message the remote did not take is put back and not retried right away', async () => {
  resetRemoteQueueBackoff();
  const busy = harness([candidate(S1, 'a')], [], 'busy');
  assert.equal(await dispatchRemoteQueuedMessages(busy.deps), 0);
  assert.deepEqual(busy.restored, [S1]);

  const failed = harness([candidate(S2, 'b')], [], 'failed');
  assert.equal(await dispatchRemoteQueuedMessages(failed.deps), 0);
  assert.deepEqual(failed.restored, [S2]);
  assert.equal(await dispatchRemoteQueuedMessages(failed.deps), 0);
  assert.equal(failed.sent.length, 1, 'backed off after a refusal');
});

test('nothing is relayed when no computer answers or the owner is unknown', async () => {
  resetRemoteQueueBackoff();
  const down = harness([candidate(S1, 'a')], []);
  assert.equal(await dispatchRemoteQueuedMessages({ ...down.deps, answeringComputers: () => [] }), 0);
  const unknown = harness([candidate(S1, 'a')], []);
  assert.equal(await dispatchRemoteQueuedMessages({ ...unknown.deps, ownerOf: async () => null }), 0);
  const notUuid = harness([candidate('new-chat:/Users/x/proj', 'a')], []);
  assert.equal(await dispatchRemoteQueuedMessages(notUuid.deps), 0);
  assert.equal(down.sent.length + unknown.sent.length + notUuid.sent.length, 0);
});
