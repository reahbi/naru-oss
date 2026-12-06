import assert from 'node:assert/strict';

import { test } from 'vitest';

import { isUpdating, needsUpdate, type NaruComputerVersion } from '@/shared/hooks/useNaruUpdateStatus';

const computer = (patch: Partial<NaruComputerVersion> = {}, version: Partial<NonNullable<NaruComputerVersion['version']>> = {}): NaruComputerVersion => ({
  id: 'c', name: 'Mac', isLocal: true, reachable: true, supported: true, behind: 0, ahead: 0,
  version: { commit: 'a'.repeat(40), date: '', subject: '', runningCommit: 'a'.repeat(40), restartNeeded: false, dirty: false, update: null, ...version },
  ...patch,
});

test('a computer needs an update when commits are missing or the server has not restarted into the code on disk', () => {
  assert.equal(needsUpdate(computer()), false);
  assert.equal(needsUpdate(computer({ behind: 3 })), true);
  assert.equal(needsUpdate(computer({}, { restartNeeded: true })), true);
});

test('no update button while it updates, when it is ahead of origin, unreachable or too old to update itself', () => {
  assert.equal(needsUpdate(computer({ behind: 3 }, { update: { state: 'running', step: 'build' } })), false);
  assert.equal(isUpdating(computer({}, { update: { state: 'restarting' } })), true);
  assert.equal(needsUpdate(computer({ behind: 3 }, { update: { state: 'failed', error: 'x' } })), true, 'a failed run can be retried');
  assert.equal(needsUpdate(computer({ behind: 3, ahead: 1 })), false);
  assert.equal(needsUpdate(computer({ behind: 0, ahead: 1 }, { restartNeeded: true })), true, 'a clone ahead of origin can still restart into its own commits');
  assert.equal(needsUpdate(computer({ behind: 3, reachable: false })), false);
  assert.equal(needsUpdate(computer({ behind: 3, pending: true })), false);
  assert.equal(needsUpdate(computer({ behind: null, supported: false, version: null })), false);
});
