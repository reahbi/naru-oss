import { useCallback, useEffect, useState } from 'react';

import { authenticatedFetch } from '@/shared/api';

/**
 * naru (one-settings §2): which of this computer's server settings follow the hub and
 * which it keeps as its own ("이 컴퓨터만 다르게"). One fetch per screen, shared by the
 * Computer tab's switches and the small marks beside each setting.
 */
export type SharedGroupId = 'default-model' | 'auto-archive' | 'limit-resume' | 'flow-summary' | 'browser-use' | 'schedule-model';
export const SHARED_GROUP_IDS: SharedGroupId[] = ['default-model', 'auto-archive', 'limit-resume', 'flow-summary', 'browser-use', 'schedule-model'];

export type SharedSettingsStatus = {
  where: 'this' | 'hub' | 'none';
  overrides: Partial<Record<SharedGroupId, boolean>>;
  offline?: boolean;
  syncedAt?: string | null;
};

let current: SharedSettingsStatus | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();
const publish = (next: SharedSettingsStatus | null) => {
  current = next;
  listeners.forEach((listener) => listener());
};

async function load(): Promise<void> {
  const response = await authenticatedFetch('/api/shared-settings').catch(() => null);
  publish(response?.ok ? ((await response.json()) as SharedSettingsStatus) : null);
}

/** Null until known, and on a computer whose naru is older than this. */
export function useSharedSettings() {
  const [status, setStatus] = useState<SharedSettingsStatus | null>(current);
  useEffect(() => {
    const listener = () => setStatus(current);
    listeners.add(listener);
    loading ??= load().finally(() => { loading = null; });
    return () => { listeners.delete(listener); };
  }, []);

  const setOverride = useCallback(async (group: SharedGroupId, on: boolean) => {
    const response = await authenticatedFetch('/api/shared-settings/override', { method: 'PUT', body: JSON.stringify({ group, on }) });
    const body = (await response.json().catch(() => null)) as (SharedSettingsStatus & { error?: string }) | null;
    if (!response.ok || !body) throw new Error(body?.error || `HTTP ${response.status}`);
    publish(body);
    return body;
  }, []);

  return { status, setOverride };
}

/** True when this computer keeps its own value for the group. */
export function useComputerOnly(group: SharedGroupId): boolean {
  const { status } = useSharedSettings();
  return Boolean(status?.where === 'hub' && status.overrides[group]);
}
