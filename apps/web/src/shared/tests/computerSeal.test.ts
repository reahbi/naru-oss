import assert from 'node:assert/strict';
import { test } from 'vitest';

import { computerSeal } from '@/shared/computerSeal';

test('a computer without a set syllable shows the first letter of its name', () => {
  assert.equal(computerSeal('studio-mac'), 'S');
});

test('a computer without one falls back to its first letter', () => {
  assert.equal(computerSeal('office-pc'), 'O');
  assert.equal(computerSeal('  '), '?');
});

test('a syllable set on the hub wins for that computer only', () => {
  const custom = { RM: '솔' };
  assert.equal(computerSeal('RM', custom), '솔');
  assert.equal(computerSeal('DESKTOP-ABC1234', custom), 'D');
});
