import { useCallback, useRef, useState } from 'react';

import { api } from '@/shared/api';
import { notifyProviderModelsChanged } from '@/shared/constants';
import type {
  LLMProvider,
  ProviderAuthStatus,
  ProviderAuthStatusMap,
  ProviderAuthSubscriptionOverride,
} from '@/shared/types';

const CLI_PROVIDERS: LLMProvider[] = ['claude', 'cursor', 'codex', 'opencode', 'gemini'];

const createInitialProviderAuthStatusMap = (loading = true): ProviderAuthStatusMap => ({
  claude: { authenticated: false, email: null, method: null, error: null, loading },
  cursor: { authenticated: false, email: null, method: null, error: null, loading },
  codex: { authenticated: false, email: null, method: null, error: null, loading },
  opencode: { authenticated: false, email: null, method: null, error: null, loading },
  gemini: { authenticated: false, email: null, method: null, error: null, loading },
});

type ProviderAuthStatusPayload = {
  installed?: boolean;
  authenticated?: boolean;
  email?: string | null;
  method?: string | null;
  error?: string | null;
  authRevision?: string | null;
  subscriptionOverride?: ProviderAuthSubscriptionOverride | null;
};

type ProviderAuthStatusApiResponse = {
  success: boolean;
  data: ProviderAuthStatusPayload;
};

const FALLBACK_STATUS_ERROR = 'Failed to check authentication status';
const FALLBACK_UNKNOWN_ERROR = 'Unknown error';

const toErrorMessage = (error: unknown): string => (
  error instanceof Error ? error.message : FALLBACK_UNKNOWN_ERROR
);

const toProviderAuthStatus = (
  payload: ProviderAuthStatusPayload,
  fallbackError: string | null = null,
): ProviderAuthStatus => ({
  ...(typeof payload.installed === 'boolean' ? { installed: payload.installed } : {}),
  authenticated: Boolean(payload.authenticated),
  email: payload.email ?? null,
  method: payload.method ?? null,
  error: payload.error ?? fallbackError,
  loading: false,
  ...(payload.authRevision ? { authRevision: payload.authRevision } : {}),
  // Only the Claude provider ever sends this, and only while a key is bypassing
  // a valid subscription login; keep the key absent otherwise so the shape
  // matches the initial/error statuses above.
  ...(payload.subscriptionOverride ? { subscriptionOverride: payload.subscriptionOverride } : {}),
});

type UseProviderAuthStatusOptions = {
  initialLoading?: boolean;
};

/**
 * naru (2026-12-08): `quiet` re-checks without the loading flash and keeps the
 * last known status when the check itself fails. Used while a login window is
 * open and when the user comes back to the window, so a finished login shows up
 * on its own without the rows blinking every few seconds.
 */
type CheckProviderAuthOptions = {
  quiet?: boolean;
};

export function useProviderAuthStatus(
  { initialLoading = true }: UseProviderAuthStatusOptions = {},
) {
  const [providerAuthStatus, setProviderAuthStatus] = useState<ProviderAuthStatusMap>(() => (
    createInitialProviderAuthStatusMap(initialLoading)
  ));
  const lastSettledSignatureRef = useRef<Partial<Record<LLMProvider, string>>>({});

  const setProviderLoading = useCallback((provider: LLMProvider) => {
    setProviderAuthStatus((previous) => ({
      ...previous,
      [provider]: {
        ...previous[provider],
        loading: true,
        error: null,
      },
    }));
  }, []);

  const setProviderStatus = useCallback((provider: LLMProvider, status: ProviderAuthStatus) => {
    setProviderAuthStatus((previous) => ({
      ...previous,
      [provider]: status,
    }));
  }, []);

  const checkProviderAuthStatus = useCallback(async (
    provider: LLMProvider,
    { quiet = false }: CheckProviderAuthOptions = {},
  ): Promise<ProviderAuthStatus> => {
    if (!quiet) {
      setProviderLoading(provider);
    }

    try {
      const response = await api.providers.authStatus(provider);

      if (!response.ok) {
        if (quiet) {
          return { authenticated: false, email: null, method: null, loading: false, error: FALLBACK_STATUS_ERROR };
        }

        const status: ProviderAuthStatus = {
          authenticated: false,
          email: null,
          method: null,
          loading: false,
          error: FALLBACK_STATUS_ERROR,
        };
        setProviderStatus(provider, status);
        return status;
      }

      const payload = (await response.json()) as ProviderAuthStatusApiResponse;
      const status = toProviderAuthStatus(payload.data);
      const nextSignature = `${status.authenticated}|${status.email ?? ''}|${status.method ?? ''}|${status.authRevision ?? ''}`;
      const prevSignature = lastSettledSignatureRef.current[provider];
      lastSettledSignatureRef.current[provider] = nextSignature;
      setProviderStatus(provider, status);
      if (prevSignature !== undefined && prevSignature !== nextSignature) {
        notifyProviderModelsChanged(provider);
      }
      return status;
    } catch (caughtError) {
      if (quiet) {
        return { authenticated: false, email: null, method: null, loading: false, error: toErrorMessage(caughtError) };
      }
      console.error(`Error checking ${provider} auth status:`, caughtError);
      const status: ProviderAuthStatus = {
        authenticated: false,
        email: null,
        method: null,
        loading: false,
        error: toErrorMessage(caughtError),
      };
      setProviderStatus(provider, status);
      return status;
    }
  }, [setProviderLoading, setProviderStatus]);

  const refreshProviderAuthStatuses = useCallback(async (
    providers: LLMProvider[] = CLI_PROVIDERS,
    options: CheckProviderAuthOptions = {},
  ) => {
    await Promise.all(providers.map((provider) => checkProviderAuthStatus(provider, options)));
  }, [checkProviderAuthStatus]);

  return {
    providerAuthStatus,
    checkProviderAuthStatus,
    refreshProviderAuthStatuses,
  };
}
