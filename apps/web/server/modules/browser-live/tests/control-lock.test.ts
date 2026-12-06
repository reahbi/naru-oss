import assert from 'node:assert/strict';
import test from 'node:test';

import { ControlLock } from '@/modules/browser-live/control-lock.js';

// naru (M13 §6.5, M17 side-view.md §5.1): who may drive a live tab.

test('while Claude works, a plain viewer may not take the tab', () => {
  const lock = new ControlLock();
  assert.deepEqual(lock.take('v1', { agentBusy: true, handoffWaiting: false }), { ok: false, code: 'agent_busy' });
  assert.equal(lock.holder, null);
});

test("while Claude works, the session's side view may take its own tab and type into it", () => {
  const lock = new ControlLock();
  const context = { agentBusy: true, handoffWaiting: false, pausesAgent: true };
  assert.deepEqual(lock.take('v1', context), { ok: true, previous: null });
  assert.equal(lock.canInput('v1', context), true);
  assert.equal(lock.canInput('v2', context), false);
  assert.deepEqual(lock.state(true), { holder: 'user', by: 'v1' });
  assert.equal(lock.cede('v1'), true);
  assert.deepEqual(lock.state(true), { holder: 'agent', by: null });
});
