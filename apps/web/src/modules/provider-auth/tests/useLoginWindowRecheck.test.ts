import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';

import { LOGIN_STATUS_POLL_MS, useLoginWindowRecheck } from '@/modules/provider-auth/hooks/useLoginWindowRecheck';
import type { LLMProvider } from '@/shared/types';

// Every AI's login window re-checks the same way, not just Claude's: the CLIs
// differ in whether they exit after a sign-in, so the page must not wait on it.

afterEach(() => {
  vi.useRealTimers();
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
});
