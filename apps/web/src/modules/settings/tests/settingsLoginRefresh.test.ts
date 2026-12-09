import assert from 'node:assert/strict';

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

/**
 * `claude /login` keeps running after a successful sign-in, so the login
 * window's shell never exits and the old "check when the command ends" path
 * never fired. Settings then kept saying "not connected" until it was reopened
 * (2026-12-08, Oracle reinstall). These pin the replacement: the open window
 * re-checks on its own, closing it re-checks, and so does coming back to the
 * window after logging in somewhere else.
 */

const checkProviderAuthStatus = vi.fn(async () => ({ authenticated: true }));
const refreshProviderAuthStatuses = vi.fn(async () => undefined);

vi.mock('@/shared/api', () => {
  const ok = async () => new Response('{}', {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
  return {
    api: {
      settings: {
        notificationPreferences: () => Promise.resolve({ ok: false }),
        saveNotificationPreferences: () => Promise.resolve({ ok: true, json: async () => ({}) }),
      },
      user: {
        preferences: async () => new Response(JSON.stringify({ preferences: {} }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
        savePreferences: ok,
        drafts: ok,
        saveDraft: ok,
        deleteDraft: ok,
      },
    },
  };
});

vi.mock('@/shared/context/ThemeContext', () => {
  const theme = { isDarkMode: false, toggleDarkMode: () => undefined };
  return { useTheme: () => theme };
});

vi.mock('@/modules/provider-auth', async () => {
  const authStatus = {
    providerAuthStatus: {},
    checkProviderAuthStatus,
    refreshProviderAuthStatuses,
  };
  const { useLoginWindowRecheck } = await import('@/modules/provider-auth/hooks/useLoginWindowRecheck');
  return { useProviderAuthStatus: () => authStatus, useLoginWindowRecheck };
});

const renderSettings = async () => {
  const { useSettingsController } = await import('@/modules/settings/hooks/useSettingsController');
  return renderHook(() => useSettingsController({ isOpen: true, initialTab: 'agents' }));
};

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  checkProviderAuthStatus.mockClear();
  refreshProviderAuthStatuses.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

test('an open login window re-checks the sign-in on its own, quietly', async () => {
  const { result } = await renderSettings();
  vi.useFakeTimers();

  act(() => result.current.openLoginForProvider('claude'));
  assert.equal(checkProviderAuthStatus.mock.calls.length, 0);

  await act(async () => {
    vi.advanceTimersByTime(3000);
  });
  assert.deepEqual(checkProviderAuthStatus.mock.calls.at(-1), ['claude', { quiet: true }]);

  act(() => result.current.closeLoginModal());
  const afterClose = checkProviderAuthStatus.mock.calls.length;
  await act(async () => {
    vi.advanceTimersByTime(9000);
  });
  assert.equal(checkProviderAuthStatus.mock.calls.length, afterClose, 'polling stops once the window closes');
});

test('closing the login window with X re-checks that provider', async () => {
  const { result } = await renderSettings();

  act(() => result.current.openLoginForProvider('codex'));
  act(() => result.current.closeLoginModal());

  assert.equal(result.current.showLoginModal, false);
  assert.deepEqual(checkProviderAuthStatus.mock.calls.at(-1), ['codex', { quiet: true }]);
});

test('coming back to the window re-checks every provider quietly', async () => {
  await renderSettings();
  refreshProviderAuthStatuses.mockClear();

  act(() => {
    window.dispatchEvent(new Event('focus'));
  });

  assert.deepEqual(refreshProviderAuthStatuses.mock.calls.at(-1), [undefined, { quiet: true }]);
});
