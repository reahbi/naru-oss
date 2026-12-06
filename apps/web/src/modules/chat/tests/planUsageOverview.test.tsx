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

test('PlanUsageOverviewStrip renders only active paid AI cards, expands model limits, and switches provider on click', () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  const selected: string[] = [];
  const refreshed: Array<string | undefined> = [];

  const { container, getByRole, getByText } = render(
    <PlanUsageOverviewStrip
      providers={sampleProviders}
      activeProvider="claude"
      onSelectProvider={(next) => selected.push(next)}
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

  // Expanding model buckets shows per-model quotas inside the card.
  fireEvent.click(getByRole('button', { name: /2 model limits/ }));
  assert.ok(getByText('Gemini 4 Argon'));
  assert.ok(getByText('Claude & GPT'));

  // Clicking the Gemini card switches the selected provider.
  fireEvent.click(getByRole('button', { name: /Gemini/ }));
  assert.deepEqual(selected, ['gemini']);

  // Clicking Refresh triggers an overview refresh.
  fireEvent.click(getByRole('button', { name: 'Refresh' }));
  assert.deepEqual(refreshed, [undefined]);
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
