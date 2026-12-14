import { useCallback, useEffect, useState } from 'react';

import i18n from '@/modules/i18n/config';
import { authenticatedFetch } from '@/shared/api';
import type { PlanUsage } from '@/modules/chat/hooks/usePlanUsage';

const ts = (key: string, options?: Record<string, unknown>) => i18n.t(key, { ns: 'settings', ...options });

export type ManagedProviderId = 'gemini' | 'claude';
export type RotationStrategy = 'sticky' | 'round_robin';
export type RotationPriorityMode = 'most_remaining' | 'order' | 'soonest_reset';
export type MultiSessionRotationMode = 'shared_active' | 'per_new_session_rotate';
export type AccountHealthStatus = 'ready' | 'cooldown' | 'auth_expired';

export type RotationPolicy = {
  autoRotate: boolean;
  strategy: RotationStrategy;
  priorityMode: RotationPriorityMode;
  thresholdPct: number;
  multiSessionMode: MultiSessionRotationMode;
  resumeShortestReset: boolean;
  minAutoSwitchIntervalMinutes: number;
  refreshCooldownSeconds: number;
};

export type ManagedAccountSummary = {
  id: string;
  provider: ManagedProviderId;
  alias: string;
  email: string | null;
  planTier: string | null;
  planLabel: string | null;
  priority: number;
  enabled: boolean;
  active: boolean;
  pendingSwitch: boolean;
  status: AccountHealthStatus;
  cooldowns: Record<string, string>;
  soonestResetAt: string | null;
  usage: PlanUsage | null;
  lastUsedAt: string | null;
};

export type ProviderAccountPoolView = {
  provider: ManagedProviderId;
  activeAccountId: string | null;
  pendingSwitchAccountId: string | null;
  autoSwitchBlockedUntil?: string | null;
  refreshCooldownUntil?: string | null;
  policy: RotationPolicy;
  accounts: ManagedAccountSummary[];
};

export type ProviderAccountTarget = {
  sessionId?: string | null;
  projectPath?: string | null;
};

export type ProviderAccountsChangedDetail = {
  provider?: ManagedProviderId;
  switched?: boolean;
  queued?: boolean;
};

export const PROVIDER_ACCOUNTS_CHANGED_EVENT = 'naru:provider-accounts-changed';

export function notifyProviderAccountsChanged(
  provider?: ManagedProviderId,
  meta?: { switched?: boolean; queued?: boolean },
): void {
  const detail: ProviderAccountsChangedDetail = { provider, ...meta };
  window.dispatchEvent(new CustomEvent(PROVIDER_ACCOUNTS_CHANGED_EVENT, { detail }));
}

export async function fetchProviderAccountPool(
  provider: ManagedProviderId,
): Promise<ProviderAccountPoolView | null> {
  const response = await authenticatedFetch(`/api/provider-accounts?provider=${encodeURIComponent(provider)}`);
  if (!response.ok) return null;
  const body = (await response.json()) as { pool?: ProviderAccountPoolView };
  return body.pool ?? null;
}

export async function captureProviderAccount(
  provider: ManagedProviderId,
  alias?: string,
): Promise<{ pool: ProviderAccountPoolView; account?: ManagedAccountSummary; isNew: boolean }> {
  const response = await authenticatedFetch(`/api/provider-accounts/${provider}/capture`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(alias ? { alias } : {}),
  });
  const body = (await response.json()) as {
    success?: boolean;
    account?: ManagedAccountSummary;
    pool?: ProviderAccountPoolView;
    isNew?: boolean;
    error?: string;
  };
  if (!response.ok || !body.pool) {
    throw new Error(body.error || ts('multiAccount.errors.capture'));
  }
  notifyProviderAccountsChanged(provider);
  return { pool: body.pool, account: body.account, isNew: Boolean(body.isNew) };
}

export async function prepareAddProviderAccount(
  provider: ManagedProviderId,
): Promise<{
  backedUpAccountId: string | null;
  backedUpEmail: string | null;
  backedUpAlias: string | null;
  pool: ProviderAccountPoolView;
}> {
  const response = await authenticatedFetch(`/api/provider-accounts/${provider}/prepare-add`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  const body = (await response.json()) as {
    success?: boolean;
    backedUpAccountId?: string | null;
    backedUpEmail?: string | null;
    backedUpAlias?: string | null;
    pool?: ProviderAccountPoolView;
    error?: string;
  };
  if (!response.ok || !body.pool) {
    throw new Error(body.error || ts('multiAccount.errors.prepareAdd'));
  }
  notifyProviderAccountsChanged(provider);
  return {
    backedUpAccountId: body.backedUpAccountId ?? null,
    backedUpEmail: body.backedUpEmail ?? null,
    backedUpAlias: body.backedUpAlias ?? null,
    pool: body.pool,
  };
}

export async function finishAddProviderAccount(
  provider: ManagedProviderId,
  options: { previousAccountId?: string | null; alias?: string } = {},
): Promise<{
  outcome: 'added' | 'updated' | 'restored' | 'none';
  account: ManagedAccountSummary | null;
  pool: ProviderAccountPoolView;
}> {
  const response = await authenticatedFetch(`/api/provider-accounts/${provider}/finish-add`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(options),
  });
  const body = (await response.json()) as {
    success?: boolean;
    outcome?: 'added' | 'updated' | 'restored' | 'none';
    account?: ManagedAccountSummary | null;
    pool?: ProviderAccountPoolView;
    error?: string;
  };
  if (!response.ok || !body.pool) {
    throw new Error(body.error || ts('multiAccount.errors.finishAdd'));
  }
  notifyProviderAccountsChanged(provider);
  return {
    outcome: body.outcome ?? 'none',
    account: body.account ?? null,
    pool: body.pool,
  };
}

export async function switchProviderAccount(
  provider: ManagedProviderId,
  accountId: string,
  target?: ProviderAccountTarget,
): Promise<{ pool: ProviderAccountPoolView; switched: boolean; queued: boolean; alias: string }> {
  const params = new URLSearchParams();
  if (target?.sessionId) {
    params.set('sessionId', target.sessionId);
  } else if (target?.projectPath) {
    params.set('projectPath', target.projectPath);
  }
  const suffix = params.toString();
  const response = await authenticatedFetch(
    `/api/provider-accounts/${provider}/switch${suffix ? `?${suffix}` : ''}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId }),
    },
  );
  const body = (await response.json()) as {
    success?: boolean;
    pool?: ProviderAccountPoolView;
    switched?: boolean;
    queued?: boolean;
    alias?: string;
    error?: string;
  };
  if (!response.ok || !body.pool) {
    throw new Error(body.error || ts('multiAccount.errors.switch'));
  }
  const switched = Boolean(body.switched);
  const queued = Boolean(body.queued);
  notifyProviderAccountsChanged(provider, { switched, queued });
  return {
    pool: body.pool,
    switched,
    queued,
    alias: body.alias || '',
  };
}

export async function updateProviderAccountItem(
  provider: ManagedProviderId,
  accountId: string,
  patch: { alias?: string; enabled?: boolean; priority?: number },
): Promise<ProviderAccountPoolView> {
  const response = await authenticatedFetch(`/api/provider-accounts/${provider}/accounts/${encodeURIComponent(accountId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  const body = (await response.json()) as { pool?: ProviderAccountPoolView; error?: string };
  if (!response.ok || !body.pool) {
    throw new Error(body.error || ts('multiAccount.errors.update'));
  }
  notifyProviderAccountsChanged(provider);
  return body.pool;
}

export async function removeProviderAccountItem(
  provider: ManagedProviderId,
  accountId: string,
): Promise<ProviderAccountPoolView> {
  const response = await authenticatedFetch(`/api/provider-accounts/${provider}/accounts/${encodeURIComponent(accountId)}`, {
    method: 'DELETE',
  });
  const body = (await response.json()) as { pool?: ProviderAccountPoolView; error?: string };
  if (!response.ok || !body.pool) {
    throw new Error(body.error || ts('multiAccount.errors.remove'));
  }
  notifyProviderAccountsChanged(provider);
  return body.pool;
}

export async function updateProviderRotationPolicy(
  provider: ManagedProviderId,
  patch: Partial<RotationPolicy>,
): Promise<ProviderAccountPoolView> {
  const response = await authenticatedFetch(`/api/provider-accounts/${provider}/policy`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  const body = (await response.json()) as { pool?: ProviderAccountPoolView; error?: string };
  if (!response.ok || !body.pool) {
    throw new Error(body.error || ts('multiAccount.errors.policy'));
  }
  notifyProviderAccountsChanged(provider);
  return body.pool;
}

export async function refreshProviderAccountsUsage(
  provider: ManagedProviderId,
  accountId?: string,
): Promise<{ pool: ProviderAccountPoolView; throttled: boolean; retryAfterSec: number }> {
  const response = await authenticatedFetch(`/api/provider-accounts/${provider}/refresh`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(accountId ? { accountId } : {}),
  });
  const body = (await response.json()) as {
    pool?: ProviderAccountPoolView;
    throttled?: boolean;
    retryAfterSec?: number;
    error?: string;
  };
  if (!response.ok || !body.pool) {
    throw new Error(body.error || ts('multiAccount.errors.refresh'));
  }
  notifyProviderAccountsChanged(provider);
  return {
    pool: body.pool,
    throttled: Boolean(body.throttled),
    retryAfterSec: typeof body.retryAfterSec === 'number' ? body.retryAfterSec : 0,
  };
}

export function useProviderAccountPool(provider: ManagedProviderId, enabled = true) {
  const [pool, setPool] = useState<ProviderAccountPoolView | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!enabled) return;
    setLoading(true);
    try {
      const data = await fetchProviderAccountPool(provider);
      setPool(data);
      setError(null);
    } catch {
      // Keep last known pool state on transient errors.
    } finally {
      setLoading(false);
    }
  }, [enabled, provider]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!enabled) return undefined;
    const onChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ provider?: ManagedProviderId }>).detail;
      if (!detail?.provider || detail.provider === provider) {
        void load();
      }
    };
    window.addEventListener(PROVIDER_ACCOUNTS_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(PROVIDER_ACCOUNTS_CHANGED_EVENT, onChanged);
  }, [enabled, load, provider]);

  const captureCurrent = useCallback(async (alias?: string) => {
    setBusyAction('capture');
    setError(null);
    setNotice(null);
    try {
      const res = await captureProviderAccount(provider, alias);
      setPool(res.pool);
      const label = res.account?.email || res.account?.alias || ts('multiAccount.currentLoginFallback');
      setNotice(
        res.isNew
          ? ts('multiAccount.notices.capturedNew', { label })
          : ts('multiAccount.notices.capturedUpdated', { label }),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : ts('multiAccount.errors.capture'));
    } finally {
      setBusyAction(null);
    }
  }, [provider]);

  const switchAccount = useCallback(async (accountId: string) => {
    setBusyAction(`switch:${accountId}`);
    setError(null);
    setNotice(null);
    try {
      const res = await switchProviderAccount(provider, accountId);
      setPool(res.pool);
      if (res.queued) {
        setNotice(ts('multiAccount.notices.switchQueued', { alias: res.alias }));
      } else if (res.switched) {
        setNotice(ts('multiAccount.notices.switched', { alias: res.alias }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : ts('multiAccount.errors.switch'));
    } finally {
      setBusyAction(null);
    }
  }, [provider]);

  const updateAccount = useCallback(async (
    accountId: string,
    patch: { alias?: string; enabled?: boolean; priority?: number },
  ) => {
    setBusyAction(`update:${accountId}`);
    setError(null);
    try {
      const next = await updateProviderAccountItem(provider, accountId, patch);
      setPool(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : ts('multiAccount.errors.update'));
    } finally {
      setBusyAction(null);
    }
  }, [provider]);

  const removeAccount = useCallback(async (accountId: string) => {
    setBusyAction(`remove:${accountId}`);
    setError(null);
    setNotice(null);
    try {
      const next = await removeProviderAccountItem(provider, accountId);
      setPool(next);
      setNotice(ts('multiAccount.notices.removed'));
    } catch (err) {
      setError(err instanceof Error ? err.message : ts('multiAccount.errors.remove'));
    } finally {
      setBusyAction(null);
    }
  }, [provider]);

  const updatePolicy = useCallback(async (patch: Partial<RotationPolicy>) => {
    setBusyAction('policy');
    setError(null);
    try {
      const next = await updateProviderRotationPolicy(provider, patch);
      setPool(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : ts('multiAccount.errors.policy'));
    } finally {
      setBusyAction(null);
    }
  }, [provider]);

  const refreshAll = useCallback(async (accountId?: string) => {
    setBusyAction(accountId ? `refresh:${accountId}` : 'refresh');
    setError(null);
    setNotice(null);
    try {
      const res = await refreshProviderAccountsUsage(provider, accountId);
      setPool(res.pool);
      if (res.throttled) {
        setNotice(ts('multiAccount.notices.refreshThrottled', { seconds: Math.max(1, res.retryAfterSec) }));
      } else {
        setNotice(ts('multiAccount.notices.refreshed'));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : ts('multiAccount.errors.refresh'));
    } finally {
      setBusyAction(null);
    }
  }, [provider]);

  const prepareAdd = useCallback(async () => {
    setBusyAction('prepare-add');
    setError(null);
    setNotice(null);
    try {
      const res = await prepareAddProviderAccount(provider);
      setPool(res.pool);
      return res;
    } catch (err) {
      setError(err instanceof Error ? err.message : ts('multiAccount.errors.prepareAdd'));
      return null;
    } finally {
      setBusyAction(null);
    }
  }, [provider]);

  const finishAdd = useCallback(async (previousAccountId: string | null) => {
    setBusyAction('finish-add');
    setError(null);
    setNotice(null);
    try {
      const res = await finishAddProviderAccount(provider, { previousAccountId });
      setPool(res.pool);
      const label = res.account?.email || res.account?.alias || '';
      if (res.outcome === 'added') {
        setNotice(ts('multiAccount.notices.addAdded', { label }));
      } else if (res.outcome === 'updated') {
        setNotice(ts('multiAccount.notices.addUpdated', { label }));
      } else if (res.outcome === 'restored') {
        setNotice(ts('multiAccount.notices.addRestored', { label }));
      }
      return res;
    } catch (err) {
      setError(err instanceof Error ? err.message : ts('multiAccount.errors.finishAdd'));
      return null;
    } finally {
      setBusyAction(null);
    }
  }, [provider]);

  return {
    pool,
    loading,
    busyAction,
    error,
    notice,
    reload: load,
    captureCurrent,
    prepareAdd,
    finishAdd,
    switchAccount,
    updateAccount,
    removeAccount,
    updatePolicy,
    refreshAll,
  };
}
