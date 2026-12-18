import assert from 'node:assert/strict';
import test from 'node:test';

import { resolveNewChatProvider } from '@/modules/providers/services/new-chat-provider.service.js';

const ready = (provider: string, installed = true, authenticated = true) => async () =>
  ({ provider, installed, authenticated, email: null, method: null }) as never;

test('a conversation naru opens by itself follows Settings › 새 대화 기본 AI when that AI is ready (provider-parity §6-4)', async () => {
  assert.equal(await resolveNewChatProvider(1, { readChoice: () => 'codex', authStatus: ready('codex') }), 'codex');
  assert.equal(await resolveNewChatProvider(1, { readChoice: () => 'gemini', authStatus: ready('gemini') }), 'gemini');
});

test('Claude when nothing is chosen or the choice is unknown, and Claude is ready', async () => {
  const status = (p: string) => ready(p)();
  for (const choice of ['', 'gpt', 'claude']) {
    assert.equal(await resolveNewChatProvider(1, { readChoice: () => choice, authStatus: (p) => status(p) }), 'claude');
  }
});

test('the chosen AI not ready: the first ready of Claude → Codex → Gemini (codex-parity G11)', async () => {
  const only = (ok: string) => async (p: string) => ready(p, true, p === ok)();
  assert.equal(await resolveNewChatProvider(1, { readChoice: () => 'codex', authStatus: only('claude') }), 'claude');
  assert.equal(await resolveNewChatProvider(1, { readChoice: () => 'gemini', authStatus: only('codex') }), 'codex');
  assert.equal(await resolveNewChatProvider(1, { readChoice: () => 'claude', authStatus: only('codex') }), 'codex');
  assert.equal(await resolveNewChatProvider(1, { readChoice: () => '', authStatus: only('gemini') }), 'gemini');
  assert.equal(await resolveNewChatProvider(1, { readChoice: () => 'codex', authStatus: async (p) => (p === 'codex' ? ready(p, false)() : ready(p)()) }), 'claude');
});

test('Claude stays when its status throws or nothing is ready', async () => {
  assert.equal(await resolveNewChatProvider(1, { readChoice: () => 'claude', authStatus: async () => { throw new Error('boom'); } }), 'claude');
  assert.equal(await resolveNewChatProvider(1, { readChoice: () => 'codex', authStatus: async (p) => ready(p, false)() }), 'claude');
});

test('with no user given, the account owner’s choice is used', async () => {
  assert.equal(await resolveNewChatProvider(null, { firstUserId: () => 9, readChoice: (id) => (id === 9 ? 'gemini' : ''), authStatus: ready('gemini') }), 'gemini');
});
