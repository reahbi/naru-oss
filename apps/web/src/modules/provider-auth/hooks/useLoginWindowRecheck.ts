import { useEffect } from 'react';

import type { LLMProvider } from '@/shared/types';

/** How often an open login window re-checks whether the sign-in finished. */
export const LOGIN_STATUS_POLL_MS = 3000;

type QuietCheck = (provider: LLMProvider, options: { quiet: true }) => Promise<unknown>;

/**
 * naru (2026-12-08): while a provider's login window is open, re-check that
 * provider's sign-in every few seconds without the loading flash. The login
 * CLIs do not reliably exit once you are signed in (`claude /login` stays open,
 * agy and opencode keep their own screens), so waiting for the shell to end
 * left the page saying "not connected" after a successful login. Shared by
 * Settings and the first-run onboarding so every AI behaves the same.
 */
export function useLoginWindowRecheck(provider: LLMProvider | null | '', check: QuietCheck) {
  useEffect(() => {
    if (!provider) {
      return undefined;
    }
    const timer = window.setInterval(() => {
      void check(provider, { quiet: true });
    }, LOGIN_STATUS_POLL_MS);
    return () => window.clearInterval(timer);
  }, [check, provider]);
}
