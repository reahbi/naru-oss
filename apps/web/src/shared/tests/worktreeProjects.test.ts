import assert from 'node:assert/strict';

import { test } from 'vitest';

import type { Project } from '@/shared/types';
import {
  canStartInWorktree,
  getStartInWorktree,
  getStartInWorktreeName,
  isBranchSafeWorktreeName,
  setStartInWorktree,
  setStartInWorktreeName,
} from '@/shared/startInWorktree';
import { nestWorktreeProjects, worktreeLabel } from '@/shared/worktreeProjects';

/**
 * naru: a git worktree is a project of its own underneath, and the sidebar
 * draws it inside the repository it was made from.
 */

const project = (projectId: string, overrides: Partial<Project> = {}): Project => ({
  projectId,
  displayName: projectId,
  fullPath: `/work/${projectId}`,
  ...overrides,
});

const repo = project('repo', { isGitRoot: true });
const worktree = project('wt', { displayName: 'repo · 메뉴 개선', isGitRoot: true, worktreeOf: { projectId: 'repo', branch: 'wt/1' } });
const other = project('other');

test('worktrees leave the top level and line up under their repository', () => {
  const nesting = nestWorktreeProjects([repo, worktree, other], [repo, worktree, other]);

  assert.deepEqual(nesting.topLevel.map((entry) => entry.projectId), ['repo', 'other']);
  assert.deepEqual(nesting.childrenByParent.get('repo')?.map((entry) => entry.projectId), ['wt']);
});

test('a list without worktrees is handed back as it came', () => {
  const visible = [repo, other];
  assert.equal(nestWorktreeProjects(visible, visible).topLevel, visible);
});

test('a worktree stays a row of its own while a search hides its repository', () => {
  const nesting = nestWorktreeProjects([repo, worktree, other], [worktree]);

  assert.deepEqual(nesting.topLevel.map((entry) => entry.projectId), ['wt']);
  assert.equal(nesting.childrenByParent.size, 0);
});

test('a repository found by a search still shows the worktrees the search did not match', () => {
  const nesting = nestWorktreeProjects([repo, worktree, other], [repo]);

  assert.deepEqual(nesting.childrenByParent.get('repo')?.map((entry) => entry.projectId), ['wt']);
});

test('the repository prefix is dropped from a worktree name shown under it', () => {
  assert.equal(worktreeLabel(worktree, repo), '메뉴 개선');
  // The repository was renamed in the sidebar; the worktree still carries the folder name.
  assert.equal(worktreeLabel(worktree, project('repo', { displayName: '내 저장소', fullPath: 'C:\\work\\repo' })), '메뉴 개선');
  assert.equal(worktreeLabel(project('wt', { displayName: '따로 붙인 이름' }), repo), '따로 붙인 이름');
});

test('a worktree is offered to Claude, Codex and Gemini in a checkout that is not one already', () => {
  assert.equal(canStartInWorktree(repo, 'claude'), true);
  assert.equal(canStartInWorktree(repo, 'codex'), true);
  assert.equal(canStartInWorktree(repo, 'gemini'), true);
  assert.equal(canStartInWorktree(repo, 'opencode'), false);
  assert.equal(canStartInWorktree(worktree, 'claude'), false);
  // An older server does not say whether the folder is a git checkout.
  assert.equal(canStartInWorktree(other, 'claude'), false);
  assert.equal(canStartInWorktree(null, 'claude'), false);
});

test('a typed name is said to name the branch only when it would', () => {
  for (const name of ['menu-fix', 'feature/menu.v2', 'Fix_123']) assert.equal(isBranchSafeWorktreeName(name), true, name);
  for (const name of ['메뉴 개선', 'menu fix', '-menu', 'menu/', 'a..b', 'a//b', '.hidden', 'x.lock', '']) {
    assert.equal(isBranchSafeWorktreeName(name), false, name);
  }
});

test('choosing not to use a worktree forgets the name typed for it', () => {
  setStartInWorktree(true);
  setStartInWorktreeName('메뉴 개선');
  assert.equal(getStartInWorktreeName(), '메뉴 개선');

  setStartInWorktree(false);

  assert.equal(getStartInWorktree(), false);
  assert.equal(getStartInWorktreeName(), '');
});
