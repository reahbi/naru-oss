import assert from 'node:assert/strict';

import { test } from 'vitest';

import {
  insertIndexAt,
  moveId,
  orderUpdates,
  sameMembers,
  sameOrder,
} from '@/modules/sidebar/utils/projectReorder';

/**
 * `moveId`'s target is an index into the section's *other* rows, which is what
 * both callers produce: the pointer counts the middles it has passed, and a
 * keyboard move is the row's own index ±1.
 */
test('a project moves to any position in its section', () => {
  const ids = ['a', 'b', 'c', 'd'];

  assert.deepEqual(moveId(ids, 'a', 0), ids, 'dropped where it already was');
  assert.deepEqual(moveId(ids, 'a', 1), ['b', 'a', 'c', 'd'], 'one down');
  assert.deepEqual(moveId(ids, 'a', 3), ['b', 'c', 'd', 'a'], 'to the end');
  assert.deepEqual(moveId(ids, 'd', 3), ids, 'dropped where it already was');
  assert.deepEqual(moveId(ids, 'd', 2), ['a', 'b', 'd', 'c'], 'one up');
  assert.deepEqual(moveId(ids, 'c', 0), ['c', 'a', 'b', 'd'], 'to the top');
  assert.deepEqual(moveId(ids, 'c', 99), ['a', 'b', 'd', 'c'], 'past the end is clamped');
  assert.deepEqual(moveId(ids, 'c', -3), ['c', 'a', 'b', 'd'], 'above the top is clamped');
  assert.deepEqual(moveId(ids, 'z', 1), ids, 'a project that is not in the section');
});

test('the drop lands past every row middle the pointer has passed', () => {
  // Rows 40px tall from y=100: middles at 120, 160, 200.
  const midpoints = [120, 160, 200];

  assert.equal(insertIndexAt(0, midpoints), 0, 'above the list');
  assert.equal(insertIndexAt(119, midpoints), 0);
  assert.equal(insertIndexAt(121, midpoints), 1);
  assert.equal(insertIndexAt(190, midpoints), 2);
  assert.equal(insertIndexAt(9999, midpoints), 3, 'below the list');
  assert.equal(
    insertIndexAt(150, [120, Number.POSITIVE_INFINITY, 200]),
    1,
    'a row that could not be measured never pulls the drop above it',
  );
});

test('only the projects whose number changed are written back', () => {
  const current = new Map<string, number | null>([['a', 0], ['b', null], ['c', 5]]);
  const updates = orderUpdates(['c', 'a', 'b'], (id) => current.get(id) ?? null);

  assert.deepEqual(updates, [
    { projectId: 'c', sortOrder: 0 },
    { projectId: 'a', sortOrder: 1 },
    { projectId: 'b', sortOrder: 2 },
  ]);
  assert.deepEqual(
    orderUpdates(['a', 'b'], () => 0),
    [{ projectId: 'b', sortOrder: 1 }],
    'the row already holding its number is left alone',
  );
  assert.deepEqual(orderUpdates([], () => null), []);
});

test('a dropped order is only applied to the same set of projects', () => {
  assert.equal(sameOrder(['a', 'b'], ['a', 'b']), true);
  assert.equal(sameOrder(['a', 'b'], ['b', 'a']), false);
  assert.equal(sameOrder(['a'], ['a', 'b']), false);

  assert.equal(sameMembers(['a', 'b'], ['b', 'a']), true);
  assert.equal(sameMembers(['a', 'b'], ['a', 'c']), false, 'a project left the section');
  assert.equal(sameMembers(['a'], ['a', 'b']), false, 'a project joined the section');
});
