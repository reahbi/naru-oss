import assert from 'node:assert/strict';

import { renderHook } from '@testing-library/react';
import { test } from 'vitest';

import type { Project, SessionWithProvider, SessionWorkTree } from '@/shared/types';
import { groupSessionsByWorktree, sameWorktreePath } from '@/shared/worktreeProjects';
import { useHeldWorkTrees } from '@/modules/sidebar/hooks/useHeldWorkTrees';

/**
 * naru: a conversation Claude took into a worktree by itself is listed under
 * that worktree, without making the list longer for a worktree of one.
 */

const tree = (name: string, path: string): SessionWorkTree => ({ name, path, branch: name });
const VECTOR = tree('vector-score-p0', '/work/repo-vector-score-p0');
const HOMR = tree('homr-staves', '/work/repo-homr-staves');
const APP = { projectId: 'wt', fullPath: '/work/repo-worktrees/review', worktreeOf: { projectId: 'repo', branch: 'wt/1' } } as unknown as Project;

const session = (id: string, workTree: SessionWorkTree | null = null) =>
  ({ id, summary: id, __provider: 'claude', workTree }) as unknown as SessionWithProvider;
const live = (s: SessionWithProvider) => s.workTree ?? null;
const ids = (list: SessionWithProvider[]) => list.map((s) => s.id);

test('two conversations in the same worktree of Claude\'s get a heading; a lone one stays under the original', () => {
  const sessions = [session('a', VECTOR), session('b', HOMR), session('c'), session('d', VECTOR)];

  const split = groupSessionsByWorktree(sessions, [], live);

  assert.deepEqual(ids(split.original), ['b', 'c']);
  assert.equal(split.borrowed.length, 1);
  assert.deepEqual({ ...split.borrowed[0], sessions: ids(split.borrowed[0].sessions) }, {
    path: VECTOR.path, label: 'vector-score-p0', sessions: ['a', 'd'],
  });
});

test('a conversation working in one of the app\'s worktrees joins that group even alone', () => {
  const sessions = [session('a', tree('review', '/work/repo-worktrees/review/')), session('b')];

  const split = groupSessionsByWorktree(sessions, [APP], live);

  assert.deepEqual(ids(split.original), ['b']);
  assert.deepEqual(ids(split.intoWorktree.get('wt') ?? []), ['a']);
  assert.equal(split.borrowed.length, 0);
});

test('when nothing moves the original list is handed back as is', () => {
  const sessions = [session('a', VECTOR), session('b')];

  assert.equal(groupSessionsByWorktree(sessions, [], live).original, sessions);
});

test('Windows paths match whatever the slashes and the drive letter\'s case', () => {
  assert.ok(sameWorktreePath('C:\\work\\repo-x', 'c:/work/repo-x/'));
  assert.ok(!sameWorktreePath('/work/Repo-x', '/work/repo-x'));
  assert.ok(!sameWorktreePath(null, '/work/repo-x'));

  const sessions = [session('a', tree('x', 'C:\\work\\repo-x')), session('b', tree('x', 'c:/work/repo-x'))];
  assert.deepEqual(ids(groupSessionsByWorktree(sessions, [], live).borrowed[0].sessions), ['a', 'b']);
});

test('a running conversation keeps its place until its turn ends', () => {
  const { result } = renderHook(() => useHeldWorkTrees());
  const place = result.current;

  assert.equal(place(session('a'), false), null);
  // Claude branched off mid-turn: the row stays where it was…
  assert.equal(place(session('a', VECTOR), true), null);
  // …and moves once the turn is over.
  assert.equal(place(session('a', VECTOR), false), VECTOR);
  // Back in the original mid-turn: still under the worktree until it ends.
  assert.equal(place(session('a'), true), VECTOR);
  assert.equal(place(session('a'), false), null);
});

test('a conversation first seen running is placed where it is now', () => {
  const { result } = renderHook(() => useHeldWorkTrees());

  assert.equal(result.current(session('b', HOMR), true), HOMR);
});
