import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

import { isAuxBenched, noteAuxFailure, noteAuxSuccess, orderAuxProviders, readPreferredAuxAi, resetAuxHealth } from '@/modules/providers/services/aux-health.js';

beforeEach(() => resetAuxHealth());

const all = new Set(['claude', 'gemini', 'codex']);
const never = () => false;

test('auto follows the new-chat default AI, then Claude → Gemini → Codex among the ready ones', () => {
  assert.deepEqual(orderAuxProviders({ mode: 'auto', ready: all, preferred: 'gemini', benched: never }), ['gemini', 'claude', 'codex']);
  assert.deepEqual(orderAuxProviders({ mode: 'auto', ready: all, preferred: 'codex', benched: never }), ['codex', 'claude', 'gemini']);
  assert.deepEqual(orderAuxProviders({ mode: 'auto', ready: all, preferred: null, benched: never }), ['claude', 'gemini', 'codex']);
  // The default AI is not signed in here: the next ready one.
  assert.deepEqual(orderAuxProviders({ mode: 'auto', ready: new Set(['codex']), preferred: 'gemini', benched: never }), ['codex']);
  // Cursor as the default is not a helper AI: the usual order.
  assert.equal(orderAuxProviders({ mode: 'auto', ready: all, preferred: 'cursor', benched: never })[0], 'claude');
  // Nothing ready: Claude, as before (its run then says why).
  assert.deepEqual(orderAuxProviders({ mode: 'auto', ready: new Set(), preferred: null, benched: never }), ['claude']);
});

test('a chosen AI stays first unless set aside; a set-aside AI goes last, not away', () => {
  assert.equal(orderAuxProviders({ mode: 'gemini', ready: new Set(['claude']), benched: never })[0], 'gemini');
  const benchClaude = (p: string) => p === 'claude';
  assert.deepEqual(orderAuxProviders({ mode: 'auto', ready: all, preferred: 'claude', benched: benchClaude }), ['gemini', 'codex', 'claude']);
  assert.deepEqual(orderAuxProviders({ mode: 'claude', ready: all, benched: benchClaude }), ['gemini', 'codex', 'claude']);
  // Only the set-aside one is ready: still try it.
  assert.deepEqual(orderAuxProviders({ mode: 'auto', ready: new Set(['claude']), benched: benchClaude }), ['claude']);
});

test('a plan or limit error sets an AI aside at once; other errors after two in a row; a success clears it', () => {
  const t = 1_000_000;
  noteAuxFailure('claude', new Error('Claude AI usage limit reached|1797600000'), t);
  assert.equal(isAuxBenched('claude', t + 1), true);
  assert.equal(isAuxBenched('claude', t + 31 * 60_000), false);

  noteAuxFailure('gemini', new Error('socket hang up'), t);
  assert.equal(isAuxBenched('gemini', t + 1), false);
  noteAuxFailure('gemini', new Error('socket hang up'), t + 5);
  assert.equal(isAuxBenched('gemini', t + 10), true);
  noteAuxSuccess('gemini');
  assert.equal(isAuxBenched('gemini', t + 10), false);

  noteAuxFailure('codex', new Error("The 'gpt-6.1-sol' model is not supported when using Codex with a ChatGPT account."), t);
  assert.equal(isAuxBenched('codex', t + 1), true);
  // Claude's SDK notice for a broken sign-in.
  noteAuxFailure('gemini', new Error('summary call failed: Invalid API key · Fix external API key'), t);
  assert.equal(isAuxBenched('gemini', t + 1), true);
  // Unknown names are ignored.
  noteAuxFailure('cursor', new Error('quota'), t);
  assert.equal(isAuxBenched('cursor', t + 1), false);
});

test('the preferred AI is read from the owner setting, and only a helper AI counts', () => {
  assert.equal(readPreferredAuxAi(() => 'codex'), 'codex');
  assert.equal(readPreferredAuxAi(() => 'cursor'), null);
  assert.equal(readPreferredAuxAi(() => { throw new Error('no db'); }), null);
});
