import { useEffect, useRef } from 'react';

import type { LLMProvider, ProviderAuthStatus } from '@/shared/types';

/** How often an open login window re-checks whether the sign-in finished. */
export const LOGIN_STATUS_POLL_MS = 3000;

type QuietCheck = (provider: LLMProvider, options: { quiet: true }) => Promise<unknown>;

export type LoginBaseline = {
  authenticated: boolean;
  email: string | null;
  method: string | null;
  authRevision?: string;
};

export function snapshotLoginBaseline(status?: Partial<ProviderAuthStatus> | null): LoginBaseline {
  return {
    authenticated: Boolean(status?.authenticated),
    email: status?.email ?? null,
    method: status?.method ?? null,
    ...(status?.authRevision ? { authRevision: status.authRevision } : {}),
  };
}

/**
 * True when `next` represents a newly completed login relative to the state
 * captured when the login window opened:
 * - transitioned from logged-out to logged-in, OR
 * - switched to a different account/method, OR
 * - credentials changed (`authRevision` differs, e.g. same email re-logged in
 *   after upgrading from ChatGPT Free to Pro).
 */
export function isFreshLogin(
  baseline: LoginBaseline | null | undefined,
  next: Partial<ProviderAuthStatus> | null | undefined,
): boolean {
  if (!next?.authenticated) {
    return false;
  }
  if (!baseline || !baseline.authenticated) {
    return true;
  }
  if (next.email !== baseline.email || next.method !== baseline.method) {
    return true;
  }
  if (next.authRevision && next.authRevision !== baseline.authRevision) {
    return true;
  }
  return false;
}

type UseLoginWindowRecheckOptions = {
  baseline?: LoginBaseline | null;
  onLoginDetected?: (provider: LLMProvider, status: ProviderAuthStatus) => void;
};

/**
 * naru (2026-12-08): while a provider's login window is open, re-check that
 * provider's sign-in every few seconds without the loading flash. The login
 * CLIs do not reliably exit once you are signed in (`claude /login` stays open,
 * agy and opencode keep their own screens), so waiting for the shell to end
 * left the page saying "not connected" after a successful login. When
 * `onLoginDetected` is supplied, a newly completed login also closes the modal
 * automatically instead of leaving an idle CLI terminal open.
 */
export function useLoginWindowRecheck(
  provider: LLMProvider | null | '',
  check: QuietCheck,
  options?: UseLoginWindowRecheckOptions,
) {
  const baselineRef = useRef<LoginBaseline | null | undefined>(options?.baseline);
  baselineRef.current = options?.baseline;
  const onLoginDetectedRef = useRef(options?.onLoginDetected);
  onLoginDetectedRef.current = options?.onLoginDetected;

  useEffect(() => {
    if (!provider) {
      return undefined;
    }
    let cancelled = false;
    let detected = false;
    const timer = window.setInterval(() => {
      void (async () => {
        const result = await check(provider, { quiet: true });
        if (cancelled || detected || !onLoginDetectedRef.current || !result || typeof result !== 'object') {
          return;
        }
        const status = result as ProviderAuthStatus;
        if (isFreshLogin(baselineRef.current, status)) {
          detected = true;
          onLoginDetectedRef.current(provider, status);
        }
      })();
    }, LOGIN_STATUS_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [check, provider]);
}
