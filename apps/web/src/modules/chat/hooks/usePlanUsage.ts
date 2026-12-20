import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { authenticatedFetch } from '@/shared/api';
import type { LLMProvider } from '@/shared/types';
import {
  PROVIDER_ACCOUNTS_CHANGED_EVENT,
  type ProviderAccountPoolView,
  type ProviderAccountsChangedDetail,
} from '@/modules/provider-auth/hooks/useProviderAccounts';

export type PlanUsageWindow = { usedPct: number; resetsAt: string | null };
export type PlanUsage = {
  fiveHour: PlanUsageWindow | null;
  weekly: PlanUsageWindow | null;
  models: Array<PlanUsageWindow & { name: string }>;
  fetchedAt: string;
  modelWindow?: 'weekly' | 'daily';
  planLabel?: string | null;
  planTier?: string | null;
  isPaid?: boolean | null;
};

export type OverviewProviderId = 'claude' | 'gemini' | 'codex';
export type OverviewRefreshTarget = OverviewProviderId | 'gateway';

export type GatewayPlanUsageAccount = {
  id: string;
  email: string | null;
  plan: string | null;
  used: number;
  limit: number | null;
  remaining: number | null;
  leftPct: number | null;
  resetsAt: string | null;
  state: 'ok' | 'resting';
  detail: string | null;
};

export type GatewayPlanUsage = {
  name: string;
  modelPrefix: string;
  planLabel: string | null;
  used: number;
  limit: number | null;
  remaining: number | null;
  leftPct: number | null;
  resetsAt: string | null;
  accounts: GatewayPlanUsageAccount[];
  fetchedAt: string;
};

export type ProviderPlanOverviewItem = {
  provider: OverviewProviderId;
  displayName: string;
  installed: boolean;
  authenticated: boolean;
  activePaid: boolean;
  planTier: string | null;
  planLabel: string | null;
  available: boolean;
  usage: PlanUsage | null;
  status: 'ready' | 'needs_refresh' | 'unavailable';
  accountPool?: ProviderAccountPoolView | null;
};

export type PlanUsageOverviewResponse = {
  providers: ProviderPlanOverviewItem[];
  gateway?: GatewayPlanUsage | null;
  fetchedAt: string;
};

const POLL_MS = 5 * 60_000;
/** The server reads the numbers from the turn's process right after its `result`. */
const AFTER_TURN_MS = 2_000;

/**
 * naru: how much of the Claude / Gemini / Codex plan the computer running this
 * session has left (GET /api/plan-usage). Kept for single-provider callers.
 */
export function usePlanUsage({
  enabled,
  provider = 'claude',
  sessionId,
  projectPath,
  isProcessing,
}: {
  enabled: boolean;
  provider?: OverviewProviderId;
  sessionId: string | null | undefined;
  projectPath: string | null | undefined;
  isProcessing: boolean;
}): PlanUsage | null {
  const [entry, setEntry] = useState<{ provider: OverviewProviderId; usage: PlanUsage | null }>({
    provider,
    usage: null,
  });
  const [turnsDone, setTurnsDone] = useState(0);
  const wasProcessing = useRef(isProcessing);
  const lastFetchedTurn = useRef(0);

  useEffect(() => {
    if (wasProcessing.current && !isProcessing) {
      const timer = window.setTimeout(() => setTurnsDone((count) => count + 1), AFTER_TURN_MS);
      wasProcessing.current = isProcessing;
      return () => window.clearTimeout(timer);
    }
    wasProcessing.current = isProcessing;
    return undefined;
  }, [isProcessing]);

  const params = new URLSearchParams();
  if (provider && provider !== 'claude') {
    params.set('provider', provider);
  }
  if (sessionId) {
    params.set('sessionId', sessionId);
  } else if (projectPath) {
    params.set('projectPath', projectPath);
  }
  const queryString = params.toString();

  useEffect(() => {
    if (!enabled) {
      return undefined;
    }
    let cancelled = false;
    const isAfterTurn = turnsDone > lastFetchedTurn.current;
    lastFetchedTurn.current = turnsDone;

    const load = async (afterTurn = false) => {
      try {
        const requestParams = new URLSearchParams(queryString);
        if (afterTurn) {
          requestParams.set('afterTurn', '1');
        }
        const suffix = requestParams.toString();
        const response = await authenticatedFetch(`/api/plan-usage${suffix ? `?${suffix}` : ''}`);
        if (!response.ok) return;
        const body = (await response.json()) as { available?: boolean; usage?: PlanUsage | null };
        if (!cancelled) {
          setEntry({ provider, usage: body.available && body.usage ? body.usage : null });
        }
      } catch {
        // offline or server restarting: keep the last reading
      }
    };
    void load(isAfterTurn);

    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load(false);
    }, POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void load(false);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [enabled, provider, queryString, turnsDone]);

  return enabled && entry.provider === provider ? entry.usage : null;
}

export type PlanUsageOverviewState = {
  providers: ProviderPlanOverviewItem[];
  activePaidProviders: ProviderPlanOverviewItem[];
  currentUsage: PlanUsage | null;
  gatewayUsage: GatewayPlanUsage | null;
  fetchedAt: string | null;
  isLoading: boolean;
  refreshingProvider: 'all' | OverviewRefreshTarget | null;
  refresh: (targetProvider?: OverviewRefreshTarget) => Promise<void>;
};

/**
 * naru: unified multi-AI plan usage overview (GET /api/plan-usage/overview) for
 * the new-session dashboard strip and the composer usage ring popover.
 * `sessionId`/`projectPath` steer the Mac hub to the owning computer.
 */
export function usePlanUsageOverview({
  enabled,
  activeProvider,
  sessionId,
  projectPath,
  isProcessing,
}: {
  enabled: boolean;
  activeProvider: LLMProvider;
  sessionId: string | null | undefined;
  projectPath: string | null | undefined;
  isProcessing: boolean;
}): PlanUsageOverviewState {
  const [data, setData] = useState<PlanUsageOverviewResponse | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [refreshingProvider, setRefreshingProvider] = useState<'all' | OverviewRefreshTarget | null>(null);
  const [turnsDone, setTurnsDone] = useState(0);
  const wasProcessing = useRef(isProcessing);
  const lastFetchedTurn = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (wasProcessing.current && !isProcessing) {
      const timer = window.setTimeout(() => setTurnsDone((count) => count + 1), AFTER_TURN_MS);
      wasProcessing.current = isProcessing;
      return () => window.clearTimeout(timer);
    }
    wasProcessing.current = isProcessing;
    return undefined;
  }, [isProcessing]);

  const baseParams = useMemo(() => {
    const params = new URLSearchParams();
    if (sessionId) {
      params.set('sessionId', sessionId);
    } else if (projectPath) {
      params.set('projectPath', projectPath);
    }
    return params.toString();
  }, [sessionId, projectPath]);

  const fetchOverview = useCallback(async ({
    afterTurn = false,
    manualRefresh = false,
    waitForInFlight = false,
    targetProvider,
  }: {
    afterTurn?: boolean;
    manualRefresh?: boolean;
    waitForInFlight?: boolean;
    targetProvider?: OverviewRefreshTarget;
  } = {}) => {
    const params = new URLSearchParams(baseParams);
    if (afterTurn) {
      params.set('afterTurn', '1');
    }
    if (waitForInFlight) {
      params.set('wait', '1');
    }
    if (manualRefresh) {
      params.set('refresh', '1');
      if (targetProvider) {
        params.set('provider', targetProvider);
      }
    }
    const suffix = params.toString();
    const response = await authenticatedFetch(`/api/plan-usage/overview${suffix ? `?${suffix}` : ''}`);
    if (!response.ok) return null;
    const body = (await response.json()) as Partial<PlanUsageOverviewResponse>;
    if (!Array.isArray(body.providers)) return null;
    return {
      providers: body.providers,
      gateway: body.gateway ?? null,
      fetchedAt: typeof body.fetchedAt === 'string' ? body.fetchedAt : new Date().toISOString(),
    };
  }, [baseParams]);

  useEffect(() => {
    if (!enabled) {
      return undefined;
    }
    let cancelled = false;
    const isAfterTurn = turnsDone > lastFetchedTurn.current;
    lastFetchedTurn.current = turnsDone;

    const load = async (options: { afterTurn?: boolean; waitForInFlight?: boolean } = {}) => {
      if (!data) setIsLoading(true);
      try {
        const next = await fetchOverview(options);
        if (!cancelled && next) {
          setData(next);
        }
      } catch {
        // offline or server restarting: keep the last reading
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    };

    void load({ afterTurn: isAfterTurn });

    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void load();
      }
    }, POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void load();
      }
    };
    const onAccountsChanged = (event: Event) => {
      const detail = (event as CustomEvent<ProviderAccountsChangedDetail | undefined>).detail;
      // First update the screen immediately with the newly active account and its last reading,
      // then follow up once the server's post-switch background probe finishes.
      void load().then(() => {
        if (!cancelled && detail?.switched) {
          return load({ waitForInFlight: true });
        }
        return undefined;
      });
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener(PROVIDER_ACCOUNTS_CHANGED_EVENT, onAccountsChanged);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener(PROVIDER_ACCOUNTS_CHANGED_EVENT, onAccountsChanged);
    };
  }, [enabled, fetchOverview, turnsDone]);

  const refresh = useCallback(async (targetProvider?: OverviewRefreshTarget) => {
    if (!enabled) return;
    setRefreshingProvider(targetProvider ?? 'all');
    try {
      const next = await fetchOverview({ manualRefresh: true, targetProvider });
      if (mountedRef.current && next) {
        setData(next);
      }
    } catch {
      // keep last reading on network failure
    } finally {
      if (mountedRef.current) {
        setRefreshingProvider(null);
      }
    }
  }, [enabled, fetchOverview]);

  const providers = useMemo(() => (enabled && data ? data.providers : []), [enabled, data]);
  const activePaidProviders = useMemo(
    () => providers.filter((item) => item.activePaid),
    [providers],
  );
  const currentUsage = useMemo(() => {
    const match = providers.find((item) => item.provider === activeProvider);
    return match?.available && match.usage ? match.usage : null;
  }, [providers, activeProvider]);
  const gatewayUsage = useMemo(() => (enabled && data?.gateway ? data.gateway : null), [enabled, data]);

  return {
    providers,
    activePaidProviders,
    currentUsage,
    gatewayUsage,
    fetchedAt: enabled ? data?.fetchedAt ?? null : null,
    isLoading: enabled && isLoading,
    refreshingProvider,
    refresh,
  };
}
