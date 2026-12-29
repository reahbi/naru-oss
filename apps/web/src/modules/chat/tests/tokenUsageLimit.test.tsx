import assert from 'node:assert/strict';

import { fireEvent, render } from '@testing-library/react';
import { test } from 'vitest';

import '@/modules/i18n';
import TokenUsageSummary, { autoCompactRange } from '@/modules/chat/composer/TokenUsageSummary';
import { autoCompactSendOption, readAutoCompactOverrides } from '@/shared/autoCompactOverrides';
import { writeUserPreference } from '@/shared/userSettings';

/** naru: the composer's token count also shows how big this session's context window is. */

test('shows the window size next to the tokens used', () => {
  const { getByRole } = render(<TokenUsageSummary usage={{ used: 124_000, total: 200_000 }} />);
  const button = getByRole('button');
  assert.match(button.textContent ?? '', /124K \/ 200K/);
  assert.match(button.getAttribute('title') ?? '', /124,?000 tokens used of 200K \(62%\)/);
});

test('turns amber, then red, as the window fills', () => {
  const amber = render(<TokenUsageSummary usage={{ used: 160_000, total: 200_000 }} />);
  assert.ok(amber.container.querySelector('.text-amber-600'));
  amber.unmount();
  const red = render(<TokenUsageSummary usage={{ used: 185_000, total: 200_000 }} />);
  assert.ok(red.container.querySelector('.text-red-600'));
});

test('without a reported window it shows the count alone', () => {
  const { getByRole } = render(<TokenUsageSummary usage={{ used: 5_000 }} />);
  assert.doesNotMatch(getByRole('button').textContent ?? '', /\//);
});

test('measures against where the AI compacts, not the raw window, when the server says', () => {
  const { getByRole } = render(
    <TokenUsageSummary usage={{ used: 483_500, total: 1_000_000, autoCompactAt: 967_000 }} />,
  );
  const button = getByRole('button');
  assert.match(button.textContent ?? '', /484K \/ 967K/);
  assert.match(button.getAttribute('title') ?? '', /of 967K before auto-compact \(50%, model window 1\.0M\)/);
});

/* naru (2026-12-07): clicking the meter explains it and moves the compaction point. */

test('the compaction point can move within what each AI accepts', () => {
  // Claude: a 100K–1M compaction window, 33K above the point.
  assert.deepEqual(autoCompactRange('claude', 1_000_000), { min: 70_000, max: 967_000 });
  // Codex: up to 90% of the resolved window, which the reported one is 95% of.
  assert.deepEqual(autoCompactRange('codex', 258_400), { min: 50_000, max: 240_000 });
  // Gemini: agy 1.6.0+ honours AGY_CLI_AUTO_COMPACT_OVERRIDE in ACP up to 75% of the window.
  assert.deepEqual(autoCompactRange('gemini', 1_048_576), { min: 50_000, max: 780_000 });
  assert.equal(autoCompactRange('cursor', 200_000), null);
  assert.equal(autoCompactRange('claude', 0), null);
});

test('the panel shows used, compaction point and window, and a pick is kept per model', async () => {
  writeUserPreference('autoCompactOverrides', {});
  const { getByRole, findByRole, getByText } = render(
    <TokenUsageSummary
      usage={{ used: 297_000, total: 1_000_000, autoCompactAt: 367_000 }}
      provider="claude"
      model="opus[1m]"
      modelLabel="Opus 5.5 (1M)"
    />,
  );
  const button = getByRole('button');
  assert.match(button.textContent ?? '', /297K \/ 367K/);
  assert.match(button.textContent ?? '', /auto-compact/);
  fireEvent.click(button);
  const panel = await findByRole('menu');
  assert.match(panel.textContent ?? '', /Auto-compacts at\s*367K/);
  assert.match(panel.textContent ?? '', /Model's context window\s*1\.0M/);
  assert.ok(getByText(/Opus 5\.5 \(1M\) · from your next message/));

  const slider = getByRole('slider');
  fireEvent.change(slider, { target: { value: '600000' } });
  assert.deepEqual(readAutoCompactOverrides(), { 'claude:opus[1m]': 600_000 });
  // The chip measures against the pick before the next turn reports it.
  assert.match(button.textContent ?? '', /297K \/ 600K/);

  fireEvent.click(getByRole('button', { name: 'Use default' }));
  assert.deepEqual(readAutoCompactOverrides(), {});
  assert.equal(autoCompactSendOption('claude', 'opus[1m]'), 0);
  assert.equal(autoCompactSendOption('cursor', 'auto'), undefined);
});

test('an AI that cannot move its compaction point says so', async () => {
  const { getByRole, findByRole } = render(
    <TokenUsageSummary usage={{ used: 10_000, total: 200_000 }} provider="cursor" model="auto" />,
  );
  fireEvent.click(getByRole('button'));
  const panel = await findByRole('menu');
  assert.match(panel.textContent ?? '', /can't be changed/);
  assert.equal(panel.querySelector('input[type="range"]'), null);
  assert.equal(panel.querySelector('[data-naru="context-panel-compact-now"]'), null);
});

test('the context panel exposes a one-click compact button when supported and disables it while running', async () => {
  let compacted = 0;
  const { getByRole, findByRole, rerender } = render(
    <TokenUsageSummary
      usage={{ used: 300_000, total: 1_000_000, autoCompactAt: 367_000 }}
      provider="claude"
      model="opus[1m]"
      onCompactNow={() => { compacted += 1; }}
      compactDisabledReason={null}
    />,
  );
  fireEvent.click(getByRole('button'));
  const panel = await findByRole('menu');
  const compactButton = panel.querySelector('[data-naru="context-panel-compact-now"]') as HTMLButtonElement | null;
  assert.ok(compactButton);
  assert.equal(compactButton.disabled, false);
  fireEvent.click(compactButton);
  assert.equal(compacted, 1);

  rerender(
    <TokenUsageSummary
      usage={{ used: 300_000, total: 1_000_000, autoCompactAt: 367_000 }}
      provider="claude"
      model="opus[1m]"
      onCompactNow={() => { compacted += 1; }}
      compactDisabledReason="running"
    />,
  );
  fireEvent.click(getByRole('button'));
  const runningPanel = await findByRole('menu');
  const disabledButton = runningPanel.querySelector('[data-naru="context-panel-compact-now"]') as HTMLButtonElement | null;
  assert.ok(disabledButton);
  assert.equal(disabledButton.disabled, true);
});

test('Gemini shows agy\'s estimated default and lets the user move the compaction point up to 75%', async () => {
  writeUserPreference('autoCompactOverrides', {});
  const { getByRole, findByRole } = render(
    <TokenUsageSummary
      usage={{ used: 493_000, total: 1_048_576, autoCompactAt: 512_000, autoCompactEstimated: true }}
      provider="gemini"
      model="gemini-4-neon"
      modelLabel="Gemini 4 Neon"
    />,
  );
  const button = getByRole('button');
  assert.match(button.textContent ?? '', /493K \/ ~512K/);
  fireEvent.click(button);
  const panel = await findByRole('menu');
  assert.match(panel.textContent ?? '', /Auto-compacts at \(est\.\)\s*~512K/);

  const slider = getByRole('slider');
  assert.equal(slider.getAttribute('min'), '50000');
  assert.equal(slider.getAttribute('max'), '780000');
  fireEvent.change(slider, { target: { value: '600000' } });
  assert.deepEqual(readAutoCompactOverrides(), { 'gemini:gemini-4-neon': 600_000 });
  assert.match(button.textContent ?? '', /493K \/ 600K/);
  assert.doesNotMatch(button.textContent ?? '', /~600K/);
  assert.equal(autoCompactSendOption('gemini', 'gemini-4-neon'), 600_000);

  fireEvent.click(getByRole('button', { name: 'Use default' }));
  assert.deepEqual(readAutoCompactOverrides(), {});
  assert.equal(autoCompactSendOption('gemini', 'gemini-4-neon'), 0);
});
