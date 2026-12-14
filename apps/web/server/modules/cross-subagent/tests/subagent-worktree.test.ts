import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  deleteIsolatedBranch,
  finalizeIsolatedWorktree,
  prepareIsolatedWorktree,
  pruneOldIsolatedBranches,
  SCHEDULE_BRANCH_PREFIX,
} from '@/modules/cross-subagent/subagent-worktree.js';

function createTempGitRepo(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-wt-test-'));
  const repo = path.join(root, 'demo');
  fs.mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '-b', 'main'], { cwd: repo });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo });
  execFileSync('git', ['config', 'user.email', 'test@local'], { cwd: repo });
  fs.writeFileSync(path.join(repo, 'README.md'), 'hello\n');
  execFileSync('git', ['add', '.'], { cwd: repo });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repo });
  return repo;
}

test('T4: prepareIsolatedWorktree refuses non-git folder immediately', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-nongit-'));
  try {
    const res = await prepareIsolatedWorktree({ repoPath: dir, runId: 'xa_11111111', kind: 'xa' });
    assert.equal(res.ok, false);
    if (!res.ok) assert.match(res.error, /not a git repository/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('T4: worktree warns on dirty parent, auto-commits changes, removes folder, and keeps branch only when changed', async () => {
  const repo = createTempGitRepo();
  const parentRoot = path.dirname(repo);
  try {
    // Dirty parent file -> should be reported in parentDirtyCount
    fs.writeFileSync(path.join(repo, 'dirty.txt'), 'uncommitted\n');

    const prep = await prepareIsolatedWorktree({ repoPath: repo, runId: 'xa_abcdef12', kind: 'xa' });
    assert.equal(prep.ok, true);
    if (!prep.ok) return;
    assert.equal(prep.worktree.parentDirtyCount, 1);
    assert.equal(prep.worktree.branch, 'naru/xa-xa_abcdef12');
    assert.equal(fs.existsSync(prep.worktree.worktreePath), true);
    assert.equal(fs.existsSync(path.join(prep.worktree.worktreePath, 'dirty.txt')), false);

    // Write a new file inside the worktree without committing it manually
    fs.writeFileSync(path.join(prep.worktree.worktreePath, 'feature.txt'), 'new work\n');

    const fin = await finalizeIsolatedWorktree({
      repoRoot: prep.worktree.repoRoot,
      worktreePath: prep.worktree.worktreePath,
      branch: prep.worktree.branch,
      baseCommit: prep.worktree.baseCommit,
      label: 'build feature',
    });
    assert.equal(fin.cleanupStatus, 'cleaned');
    assert.equal(fin.commits, 1);
    assert.equal(fin.branchKept, true);
    assert.match(fin.diffStat ?? '', /feature\.txt/);
    // Worktree folder MUST be gone!
    assert.equal(fs.existsSync(prep.worktree.worktreePath), false);

    // Branch can be deleted cleanly via deleteIsolatedBranch
    const delRes = await deleteIsolatedBranch(repo, prep.worktree.branch);
    assert.equal(delRes.ok, true);
  } finally {
    fs.rmSync(parentRoot, { recursive: true, force: true });
  }
});

test('T4: zero-change worktree deletes both folder and branch automatically', async () => {
  const repo = createTempGitRepo();
  const parentRoot = path.dirname(repo);
  try {
    const prep = await prepareIsolatedWorktree({ repoPath: repo, runId: 'xa_00000001', kind: 'xa' });
    assert.equal(prep.ok, true);
    if (!prep.ok) return;

    const fin = await finalizeIsolatedWorktree({
      repoRoot: prep.worktree.repoRoot,
      worktreePath: prep.worktree.worktreePath,
      branch: prep.worktree.branch,
      baseCommit: prep.worktree.baseCommit,
      label: 'read only',
    });
    assert.equal(fin.cleanupStatus, 'cleaned');
    assert.equal(fin.commits, 0);
    assert.equal(fin.branchKept, false);
    assert.equal(fs.existsSync(prep.worktree.worktreePath), false);

    const branches = execFileSync('git', ['branch', '--list', prep.worktree.branch], { cwd: repo }).toString().trim();
    assert.equal(branches, '', 'empty branch was removed');
  } finally {
    fs.rmSync(parentRoot, { recursive: true, force: true });
  }
});

test('T5: pruneOldIsolatedBranches keeps only the newest 5 schedule branches', async () => {
  const repo = createTempGitRepo();
  const parentRoot = path.dirname(repo);
  try {
    const prefix = `${SCHEDULE_BRANCH_PREFIX}abc12345-`;
    for (let i = 1; i <= 7; i += 1) {
      execFileSync('git', ['branch', `${prefix}${i}`], { cwd: repo });
    }
    const removed = await pruneOldIsolatedBranches(repo, prefix, 5);
    assert.equal(removed, 2);
    const remaining = execFileSync('git', ['branch', '--list', `${prefix}*`], { cwd: repo })
      .toString()
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    assert.equal(remaining.length, 5);
  } finally {
    fs.rmSync(parentRoot, { recursive: true, force: true });
  }
});
