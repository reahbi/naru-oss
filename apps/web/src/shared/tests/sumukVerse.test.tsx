import assert from 'node:assert/strict';

import { renderHook } from '@testing-library/react';
import React from 'react';
import { beforeEach, test } from 'vitest';

import { SUMUK_VERSES, useSumukVerse } from '../ui/SumukArt';

/**
 * The first screen shows one inscription at a time and takes them in turn, one per
 * visit (the user, 2026-11-11: "두 개 있는 건 적절하지 않아… 교대로 나오는 거지").
 */
beforeEach(() => window.localStorage.clear());

test('each visit to the first screen gets the next inscription', () => {
  const seen = [0, 1, 2, 3].map(() => {
    const { result, unmount } = renderHook(() => useSumukVerse());
    const key = result.current.key;
    unmount();
    return key;
  });
  assert.deepEqual(seen, ['scholar', 'water', 'scholar', 'water']);
});

test('a re-render or a doubled render does not skip a turn', () => {
  const first = renderHook(() => useSumukVerse(), { wrapper: React.StrictMode });
  first.rerender();
  assert.equal(first.result.current.key, 'scholar');
  first.unmount();
  const second = renderHook(() => useSumukVerse(), { wrapper: React.StrictMode });
  assert.equal(second.result.current.key, 'water');
});

test('a broken stored value falls back to the first inscription', () => {
  window.localStorage.setItem('naru-sumuk-verse', 'not-a-number');
  const { result } = renderHook(() => useSumukVerse());
  assert.equal(result.current.key, SUMUK_VERSES[0].key);
});
