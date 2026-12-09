import { describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

import { useProviderAuthStatus } from '@/modules/provider-auth/hooks/useProviderAuthStatus';

// A quiet check (login window polling, coming back to the window) must not
// blink the row into "loading" and must not throw away a known status when the
// check itself fails — only a real answer from the server replaces it.

let respond: () => Promise<Response>;

vi.mock('@/shared/api', () => ({
  api: {
    providers: {
      authStatus: () => respond(),
    },
  },
}));

const answer = (data: Record<string, unknown>) => async () => new Response(
  JSON.stringify({ success: true, data }),
  { status: 200, headers: { 'Content-Type': 'application/json' } },
);

describe('useProviderAuthStatus quiet checks', () => {
  it('picks up a finished login without a loading state', async () => {
    const { result } = renderHook(() => useProviderAuthStatus({ initialLoading: false }));
    respond = answer({ authenticated: true, email: 'a@b.c', method: 'credentials_file' });

    let pending: Promise<unknown> | undefined;
    act(() => {
      pending = result.current.checkProviderAuthStatus('claude', { quiet: true });
    });
    expect(result.current.providerAuthStatus.claude.loading).toBe(false);

    await act(async () => {
      await pending;
    });
    expect(result.current.providerAuthStatus.claude.authenticated).toBe(true);
  });

  it('keeps the last status when a quiet check fails', async () => {
    const { result } = renderHook(() => useProviderAuthStatus({ initialLoading: false }));
    respond = answer({ authenticated: true, email: 'a@b.c', method: 'credentials_file' });
    await act(async () => {
      await result.current.checkProviderAuthStatus('claude');
    });

    respond = async () => { throw new Error('offline'); };
    await act(async () => {
      await result.current.checkProviderAuthStatus('claude', { quiet: true });
    });
    expect(result.current.providerAuthStatus.claude.authenticated).toBe(true);

    respond = async () => new Response('nope', { status: 502 });
    await act(async () => {
      await result.current.checkProviderAuthStatus('claude', { quiet: true });
    });
    expect(result.current.providerAuthStatus.claude.authenticated).toBe(true);
  });
});
