import assert from 'node:assert/strict';
import test from 'node:test';

import { ComputerStatusPoller } from '../status.js';

test('ComputerStatusPoller skips redundant onUpdate when status is unchanged and wakes when shouldAlwaysNotify is true', async () => {
  const calls = [];
  let running = 1;
  const fetchJson = async (url) => {
    calls.push(String(url));
    return { pendingApprovals: 0, runningSessions: running };
  };

  const updates = [];
  let forceNotify = false;
  const poller = new ComputerStatusPoller({
    getHosts: () => [{ id: 'local', url: 'http://127.0.0.1:3001' }],
    getToken: async () => 'tok-1',
    fetchJson,
    shouldAlwaysNotify: () => forceNotify,
    onUpdate: (snapshot) => updates.push(snapshot),
  });

  await poller.pollAll();
  // Direct status call without pre-calling /health when a token is available.
  assert.deepEqual(calls, ['http://127.0.0.1:3001/api/computer/status?scope=local']);
  assert.equal(updates.length, 1);
  assert.deepEqual(updates[0], { local: { online: true, pendingApprovals: 0, runningSessions: 1 } });

  // Unchanged state produces zero redundant onUpdate pushes.
  await poller.pollAll();
  assert.equal(updates.length, 1);

  // Failed-load recovery guard still triggers onUpdate even if snapshot matches.
  forceNotify = true;
  await poller.pollAll();
  assert.equal(updates.length, 2);

  // Real state change triggers onUpdate.
  forceNotify = false;
  running = 2;
  await poller.pollAll();
  assert.equal(updates.length, 3);
  assert.equal(updates[2].local.runningSessions, 2);
});
