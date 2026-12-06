import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { buildWorktreeInstructions } from '@/modules/providers/list/claude/claude-worktree-instructions.js';

async function withRepo(run: (dirs: { repo: string; worktree: string }) => Promise<void>) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'worktree-instructions-')));
  const repo = path.join(root, 'repo');
  const worktree = path.join(root, 'repo-worktrees', 'wt-1');
  try {
    execFileSync('git', ['init', '-q', '-b', 'main', repo], { stdio: 'ignore' });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['worktree', 'add', '-q', '-b', 'wt/1', worktree], { cwd: repo, stdio: 'ignore' });
    await run({ repo, worktree });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('a turn in the original checkout gets no worktree instructions', async () => {
  await withRepo(async ({ repo }) => {
    assert.equal(await buildWorktreeInstructions(repo), null);
    assert.equal(await buildWorktreeInstructions(null), null);
  });
});

test('a turn in a worktree is told where the original is and how to merge into it', async () => {
  await withRepo(async ({ repo, worktree }) => {
    const instructions = await buildWorktreeInstructions(worktree);
    assert.ok(instructions);
    assert.match(instructions, new RegExp(`git -C "${repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}" merge --no-ff wt/1`));
    assert.match(instructions, /git merge main/);
    // The one thing it must not do: remove the folder it is running in.
    assert.match(instructions, /Do not delete this worktree/);
    assert.match(instructions, /Never stash, reset, check out/);
  });
});

test('a detached worktree has no branch to merge, so nothing is said', async () => {
  await withRepo(async ({ worktree }) => {
    execFileSync('git', ['checkout', '-q', '--detach'], { cwd: worktree, stdio: 'ignore' });
    assert.equal(await buildWorktreeInstructions(worktree), null);
  });
});
