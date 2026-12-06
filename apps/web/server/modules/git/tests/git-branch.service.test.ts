import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import { AppError } from '@/shared/utils.js';
import {
  deleteLocalBranch,
  deleteLocalBranches,
  listLocalBranchDetails,
  parseGitBranchList,
} from '../git-branch.service.js';

const execFileAsync = promisify(execFile);

test('listLocalBranchDetails parses real git for-each-ref output and merged/worktree status', async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'naru-branch-test-'));
  const repoDir = path.join(tempRoot, 'repo');
  const wtDir = path.join(tempRoot, 'repo-wt');
  const runRealGit = async (command: string, args: string[], options?: { cwd?: string }) => {
    const { stdout, stderr } = await execFileAsync(command, args, { cwd: options?.cwd });
    return { stdout: String(stdout), stderr: String(stderr) };
  };

  try {
    await fs.mkdir(repoDir, { recursive: true });
    await runRealGit('git', ['init', '-b', 'main'], { cwd: repoDir });
    await runRealGit('git', ['config', 'user.name', 'Test'], { cwd: repoDir });
    await runRealGit('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
    await fs.writeFile(path.join(repoDir, 'a.txt'), 'v1\n');
    await runRealGit('git', ['add', '.'], { cwd: repoDir });
    await runRealGit('git', ['commit', '-m', 'Initial commit'], { cwd: repoDir });
    await runRealGit('git', ['branch', 'already-merged'], { cwd: repoDir });
    await runRealGit('git', ['worktree', 'add', '-b', 'wt-branch', wtDir], { cwd: repoDir });

    const details = await listLocalBranchDetails({ projectPath: repoDir, runCommand: runRealGit });
    const main = details.find((b) => b.name === 'main');
    const merged = details.find((b) => b.name === 'already-merged');
    const wt = details.find((b) => b.name === 'wt-branch');

    assert.equal(main?.isCurrent, true);
    assert.equal(main?.lastCommitSubject, 'Initial commit');
    assert.equal(merged?.isMerged, true);
    assert.equal(merged?.worktreePath, null);
    assert.ok(wt?.worktreePath);
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test('parseGitBranchList strips both current (* ) and linked-worktree (+ ) markers and ignores detached HEAD', () => {
  const output = [
    '+ i18n-en-ko',
    '  kiro-acp-provider',
    '* main',
    '  (HEAD detached at eb2bc57)',
    '  remotes/origin/HEAD -> origin/main',
    '  remotes/origin/i18n-en-ko',
    '  remotes/origin/main',
    '  remotes/origin/release/v2',
  ].join('\n');

  const parsed = parseGitBranchList(output);

  assert.deepEqual(parsed.localBranches, ['i18n-en-ko', 'kiro-acp-provider', 'main']);
  assert.deepEqual(parsed.remoteBranches, ['release/v2']);
  assert.deepEqual(parsed.branches, ['i18n-en-ko', 'kiro-acp-provider', 'main', 'release/v2']);
  assert.deepEqual(parsed.remoteRefs, ['origin/i18n-en-ko', 'origin/main', 'origin/release/v2']);
});

test('listLocalBranchDetails reports current, merged, linked worktree and latest commit metadata', async () => {
  const sep = '\x1f';
  const details = await listLocalBranchDetails({
    projectPath: '/workspace/repo',
    runCommand: async (_command, args) => {
      if (args[0] === 'for-each-ref') {
        return {
          stdout: [
            ['feature/done', '', '2026-12-03T10:00:00+09:00', 'Finish task'].join(sep),
            ['main', '*', '2026-12-04T09:00:00+09:00', 'Latest main'].join(sep),
            ['i18n-en-ko', '+', '2026-12-04T08:00:00+09:00', 'Translate UI'].join(sep),
            ['wip/idea', '', '2026-12-02T07:00:00+09:00', 'Experiment'].join(sep),
          ].join('\n'),
          stderr: '',
        };
      }
      if (args[0] === 'branch' && args[1] === '--merged') {
        return {
          stdout: ['* main', '  feature/done'].join('\n'),
          stderr: '',
        };
      }
      if (args[0] === 'worktree' && args[1] === 'list') {
        return {
          stdout: [
            'worktree /workspace/repo',
            'HEAD 1111',
            'branch refs/heads/main',
            '',
            'worktree /workspace/repo-worktrees/i18n',
            'HEAD 2222',
            'branch refs/heads/i18n-en-ko',
            '',
          ].join('\n'),
          stderr: '',
        };
      }
      return { stdout: '', stderr: '' };
    },
  });

  assert.equal(details[0].name, 'main');
  assert.equal(details[0].isCurrent, true);
  assert.equal(details[0].isMerged, false);
  assert.equal(details[0].worktreePath, null);

  const done = details.find((item) => item.name === 'feature/done');
  assert.deepEqual(done, {
    name: 'feature/done',
    isCurrent: false,
    isMerged: true,
    worktreePath: null,
    lastCommitDate: '2026-12-03T10:00:00+09:00',
    lastCommitSubject: 'Finish task',
  });

  const linked = details.find((item) => item.name === 'i18n-en-ko');
  assert.equal(linked?.worktreePath?.replace(/\\/g, '/'), '/workspace/repo-worktrees/i18n');
  assert.equal(linked?.isMerged, false);

  const wip = details.find((item) => item.name === 'wip/idea');
  assert.equal(wip?.isMerged, false);
  assert.equal(wip?.worktreePath, null);
});

test('deleteLocalBranch classifies unmerged and worktree-checked-out errors cleanly', async () => {
  const unmergedError = Object.assign(new Error('Command failed'), {
    stderr: "error: The branch 'wip' is not fully merged.",
  });
  await assert.rejects(
    deleteLocalBranch({
      projectPath: '/workspace/repo',
      branch: 'wip',
      force: false,
      runCommand: async (_command, args) => {
        if (args.includes('--show-current')) return { stdout: 'main\n', stderr: '' };
        throw unmergedError;
      },
    }),
    (error: unknown) =>
      error instanceof AppError && error.code === 'GIT_BRANCH_NOT_MERGED' && error.statusCode === 409,
  );

  const worktreeError = Object.assign(new Error('Command failed'), {
    stderr: "error: cannot delete branch 'i18n' used by worktree at '/workspace/wt'",
  });
  await assert.rejects(
    deleteLocalBranch({
      projectPath: '/workspace/repo',
      branch: 'i18n',
      force: true,
      runCommand: async (_command, args) => {
        if (args.includes('--show-current')) return { stdout: 'main\n', stderr: '' };
        throw worktreeError;
      },
    }),
    (error: unknown) =>
      error instanceof AppError && error.code === 'GIT_BRANCH_IN_WORKTREE' && error.statusCode === 409,
  );
});

test('deleteLocalBranches deletes eligible branches and reports partial failures', async () => {
  const result = await deleteLocalBranches({
    projectPath: '/workspace/repo',
    branches: ['merged-1', 'main', 'merged-2'],
    force: false,
    runCommand: async (_command, args) => {
      if (args.includes('--show-current')) return { stdout: 'main\n', stderr: '' };
      return { stdout: `Deleted ${args[args.length - 1]}\n`, stderr: '' };
    },
  });

  assert.deepEqual(result.deleted, ['merged-1', 'merged-2']);
  assert.equal(result.failed.length, 1);
  assert.equal(result.failed[0].branch, 'main');
  assert.equal(result.failed[0].code, 'GIT_CURRENT_BRANCH_DELETE');
});

test('deleteLocalBranch uses safe deletion by default', async () => {
  const commands: string[][] = [];
  const output = await deleteLocalBranch({
    projectPath: '/workspace/repo',
    branch: 'feature/safe-delete',
    force: false,
    runCommand: async (_command, args) => {
      commands.push(args);
      return {
        stdout: args.includes('--show-current') ? 'main\n' : 'Deleted branch feature/safe-delete.\n',
        stderr: '',
      };
    },
  });

  assert.equal(output, 'Deleted branch feature/safe-delete.\n');
  assert.deepEqual(commands, [
    ['branch', '--show-current'],
    ['branch', '-d', '--', 'feature/safe-delete'],
  ]);
});

test('deleteLocalBranch uses force deletion only when requested', async () => {
  const commands: string[][] = [];
  await deleteLocalBranch({
    projectPath: '/workspace/repo',
    branch: 'feature/unmerged',
    force: true,
    runCommand: async (_command, args) => {
      commands.push(args);
      return { stdout: args.includes('--show-current') ? 'main\n' : '', stderr: '' };
    },
  });

  assert.deepEqual(commands, [
    ['branch', '--show-current'],
    ['branch', '-D', '--', 'feature/unmerged'],
  ]);
});

test('deleteLocalBranch refuses to delete the current branch even when forced', async () => {
  await assert.rejects(
    deleteLocalBranch({
      projectPath: '/workspace/repo',
      branch: 'feature/current',
      force: true,
      runCommand: async () => ({ stdout: 'feature/current\n', stderr: '' }),
    }),
    (error: unknown) => {
      assert.equal((error as { code?: string }).code, 'GIT_CURRENT_BRANCH_DELETE');
      assert.equal((error as { statusCode?: number }).statusCode, 400);
      return true;
    },
  );
});
