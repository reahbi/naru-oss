import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import ComposerModelMenu from '@/modules/chat/composer/ComposerModelMenu';
import PlanUsageOverviewStrip from '@/modules/chat/composer/PlanUsageOverviewStrip';
import type { ProviderAccountPoolView } from '@/modules/provider-auth/hooks/useProviderAccounts';
import AccountContent from '@/modules/settings/tabs/agents-settings/sections/content/AccountContent';

const SAMPLE_POOL: ProviderAccountPoolView = {
  provider: 'gemini',
  activeAccountId: 'g1',
  pendingSwitchAccountId: null,
  autoSwitchBlockedUntil: null,
  refreshCooldownUntil: null,
  policy: {
    autoRotate: true,
    strategy: 'sticky',
    priorityMode: 'most_remaining',
    thresholdPct: 0,
    multiSessionMode: 'shared_active',
    resumeShortestReset: true,
    minAutoSwitchIntervalMinutes: 10,
    refreshCooldownSeconds: 60,
  },
  accounts: [
    {
      id: 'g1',
      provider: 'gemini',
      alias: '개인',
      email: 'me@example.com',
      planTier: 'ai_pro',
      planLabel: 'AI Pro',
      priority: 0,
      enabled: true,
      active: true,
      pendingSwitch: false,
      status: 'ready',
      cooldowns: {},
      soonestResetAt: '2026-12-04T12:00:00.000Z',
      usage: {
        fiveHour: { usedPct: 12, resetsAt: '2026-12-04T12:00:00.000Z' },
        weekly: { usedPct: 30, resetsAt: '2026-12-09T00:00:00.000Z' },
        models: [],
        fetchedAt: '2026-12-04T08:00:00.000Z',
      },
      lastUsedAt: '2026-12-04T08:00:00.000Z',
    },
    {
      id: 'g2',
      provider: 'gemini',
      alias: '회사',
      email: 'work@company.com',
      planTier: 'ai_ultra',
      planLabel: 'AI Ultra',
      priority: 1,
      enabled: true,
      active: false,
      pendingSwitch: false,
      status: 'ready',
      cooldowns: {},
      soonestResetAt: null,
      usage: {
        fiveHour: { usedPct: 0, resetsAt: null },
        weekly: { usedPct: 5, resetsAt: '2026-12-10T00:00:00.000Z' },
        models: [],
        fetchedAt: '2026-12-04T08:00:00.000Z',
      },
      lastUsedAt: null,
    },
  ],
};

describe('Multi-account pool UI integration', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('renders multi-account pool and rotation policy inside existing AccountContent for Gemini and handles switch/policy update', async () => {
    let currentPool = structuredClone(SAMPLE_POOL);
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/provider-accounts?provider=gemini')) {
        return new Response(JSON.stringify({ pool: currentPool }), { status: 200 });
      }
      if (url.includes('/api/provider-accounts/gemini/switch') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { accountId: string };
        currentPool = {
          ...currentPool,
          activeAccountId: body.accountId,
          accounts: currentPool.accounts.map((a) => ({ ...a, active: a.id === body.accountId })),
        };
        return new Response(JSON.stringify({ success: true, switched: true, queued: false, alias: '회사', pool: currentPool }), { status: 200 });
      }
      if (url.includes('/api/provider-accounts/gemini/policy') && init?.method === 'PUT') {
        const patch = JSON.parse(String(init.body)) as Partial<ProviderAccountPoolView['policy']>;
        currentPool = { ...currentPool, policy: { ...currentPool.policy, ...patch } };
        return new Response(JSON.stringify({ success: true, policy: currentPool.policy, pool: currentPool }), { status: 200 });
      }
      if (url.includes('/api/provider-accounts/gemini/refresh') && init?.method === 'POST') {
        currentPool = {
          ...currentPool,
          refreshCooldownUntil: new Date(Date.now() + 45_000).toISOString(),
        };
        return new Response(JSON.stringify({ success: true, pool: currentPool, throttled: true, retryAfterSec: 45 }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });
    globalThis.fetch = fetchMock as typeof fetch;

    render(
      <AccountContent
        agent="gemini"
        authStatus={{ authenticated: true, email: 'me@example.com', method: 'agy_cli', loading: false, error: null }}
        onLogin={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('개인')).toBeTruthy();
      expect(screen.getByText('회사')).toBeTruthy();
    });

    // Switch to 회사
    fireEvent.click(screen.getByRole('button', { name: /Switch to this account|이 계정으로 전환/ }));
    await waitFor(() => {
      expect(screen.getByText(/Switched to '회사'\.|'회사' 계정으로 전환했어요\./)).toBeTruthy();
    });

    // Change multi-session rotation mode
    const multiSessionSelect = screen.getByLabelText(/Multi-session rotation|여러 세션 로테이션 방식/);
    fireEvent.change(multiSessionSelect, { target: { value: 'per_new_session_rotate' } });
    await waitFor(() => {
      expect((multiSessionSelect as HTMLSelectElement).value).toBe('per_new_session_rotate');
    });

    // Change safety guard selects (min auto-switch interval & refresh cooldown)
    const minSwitchSelect = screen.getByLabelText(/Minimum auto-switch interval|자동 전환 최소 간격/);
    expect((minSwitchSelect as HTMLSelectElement).value).toBe('10');
    fireEvent.change(minSwitchSelect, { target: { value: '15' } });
    await waitFor(() => {
      expect((minSwitchSelect as HTMLSelectElement).value).toBe('15');
    });

    const refreshCooldownSelect = screen.getByLabelText(/Refresh-all cooldown|전 계정 새로고침 쿨다운/);
    expect((refreshCooldownSelect as HTMLSelectElement).value).toBe('60');
    fireEvent.change(refreshCooldownSelect, { target: { value: '180' } });
    await waitFor(() => {
      expect((refreshCooldownSelect as HTMLSelectElement).value).toBe('180');
    });

    // Throttled refresh displays safety guard notice & disables button with countdown
    fireEvent.click(screen.getByRole('button', { name: /Refresh all|전 계정 새로고침/ }));
    await waitFor(() => {
      expect(screen.getByText(/Safety guard: you can refresh again in 45s\.|안전 가드: 45초 뒤에 다시 새로고침할 수 있어요\./)).toBeTruthy();
    });
  });

  it('shows active account tag and account choices inside ComposerModelMenu when 2+ accounts exist', () => {
    const onSelectAccount = vi.fn();
    render(
      <ComposerModelMenu
        provider="gemini"
        effort="high"
        effortOptions={[{ value: 'low' }, { value: 'high' }]}
        onSelectEffort={vi.fn()}
        model="gemini-4-neon"
        modelOptions={[{ value: 'gemini-4-neon', label: 'Gemini 4 Neon' }]}
        onSelectModel={vi.fn()}
        modelsLoading={false}
        accountPool={SAMPLE_POOL}
        onSelectAccount={onSelectAccount}
      />,
    );

    expect(screen.getByText('· 개인')).toBeTruthy();
    fireEvent.click(screen.getByRole('button'));
    expect(screen.getByText(/Accounts \(2\)|계정 \(2\)/)).toBeTruthy();
    fireEvent.click(screen.getByText('회사'));
    expect(onSelectAccount).toHaveBeenCalledWith('g2');
  });

  it('shows expandable multi-account switcher inside PlanUsageOverviewStrip', () => {
    const onSelectAccount = vi.fn();
    render(
      <PlanUsageOverviewStrip
        providers={[
          {
            provider: 'gemini',
            displayName: 'Gemini',
            installed: true,
            authenticated: true,
            activePaid: true,
            planTier: 'ai_pro',
            planLabel: 'AI Pro',
            available: true,
            usage: SAMPLE_POOL.accounts[0].usage,
            status: 'ready',
            accountPool: SAMPLE_POOL,
          },
        ]}
        activeProvider="gemini"
        onSelectAccount={onSelectAccount}
      />,
    );

    const chip = screen.getByText('개인 (1/2)');
    fireEvent.click(chip);
    fireEvent.click(screen.getByText('○ 회사'));
    expect(onSelectAccount).toHaveBeenCalledWith('gemini', 'g2');
  });
});
