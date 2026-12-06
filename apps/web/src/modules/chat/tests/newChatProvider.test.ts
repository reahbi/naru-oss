import assert from 'node:assert/strict';

import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import type { ProjectSession } from '@/shared/types';
import { resetUserPreferences } from '@/shared/userSettings';

/**
 * naru (2026-11-29): a new chat starts on the AI chosen in Settings. It used to
 * start on whatever "last provider" value was stored, which opening any chat
 * overwrote — so one look at a Gemini chat left every later new chat on Gemini.
 * A send also no longer carries the placeholder model before the screen knows
 * the real one; it used to record `default` over the Settings default.
 */

const okJson = (data: unknown) => Promise.resolve({ ok: true, json: async () => data });

let releaseCatalog: () => void = () => {};
let catalogGate: Promise<void> = Promise.resolve();

vi.mock('@/shared/api', () => ({
  api: {
    user: {
      preferences: () => okJson({ success: true, preferences: {} }),
      savePreferences: () => okJson({ success: true, preferences: {} }),
    },
    providers: {
      models: async (provider: string) => {
        await catalogGate;
        return okJson({
          success: true,
          data: {
            models: {
              OPTIONS: [{ value: `${provider}-default` }, { value: `${provider}-chosen` }],
              DEFAULT: `${provider}-chosen`,
            },
          },
        });
      },
      capabilities: () => okJson({ success: true, data: null }),
      sessionActiveModel: () => okJson({ success: true, data: { model: 'gemini-recorded', source: 'session' } }),
      setSessionActiveModel: () => okJson({ success: true, data: null }),
      setSessionActiveEffort: () => okJson({ success: true, data: null }),
    },
  },
}));

const geminiSession = { id: 'gemini-chat', __provider: 'gemini', summary: '' } as ProjectSession;

const renderProviderState = async (initial: ProjectSession | null = null) => {
  const { useChatProviderState } = await import('@/modules/chat/hooks/useChatProviderState');
  return renderHook(
    ({ session }: { session: ProjectSession | null }) =>
      useChatProviderState({ selectedSession: session, selectedProject: null }),
    { initialProps: { session: initial } },
  );
};

beforeEach(() => {
  localStorage.clear();
  resetUserPreferences();
  catalogGate = Promise.resolve();
});

afterEach(() => {
  vi.resetModules();
});

test('opening a Gemini chat does not make the next new chat start on Gemini', async () => {
  const { result, rerender } = await renderProviderState(geminiSession);
  await waitFor(() => assert.equal(result.current.provider, 'gemini'));

  rerender({ session: null });

  await waitFor(() => assert.equal(result.current.provider, 'claude'));
  // The shell and git panel read the current provider; it follows the new chat.
  const store = await import('@/shared/userSettings');
  assert.equal(store.readUserPreference('selectedProvider', null), 'claude');
});

test('a new chat starts on the AI chosen in Settings, even one that arrives after first paint', async () => {
  const { result } = await renderProviderState();
  await waitFor(() => assert.equal(result.current.provider, 'claude'));

  // The hook's own copy of the store (modules are reset between tests).
  const store = await import('@/shared/userSettings');
  act(() => store.writeUserPreference('newChatProvider', 'gemini'));

  await waitFor(() => assert.equal(result.current.provider, 'gemini'));
});

test('an AI picked on the new-chat screen stays for that chat, then the next new chat starts on Settings again', async () => {
  const { result, rerender } = await renderProviderState();
  await waitFor(() => assert.equal(result.current.provider, 'claude'));

  act(() => result.current.setProvider('gemini'));
  // A Settings change arriving from another screen must not undo the pick.
  const store = await import('@/shared/userSettings');
  act(() => store.writeUserPreference('newChatProvider', 'codex'));
  assert.equal(result.current.provider, 'gemini');

  rerender({ session: geminiSession });
  rerender({ session: null });

  await waitFor(() => assert.equal(result.current.provider, 'codex'));
});

test('a send carries no model until the Settings default has loaded', async () => {
  catalogGate = new Promise((resolve) => { releaseCatalog = resolve; });
  const { result } = await renderProviderState();

  assert.equal(result.current.sendProviderModel, undefined);

  await act(async () => { releaseCatalog(); });
  await waitFor(() => assert.equal(result.current.sendProviderModel, 'claude-chosen'));
});

test('an open chat sends no model until its recorded model is known', async () => {
  const { result } = await renderProviderState(geminiSession);

  await waitFor(() => assert.equal(result.current.sendProviderModel, 'gemini-recorded'));
});
