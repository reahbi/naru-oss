import assert from 'node:assert/strict';

import { fireEvent, render } from '@testing-library/react';
import { afterEach, test, vi } from 'vitest';

import '@/modules/i18n';
import PlanUsageChip from '@/modules/chat/composer/PlanUsageChip';
import type { GatewayPlanUsage, PlanUsage } from '@/modules/chat/hooks/usePlanUsage';

/** naru: the composer shows how much of the Claude plan is left, from the server's last reading. */

const NOW = new Date('2026-10-27T03:00:00Z');

const usage = (fiveHourUsed: number, weeklyUsed: number, fiveHourResetsAt = '2026-10-27T06:50:00Z'): PlanUsage => ({
  fiveHour: { usedPct: fiveHourUsed, resetsAt: fiveHourResetsAt },
  weekly: { usedPct: weeklyUsed, resetsAt: '2026-11-01T00:00:00Z' },
  models: [{ name: 'Fable', usedPct: 0, resetsAt: '2026-11-01T00:00:00Z' }],
  fetchedAt: '2026-10-27T02:57:00Z',
});

afterEach(() => {
  vi.useRealTimers();
});

test('the ring shows the lower window, and its tooltip both windows', () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  const { getByRole } = render(<PlanUsageChip usage={usage(11, 42)} />);
  const button = getByRole('button', { name: 'Plan usage left' });
  assert.match(button.getAttribute('title') ?? '', /5h 89%/);
  assert.match(button.getAttribute('title') ?? '', /7d 58%/);
  assert.equal(button.textContent, '58', 'the ring shows the lower window');
});

test('opening it lists each window with its reset and the reading time', () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  const { getByRole } = render(<PlanUsageChip usage={usage(11, 42)} />);
  fireEvent.click(getByRole('button', { name: 'Plan usage left' }));
  const panel = getByRole('menu', { name: 'Plan usage left' }).textContent ?? '';
  assert.match(panel, /5-hour limit89% left/);
  assert.match(panel, /Resets in 3h 50m/);
  assert.match(panel, /Weekly limit58% left/);
  assert.match(panel, /Resets in 4d 21h/);
  assert.match(panel, /Fable weekly100% left/);
  assert.match(panel, /Updated 3 min ago/);
});

test('a window past its reset time reads as full again', () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  const { getByRole } = render(<PlanUsageChip usage={usage(97, 42, '2026-10-27T02:00:00Z')} />);
  assert.match(getByRole('button', { name: 'Plan usage left' }).getAttribute('title') ?? '', /5h 100%/);
  fireEvent.click(getByRole('button', { name: 'Plan usage left' }));
  assert.match(getByRole('menu').textContent ?? '', /Reset — full again/);
});

test('a nearly spent window turns the chip red', () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  const { getByRole } = render(<PlanUsageChip usage={usage(95, 42)} />);
  const button = getByRole('button', { name: 'Plan usage left' });
  assert.ok(button.querySelector('.text-red-500'), 'the ring');
  assert.match(button.textContent ?? '', /^5/);
});

test('daily per-model quotas (Gemini) show the lowest model in the ring and daily rows in the menu', () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  const geminiUsage: PlanUsage = {
    fiveHour: null,
    weekly: null,
    modelWindow: 'daily',
    models: [
      { name: 'gemini-2.5-flash-lite', usedPct: 0.2, resetsAt: '2026-10-28T02:22:00Z' },
      { name: 'gemini-3-flash-preview', usedPct: 24, resetsAt: '2026-10-27T19:30:00Z' },
      { name: 'gemini-2.5-pro', usedPct: 0, resetsAt: '2026-10-28T03:00:00Z' },
    ],
    fetchedAt: '2026-10-27T02:58:00Z',
  };
  const { getByRole } = render(<PlanUsageChip usage={geminiUsage} />);
  const button = getByRole('button', { name: 'Plan usage left' });
  assert.equal(button.textContent, '76', 'the ring shows the lowest remaining model');
  assert.match(button.getAttribute('title') ?? '', /3-flash-preview 76%/);
  assert.match(button.getAttribute('title') ?? '', /2\.5-pro 100%/);
  fireEvent.click(button);
  const panel = getByRole('menu', { name: 'Plan usage left' }).textContent ?? '';
  assert.match(panel, /gemini-3-flash-preview daily76% left/);
  assert.match(panel, /Resets in 16h 30m/);
  assert.match(panel, /gemini-2\.5-pro daily100% left/);
});

test('Antigravity CLI (agy) quotas show 5-hour & weekly windows plus weekly model buckets', () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  const agyUsage: PlanUsage = {
    fiveHour: { usedPct: 69.9, resetsAt: '2026-10-27T05:53:00Z' },
    weekly: { usedPct: 21.2, resetsAt: '2026-11-03T00:53:00Z' },
    modelWindow: 'weekly',
    models: [
      { name: 'Claude & GPT', usedPct: 0, resetsAt: null },
      { name: 'Gemini 4 Argon', usedPct: 0, resetsAt: null },
    ],
    fetchedAt: '2026-10-27T02:59:00Z',
  };
  const { getByRole } = render(<PlanUsageChip usage={agyUsage} />);
  const button = getByRole('button', { name: 'Plan usage left' });
  assert.equal(button.textContent, '30', 'the ring shows the lowest remaining window');
  assert.match(button.getAttribute('title') ?? '', /5h 30%/);
  assert.match(button.getAttribute('title') ?? '', /7d 79%/);
  fireEvent.click(button);
  const panel = getByRole('menu', { name: 'Plan usage left' }).textContent ?? '';
  assert.match(panel, /5-hour limit30% left/);
  assert.match(panel, /Weekly limit79% left/);
  assert.match(panel, /Claude & GPT weekly100% left/);
  assert.match(panel, /Gemini 4 Argon weekly100% left/);
});

const gatewaySample = (): GatewayPlanUsage => ({
  name: 'Gate',
  modelPrefix: 'gw-claude/',
  planLabel: 'Free',
  used: 10,
  limit: 50,
  remaining: 40,
  leftPct: 80,
  resetsAt: '2026-11-01T00:00:00Z',
  accounts: [
    { id: 'a1', email: 'me@example.com', plan: 'Free', used: 10, limit: 50, remaining: 40, leftPct: 80, resetsAt: '2026-11-01T00:00:00Z', state: 'ok', detail: null },
  ],
  fetchedAt: '2026-10-27T02:59:00Z',
});

test('a gateway model shows remaining credits right in the bottom bar ring and menu', () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  const { getByRole } = render(
    <PlanUsageChip
      usage={usage(11, 42)}
      gatewayUsage={gatewaySample()}
      activeProvider="claude"
      activeModel="gw-claude/claude-sonnet-4-5"
    />,
  );
  const button = getByRole('button', { name: 'Plan usage left' });
  assert.match(button.textContent ?? '', /80/);
  assert.match(button.textContent ?? '', /40 \/ 50/);
  fireEvent.click(button);
  const panel = getByRole('menu', { name: 'Plan usage left' }).textContent ?? '';
  assert.match(panel, /Gate/);
  assert.match(panel, /40 \/ 50 credits left/);
  assert.match(panel, /80% left/);
});

test('when another AI is active, gateway remaining credits appear under Other connected AIs', () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  const { getByRole } = render(
    <PlanUsageChip
      usage={usage(11, 42)}
      gatewayUsage={gatewaySample()}
      activeProvider="gemini"
      activeModel="gemini-3-pro"
    />,
  );
  const button = getByRole('button', { name: 'Plan usage left' });
  assert.equal(button.textContent, '58');
  assert.match(button.getAttribute('title') ?? '', /Gate 40 \/ 50/);
  fireEvent.click(button);
  const panel = getByRole('menu', { name: 'Plan usage left' }).textContent ?? '';
  assert.match(panel, /Other connected AIs/);
  assert.match(panel, /Gate/);
  assert.match(panel, /40 \/ 50 credits left/);
});

const unboundedGatewaySample = (): GatewayPlanUsage => ({
  name: 'Gate',
  modelPrefix: 'gw-claude/',
  planLabel: 'Credit Pooling',
  used: 12.4,
  limit: null,
  remaining: null,
  leftPct: null,
  resetsAt: '2026-11-01T00:00:00Z',
  accounts: [
    { id: 'pool1', email: 'pool@example.com', plan: 'Credit Pooling', used: 12.4, limit: null, remaining: null, leftPct: null, resetsAt: '2026-11-01T00:00:00Z', state: 'ok', detail: null },
  ],
  fetchedAt: '2026-10-27T02:59:00Z',
});

test('an unbounded credit-pool gateway shows monthly credits used without a fake limit or percentage', () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  const { getByRole, queryByRole } = render(
    <PlanUsageChip
      usage={usage(11, 42)}
      gatewayUsage={unboundedGatewaySample()}
      activeProvider="claude"
      activeModel="gw-claude/claude-sonnet-4-5"
    />,
  );
  const button = getByRole('button', { name: 'Plan usage left' });
  assert.match(button.textContent ?? '', /12\.4 cr/);
  assert.doesNotMatch(button.textContent ?? '', /999/);
  assert.doesNotMatch(button.textContent ?? '', /100/);
  fireEvent.click(button);
  const panel = getByRole('menu', { name: 'Plan usage left' }).textContent ?? '';
  assert.match(panel, /12\.4 credits used this month/);
  assert.doesNotMatch(panel, /999/);
  assert.equal(queryByRole('progressbar'), null);
});

test('when another AI is active, an unbounded gateway shows monthly credits used under Other connected AIs', () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  const { getByRole } = render(
    <PlanUsageChip
      usage={usage(11, 42)}
      gatewayUsage={unboundedGatewaySample()}
      activeProvider="gemini"
      activeModel="gemini-3-pro"
    />,
  );
  const button = getByRole('button', { name: 'Plan usage left' });
  assert.match(button.getAttribute('title') ?? '', /Gate 12\.4 cr/);
  fireEvent.click(button);
  const panel = getByRole('menu', { name: 'Plan usage left' }).textContent ?? '';
  assert.match(panel, /Other connected AIs/);
  assert.match(panel, /12\.4 credits used this month/);
});
