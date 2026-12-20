import assert from 'node:assert/strict';

import { fireEvent, render } from '@testing-library/react';
import { afterEach, test, vi } from 'vitest';

import '@/modules/i18n';
import PlanUsageChip from '@/modules/chat/composer/PlanUsageChip';
import PlanUsageOverviewStrip from '@/modules/chat/composer/PlanUsageOverviewStrip';
import type { ProviderPlanOverviewItem } from '@/modules/chat/hooks/usePlanUsage';

const NOW = new Date('2026-11-27T01:00:00Z');

const sampleProviders: ProviderPlanOverviewItem[] = [
  {
    provider: 'claude',
    displayName: 'Claude',
    installed: true,
    authenticated: true,
    activePaid: true,
    planTier: 'max_20x',
    planLabel: 'Max 20x',
    available: true,
    status: 'ready',
    usage: {
      fiveHour: { usedPct: 12, resetsAt: '2026-11-27T04:00:00Z' },
      weekly: { usedPct: 100, resetsAt: '2026-11-29T00:00:00Z' },
      models: [{ name: 'Fable', usedPct: 15, resetsAt: '2026-11-29T00:00:00Z' }],
      fetchedAt: '2026-11-27T00:57:00Z',
    },
  },
  {
    provider: 'gemini',
    displayName: 'Gemini',
    installed: true,
    authenticated: true,
    activePaid: true,
    planTier: 'ai_pro',
    planLabel: 'AI Pro',
    available: true,
    status: 'ready',
    usage: {
      fiveHour: { usedPct: 70, resetsAt: '2026-11-27T03:53:00Z' },
      weekly: { usedPct: 21, resetsAt: '2026-12-03T00:00:00Z' },
      models: [
        { name: 'Gemini 4 Argon', usedPct: 20, resetsAt: '2026-11-29T01:00:00Z' },
        { name: 'Claude & GPT', usedPct: 0, resetsAt: null },
      ],
      modelWindow: 'weekly',
      fetchedAt: '2026-11-27T00:58:00Z',
    },
  },
  {
    provider: 'codex',
    displayName: 'Codex',
    installed: true,
    authenticated: true,
    activePaid: false,
    planTier: 'free',
    planLabel: 'Free',
    available: false,
    status: 'unavailable',
    usage: null,
  },
];

afterEach(() => {
  vi.useRealTimers();
});

test('PlanUsageOverviewStrip renders only active paid AI cards, marks the current AI, and separates provider selection from quota cards', () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  const refreshed: Array<string | undefined> = [];

  const { container, getByRole, getByText, queryByText } = render(
    <PlanUsageOverviewStrip
      providers={sampleProviders}
      activeProvider="claude"
      onRefresh={(target) => refreshed.push(target)}
    />,
  );

  const cards = container.querySelectorAll('[data-naru="usage-overview-card"]');
  assert.equal(cards.length, 2, 'free Codex is hidden from the paid AI overview');
  assert.equal(cards[0].getAttribute('data-provider'), 'claude');
  assert.equal(cards[0].getAttribute('data-selected'), 'true');
  assert.equal(cards[1].getAttribute('data-provider'), 'gemini');

  assert.ok(getByText('Max 20x'));
  assert.ok(getByText('AI Pro'));
  assert.ok(cards[0].querySelector('[data-naru="usage-overview-current-ai"]'), 'active AI card shows Current AI badge');
  assert.equal(cards[1].querySelector('[data-naru="usage-overview-current-ai"]'), null);
  assert.equal(queryByText('Click to switch'), null, 'provider switch button is removed from quota cards (Option A)');
  assert.equal(queryByText('Selected'), null, 'Selected footer label is removed from quota cards (Option A)');

  // Each bar (both 5-hour and weekly) shows its own reset countdown rather than only one footer line.
  const geminiCard = cards[1];
  const geminiBarResets = Array.from(
    geminiCard.querySelectorAll('[data-naru="usage-overview-reset"]'),
  ).map((node) => node.textContent ?? '');
  assert.equal(geminiBarResets.length, 2, 'Gemini card shows reset times for both 5-hour and weekly windows');
  assert.match(geminiBarResets[0], /Resets in 2h 53m/);
  assert.match(geminiBarResets[1], /Resets in 5d 23h/);

  // Expanding model buckets shows per-model quotas and reset times inside the card.
  fireEvent.click(getByRole('button', { name: /2 model limits/ }));
  assert.ok(getByText('Gemini 4 Argon'));
  assert.ok(getByText('Claude & GPT'));
  const modelResets = Array.from(
    geminiCard.querySelectorAll('[data-naru="usage-overview-model-reset"]'),
  ).map((node) => node.textContent ?? '');
  assert.equal(modelResets.length, 1, 'only model buckets with a reset time render a reset line');
  assert.match(modelResets[0], /Resets in 2d 0h/);

  // Clicking Refresh triggers an overview refresh.
  fireEvent.click(getByRole('button', { name: 'Refresh' }));
  assert.deepEqual(refreshed, [undefined]);
});

test('PlanUsageOverviewStrip provides one-click account switching, dropdown switch buttons, pending banner, and feedback', () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  const switched: Array<[string, string]> = [];

  const geminiWithPool: ProviderPlanOverviewItem = {
    ...sampleProviders[1],
    accountPool: {
      provider: 'gemini',
      activeAccountId: 'acc-2',
      pendingSwitchAccountId: 'acc-1',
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
          id: 'acc-1',
          provider: 'gemini',
          alias: 'work_account',
          email: 'work@example.com',
          planTier: 'ai_pro',
          planLabel: 'AI Pro',
          priority: 0,
          enabled: true,
          active: false,
          pendingSwitch: true,
          status: 'ready',
          cooldowns: {},
          soonestResetAt: null,
          usage: {
            fiveHour: { usedPct: 58, resetsAt: '2026-11-27T03:53:00Z' },
            weekly: { usedPct: 32, resetsAt: '2026-12-03T00:00:00Z' },
            models: [],
            fetchedAt: '2026-11-27T00:58:00Z',
          },
          lastUsedAt: null,
        },
        {
          id: 'acc-2',
          provider: 'gemini',
          alias: 'pro_account',
          email: 'pro@example.com',
          planTier: 'ai_ultra',
          planLabel: 'AI Ultra',
          priority: 1,
          enabled: true,
          active: true,
          pendingSwitch: false,
          status: 'ready',
          cooldowns: {},
          soonestResetAt: null,
          usage: {
            fiveHour: { usedPct: 0, resetsAt: null },
            weekly: { usedPct: 0, resetsAt: null },
            models: [],
            fetchedAt: '2026-11-27T00:58:00Z',
          },
          lastUsedAt: '2026-11-27T00:58:00Z',
        },
      ],
    },
  };

  const { container, getByRole, getByText, queryByText } = render(
    <PlanUsageOverviewStrip
      providers={[geminiWithPool]}
      activeProvider="gemini"
      accountFeedback={{ provider: 'gemini', tone: 'info', message: "Will switch to 'work_account' after the current turn." }}
      onSelectAccount={(provider, accountId) => switched.push([provider, accountId])}
    />,
  );

  // One-click switch button targets the next non-active account directly.
  const quickSwitch = container.querySelector('[data-naru="usage-overview-account-switch"]') as HTMLButtonElement | null;
  assert.ok(quickSwitch, 'one-click Switch button is visible next to the account dropdown');
  fireEvent.click(quickSwitch);
  assert.deepEqual(switched, [['gemini', 'acc-1']]);

  // Pending switch banner is rendered with a Cancel button that clears the reservation via active account id.
  const pendingBanner = container.querySelector('[data-naru="usage-overview-account-pending"]');
  assert.ok(pendingBanner);
  assert.match(pendingBanner.textContent ?? '', /work_account/);
  fireEvent.click(getByRole('button', { name: 'Cancel' }));
  assert.deepEqual(switched, [['gemini', 'acc-1'], ['gemini', 'acc-2']]);

  // Duplicate info feedback is suppressed while the pending switch banner is already shown.
  assert.equal(queryByText("Will switch to 'work_account' after the current turn."), null);

  // Dropdown lists active and pending badges clearly.
  fireEvent.click(container.querySelector('[data-naru="usage-overview-account-chip"]')!);
  assert.ok(getByText('In use'));
  assert.ok(getByText('after turn'));
});

test('PlanUsageOverviewStrip account dropdown shows both 5-hour and weekly quotas with reset times', () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  const geminiWithPool: ProviderPlanOverviewItem = {
    ...sampleProviders[1],
    accountPool: {
      provider: 'gemini',
      activeAccountId: 'acc-1',
      pendingSwitchAccountId: null,
      policy: {
        autoRotate: true,
        multiSessionMode: 'shared_active',
        strategy: 'sticky',
        priorityMode: 'most_remaining',
        thresholdPct: 5,
        resumeShortestReset: true,
        minAutoSwitchIntervalMinutes: 10,
        refreshCooldownSeconds: 60,
      },
      accounts: [
        {
          id: 'acc-1',
          provider: 'gemini',
          alias: 'main_acct',
          email: 'main@example.com',
          active: true,
          enabled: true,
          priority: 0,
          status: 'ready',
          cooldowns: {},
          planLabel: 'AI Ultra',
          planTier: 'ai_ultra',
          usage: {
            fiveHour: { usedPct: 22, resetsAt: '2026-11-27T02:58:00Z' },
            weekly: { usedPct: 8, resetsAt: '2026-12-03T16:00:00Z' },
            models: [],
            fetchedAt: '2026-11-27T00:58:00Z',
          },
          lastUsedAt: '2026-11-27T00:58:00Z',
          soonestResetAt: '2026-11-27T02:58:00Z',
          pendingSwitch: false,
        },
        {
          id: 'acc-2',
          provider: 'gemini',
          alias: 'backup',
          email: 'backup@example.com',
          active: false,
          enabled: true,
          priority: 1,
          status: 'ready',
          cooldowns: {},
          planLabel: 'AI Pro',
          planTier: 'ai_pro',
          usage: {
            fiveHour: { usedPct: 0, resetsAt: null },
            weekly: { usedPct: 40, resetsAt: '2026-12-01T01:00:00Z' },
            models: [],
            fetchedAt: '2026-11-27T00:58:00Z',
          },
          lastUsedAt: null,
          soonestResetAt: '2026-12-01T01:00:00Z',
          pendingSwitch: false,
        },
      ],
    },
  };

  const { container } = render(
    <PlanUsageOverviewStrip
      providers={[geminiWithPool]}
      activeProvider="gemini"
      onSelectAccount={() => undefined}
    />,
  );

  fireEvent.click(container.querySelector('[data-naru="usage-overview-account-chip"]')!);
  const rowTexts = Array.from(
    container.querySelectorAll('[data-naru="usage-overview-account-windows"]'),
  ).map((node) => node.parentElement?.textContent ?? '');
  const text = rowTexts.find((row) => row.includes('main_acct')) ?? '';
  assert.match(text, /5h78%/);
  assert.match(text, /7d92%/);
  assert.match(text, /5h · Resets in 1h 58m/);
  assert.match(text, /7d · Resets in 6d 15h/);
  assert.match(text, /In use/, 'the active row keeps its In use badge');

  const backupText = rowTexts.find((row) => row.includes('backup')) ?? '';
  assert.match(backupText, /5h100%/);
  assert.match(backupText, /7d60%/);
  assert.match(backupText, /7d · Resets in 4d 0h/);
  assert.match(backupText, /Switch/, 'a row that can be switched to keeps its Switch chip');
});

test('PlanUsageOverviewStrip shows Check button for needs_refresh paid providers', () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  const refreshed: Array<string | undefined> = [];

  const providers: ProviderPlanOverviewItem[] = [
    sampleProviders[0],
    {
      ...sampleProviders[1],
      available: false,
      status: 'needs_refresh',
      usage: null,
      planLabel: null,
      planTier: null,
    },
  ];

  const { getByRole } = render(
    <PlanUsageOverviewStrip
      providers={providers}
      activeProvider="claude"
      onRefresh={(target) => refreshed.push(target)}
    />,
  );

  fireEvent.click(getByRole('button', { name: 'Check' }));
  assert.deepEqual(refreshed, ['gemini']);
});

test('PlanUsageChip multi-AI popover displays active AI details and expandable other connected paid AIs', () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  const selected: string[] = [];
  const refreshed: Array<string | undefined> = [];

  const { getByRole, queryByText } = render(
    <PlanUsageChip
      usage={sampleProviders[0].usage}
      overview={sampleProviders}
      activeProvider="claude"
      canSwitchProvider
      onSelectProvider={(next) => selected.push(next)}
      onRefresh={(target) => refreshed.push(target)}
    />,
  );

  const trigger = getByRole('button', { name: 'Plan usage left' });
  assert.equal(trigger.textContent, '0', 'ring shows active Claude lowest remaining %');
  assert.match(trigger.getAttribute('title') ?? '', /Gemini 30%/);

  fireEvent.click(trigger);
  const menu = getByRole('menu', { name: 'Plan usage left' });
  assert.match(menu.textContent ?? '', /Claude/);
  assert.match(menu.textContent ?? '', /Max 20x/);
  assert.match(menu.textContent ?? '', /Other connected AIs/);
  assert.match(menu.textContent ?? '', /Gemini/);
  assert.match(menu.textContent ?? '', /AI Pro/);
  assert.equal(queryByText('Codex'), null, 'free Codex is not shown in the multi-AI popover');

  // Expanding Gemini inside the popover reveals its model-scoped windows.
  fireEvent.click(getByRole('button', { name: /Gemini/ }));
  assert.match(getByRole('menu').textContent ?? '', /Gemini 4 Argon weekly/);

  // Switching from popover closes it and calls onSelectProvider.
  fireEvent.click(getByRole('button', { name: 'Switch' }));
  assert.deepEqual(selected, ['gemini']);
});

test('PlanUsageOverviewStrip shows monthly credits used for unbounded credit-pool gateways', () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  const { container, getByText } = render(
    <PlanUsageOverviewStrip
      providers={sampleProviders}
      gatewayUsage={{
        name: 'Gate',
        modelPrefix: 'gw-claude/',
        planLabel: 'Credit Pooling',
        used: 18.6,
        limit: null,
        remaining: null,
        leftPct: null,
        resetsAt: '2026-12-01T00:00:00Z',
        accounts: [
          {
            id: 'pool1',
            email: 'pool@example.com',
            plan: 'Credit Pooling',
            used: 18.6,
            limit: null,
            remaining: null,
            leftPct: null,
            resetsAt: '2026-12-01T00:00:00Z',
            state: 'ok',
            detail: null,
          },
        ],
        fetchedAt: '2026-11-27T00:59:00Z',
      }}
      activeProvider="claude"
      activeModel="gw-claude/claude-sonnet-4-5"
    />,
  );
  const gatewayCard = container.querySelector('[data-naru="usage-overview-gateway"]');
  assert.ok(gatewayCard);
  assert.ok(getByText('18.6 credits used this month'));
  assert.doesNotMatch(gatewayCard.textContent ?? '', /999/);
  assert.doesNotMatch(gatewayCard.textContent ?? '', /100%/);
});
