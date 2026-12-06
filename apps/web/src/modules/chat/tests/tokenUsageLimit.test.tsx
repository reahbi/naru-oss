import assert from 'node:assert/strict';

import { render } from '@testing-library/react';
import { test } from 'vitest';

import '@/modules/i18n';
import TokenUsageSummary from '@/modules/chat/composer/TokenUsageSummary';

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
