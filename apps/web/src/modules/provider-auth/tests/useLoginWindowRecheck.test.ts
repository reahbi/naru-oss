import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

import {
  isFreshLogin,
  LOGIN_STATUS_POLL_MS,
  useLoginWindowRecheck,
} from '@/modules/provider-auth/hooks/useLoginWindowRecheck';
import type { LLMProvider } from '@/shared/types';

// Every AI's login window re-checks the same way, not just Claude's: the CLIs
// differ in whether they exit after a sign-in, so the page must not wait on it.

afterEach(() => {
  vi.useRealTimers();
});

describe('isFreshLogin', () => {
  it('detects logged-out -> logged-in, account switches, and same-email re-logins via authRevision', () => {
    expect(isFreshLogin({ authenticated: false, email: null, method: null }, { authenticated: true, email: 'a@b.c', method: 'credentials_file' })).toBe(true);
    expect(isFreshLogin({ authenticated: true, email: 'a@b.c', method: 'credentials_file', authRevision: 'rev1' }, { authenticated: true, email: 'a@b.c', method: 'credentials_file', authRevision: 'rev1' })).toBe(false);
    expect(isFreshLogin({ authenticated: true, email: 'a@b.c', method: 'credentials_file', authRevision: 'rev1' }, { authenticated: true, email: 'a@b.c', method: 'credentials_file', authRevision: 'rev2' })).toBe(true);
    expect(isFreshLogin({ authenticated: true, email: 'a@b.c', method: 'credentials_file', authRevision: 'rev1' }, { authenticated: true, email: 'other@b.c', method: 'credentials_file', authRevision: 'rev1' })).toBe(true);
    expect(isFreshLogin({ authenticated: false, email: null, method: null }, { authenticated: false, email: null, method: null })).toBe(false);
  });
});

describe('useLoginWindowRecheck', () => {
  it.each<LLMProvider>(['claude', 'codex', 'gemini', 'cursor', 'opencode'])(
    're-checks %s quietly while its login window is open',
    (provider) => {
      vi.useFakeTimers();
      const check = vi.fn(async () => undefined);
      renderHook(() => useLoginWindowRecheck(provider, check));

      vi.advanceTimersByTime(LOGIN_STATUS_POLL_MS * 2);
      expect(check).toHaveBeenCalledTimes(2);
      expect(check).toHaveBeenLastCalledWith(provider, { quiet: true });
    },
  );

  it('stops when the window closes and does nothing while none is open', () => {
    vi.useFakeTimers();
    const check = vi.fn(async () => undefined);
    const { rerender } = renderHook(
      ({ provider }: { provider: LLMProvider | null }) => useLoginWindowRecheck(provider, check),
      { initialProps: { provider: 'gemini' as LLMProvider | null } },
    );
    vi.advanceTimersByTime(LOGIN_STATUS_POLL_MS);
    expect(check).toHaveBeenCalledTimes(1);

    rerender({ provider: null });
    vi.advanceTimersByTime(LOGIN_STATUS_POLL_MS * 3);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it('invokes onLoginDetected once when a fresh login completes and waits during same-account re-login', async () => {
    vi.useFakeTimers();
    let currentRevision = 'old-rev';
    const check = vi.fn(async () => ({
      authenticated: true,
      email: 'me@example.com',
      method: 'credentials_file',
      authRevision: currentRevision,
      error: null,
      loading: false,
    }));
    const onLoginDetected = vi.fn();
    renderHook(() => useLoginWindowRecheck('codex', check, {
      baseline: { authenticated: true, email: 'me@example.com', method: 'credentials_file', authRevision: 'old-rev' },
      onLoginDetected,
    }));

    await act(async () => {
      vi.advanceTimersByTime(LOGIN_STATUS_POLL_MS);
    });
    expect(onLoginDetected).not.toHaveBeenCalled();

    currentRevision = 'new-pro-rev';
    await act(async () => {
      vi.advanceTimersByTime(LOGIN_STATUS_POLL_MS);
    });
    expect(onLoginDetected).toHaveBeenCalledTimes(1);
    expect(onLoginDetected).toHaveBeenCalledWith('codex', expect.objectContaining({ authRevision: 'new-pro-rev' }));

    await act(async () => {
      vi.advanceTimersByTime(LOGIN_STATUS_POLL_MS * 2);
    });
    expect(onLoginDetected).toHaveBeenCalledTimes(1);
  });
});
