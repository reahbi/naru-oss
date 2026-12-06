import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { runGitCommand } from '@/modules/worktrees/services/worktree-git.service.js';
import { getWorktreeStatus } from '@/modules/worktrees/services/worktree-status.service.js';
import { readLinkedWorktree } from '@/shared/utils.js';

const IDENTITY = ['-c', 'user.name=t', '-c', 'user.email=t@t'];

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
}

/** A real repository with one commit and a linked worktree whose start is recorded the way naru records it. */
async function withRepo(run: (dirs: { repo: string; worktree: string }) => Promise<void>) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'worktree-status-')));
  const repo = path.join(root, 'repo');
  const worktree = path.join(root, 'repo-worktrees', 'wt-1');
  try {
    execFileSync('git', ['init', '-q', '-b', 'main', repo], { stdio: 'ignore' });
    await writeFile(path.join(repo, 'a.txt'), 'one\n');
    git(repo, 'add', '-A');
    git(repo, ...IDENTITY, 'commit', '-q', '-m', 'init');
    git(repo, 'worktree', 'add', '-q', '-b', 'wt/1', worktree);
    git(repo, 'config', 'branch.wt/1.narubase', git(worktree, 'rev-parse', 'HEAD'));
    await run({ repo, worktree });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const status = (projectPath: string) => getWorktreeStatus({ projectPath }, { runGit: runGitCommand });

test('the original checkout and a folder outside git are not linked worktrees', async () => {
  await withRepo(async ({ repo }) => {
    assert.equal((await status(repo)).linked, false);
    assert.equal((await status(path.dirname(repo))).linked, false);
    assert.equal(await readLinkedWorktree(repo), null);
  });
});

test('readLinkedWorktree finds the original checkout and both branches without running git', async () => {
  await withRepo(async ({ repo, worktree }) => {
    assert.deepEqual(await readLinkedWorktree(worktree), { mainRoot: repo, branch: 'wt/1', baseBranch: 'main' });
  });
});

test('a worktree nobody has touched is neither changed nor merged', async () => {
  await withRepo(async ({ repo, worktree }) => {
    assert.deepEqual(await status(worktree), {
      linked: true,
      worktreePath: worktree,
      branch: 'wt/1',
      baseBranch: 'main',
      mainPath: repo,
      ahead: 0,
      behind: 0,
      uncommittedCount: 0,
      changedFileCount: 0,
      merged: false,
    });
  });
});

test('changed files are counted whether or not they are committed', async () => {
  await withRepo(async ({ worktree }) => {
    await writeFile(path.join(worktree, 'b.txt'), 'new\n');
    assert.deepEqual(
      (({ uncommittedCount, changedFileCount, ahead }) => ({ uncommittedCount, changedFileCount, ahead }))(await status(worktree)),
      { uncommittedCount: 1, changedFileCount: 1, ahead: 0 },
    );

    git(worktree, 'add', '-A');
    git(worktree, ...IDENTITY, 'commit', '-q', '-m', 'add b');
    await writeFile(path.join(worktree, 'a.txt'), 'changed\n');
    const after = await status(worktree);
    // b.txt is committed on the branch, a.txt is still uncommitted: two files differ from the original.
    assert.equal(after.ahead, 1);
    assert.equal(after.uncommittedCount, 1);
    assert.equal(after.changedFileCount, 2);
    assert.equal(after.merged, false);
  });
});

test('changes the original made since do not count as this worktree\'s', async () => {
  await withRepo(async ({ repo, worktree }) => {
    await writeFile(path.join(repo, 'c.txt'), 'elsewhere\n');
    git(repo, 'add', '-A');
    git(repo, ...IDENTITY, 'commit', '-q', '-m', 'original moved on');

    const result = await status(worktree);
    assert.equal(result.behind, 1);
    assert.equal(result.changedFileCount, 0);
    assert.equal(result.merged, false);
  });
});

test('work that has all landed in the original reads as merged', async () => {
  await withRepo(async ({ repo, worktree }) => {
    await writeFile(path.join(worktree, 'b.txt'), 'new\n');
    git(worktree, 'add', '-A');
    git(worktree, ...IDENTITY, 'commit', '-q', '-m', 'add b');
    git(repo, ...IDENTITY, 'merge', '-q', '--no-ff', 'wt/1', '-m', 'merge wt/1');

    const result = await status(worktree);
    assert.equal(result.ahead, 0);
    assert.equal(result.changedFileCount, 0);
    assert.equal(result.merged, true);
  });
});

test('a worktree naru did not start never claims to be merged', async () => {
  await withRepo(async ({ repo, worktree }) => {
    git(repo, 'config', '--unset', 'branch.wt/1.narubase');
    await writeFile(path.join(worktree, 'b.txt'), 'new\n');
    git(worktree, 'add', '-A');
    git(worktree, ...IDENTITY, 'commit', '-q', '-m', 'add b');
    git(repo, ...IDENTITY, 'merge', '-q', '--no-ff', 'wt/1', '-m', 'merge wt/1');

    assert.equal((await status(worktree)).merged, false);
  });
});
