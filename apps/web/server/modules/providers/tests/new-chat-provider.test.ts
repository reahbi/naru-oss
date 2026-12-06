import assert from 'node:assert/strict';
import test from 'node:test';

import { resolveNewChatProvider } from '@/modules/providers/services/new-chat-provider.service.js';

const ready = (provider: string, installed = true, authenticated = true) => async () =>
  ({ provider, installed, authenticated, email: null, method: null }) as never;

test('a conversation naru opens by itself follows Settings › 새 대화 기본 AI when that AI is ready (provider-parity §6-4)', async () => {
  assert.equal(await resolveNewChatProvider(1, { readChoice: () => 'codex', authStatus: ready('codex') }), 'codex');
  assert.equal(await resolveNewChatProvider(1, { readChoice: () => 'gemini', authStatus: ready('gemini') }), 'gemini');
});

test('Claude when nothing is chosen, the choice is unknown, or the AI is not installed or signed in', async () => {
  let asked = 0;
  const status = async () => { asked += 1; return ready('codex')(); };
  assert.equal(await resolveNewChatProvider(1, { readChoice: () => '', authStatus: status }), 'claude');
  assert.equal(await resolveNewChatProvider(1, { readChoice: () => 'gpt', authStatus: status }), 'claude');
  assert.equal(await resolveNewChatProvider(1, { readChoice: () => 'claude', authStatus: status }), 'claude');
  assert.equal(asked, 0, 'Claude is never checked');
  assert.equal(await resolveNewChatProvider(1, { readChoice: () => 'codex', authStatus: ready('codex', false) }), 'claude');
  assert.equal(await resolveNewChatProvider(1, { readChoice: () => 'codex', authStatus: ready('codex', true, false) }), 'claude');
  assert.equal(await resolveNewChatProvider(1, { readChoice: () => 'codex', authStatus: async () => { throw new Error('boom'); } }), 'claude');
});

test('with no user given, the account owner’s choice is used', async () => {
  assert.equal(await resolveNewChatProvider(null, { firstUserId: () => 9, readChoice: (id) => (id === 9 ? 'gemini' : ''), authStatus: ready('gemini') }), 'gemini');
});
