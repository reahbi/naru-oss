import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildWorktreeBranchName,
  buildWorktreeLabel,
  normalizeWorktreeName,
  startWorktree,
  worktreeNameAsBranch,
} from '@/modules/worktrees/services/worktree-start.service.js';
import type { CreateWorktreeInput, GitCommandResult } from '@/shared/types.js';
import { worktreeLabelMarker } from '@/shared/utils.js';

const PORCELAIN = [
  'worktree /home/user/repo',
  'HEAD 1111111111111111111111111111111111111111',
  'branch refs/heads/main',
  '',
].join('\n');

const NOW = new Date(2026, 10, 11, 14, 5);

type RecordedCall = { args: string[]; cwd: string };

function createFakeRunner(existingBranches: string[] = []) {
  const calls: RecordedCall[] = [];
  const runner = async (args: string[], cwd: string): Promise<GitCommandResult> => {
    calls.push({ args, cwd });
    if (args[0] === 'worktree' && args[1] === 'list') return { stdout: PORCELAIN, stderr: '' };
    if (args[0] === 'branch' && args[1] === '--list') {
      return { stdout: existingBranches.filter((branch) => branch === args[2]).join('\n'), stderr: '' };
    }
    if (args[0] === 'rev-parse') return { stdout: 'abc1234\n', stderr: '' };
    return { stdout: '', stderr: '' };
  };
  return { calls, runner };
}

function createAndOpenRecorder() {
  const inputs: CreateWorktreeInput[] = [];
  const createAndOpen = async (input: CreateWorktreeInput) => {
    inputs.push(input);
    return {
      worktreePath: `/home/user/repo-worktrees/${input.branch.replace('/', '-')}`,
      branch: input.branch,
      createdBranch: true,
      project: {
        projectId: 'worktree-project',
        path: '/home/user/repo-worktrees/x',
        fullPath: '/home/user/repo-worktrees/x',
        displayName: input.displayName ?? '',
        isStarred: false,
        sessions: [] as [],
        sessionMeta: { hasMore: false as const, total: 0 as const },
      },
    };
  };
  return { inputs, createAndOpen };
}

test('the branch is named after the minute, and counted up when that minute is taken', () => {
  assert.equal(buildWorktreeBranchName(NOW), 'wt/1111-1405');
  assert.equal(buildWorktreeBranchName(NOW, 1), 'wt/1111-1405-2');
});

test('the label is the opening of the request on one line', () => {
  assert.equal(buildWorktreeLabel('  세션 줄을\n오른쪽 클릭하면   메뉴가 뜨게 해 줘 그리고 나머지도 정리해 줘  '), '세션 줄을 오른쪽 클릭하면 메뉴가 뜨게 해…');
  assert.equal(buildWorktreeLabel('짧은 요청'), '짧은 요청');
  assert.equal(buildWorktreeLabel(null), '');
});

test('startWorktree names the branch and the project itself and starts from the original checkout', async () => {
  const { calls, runner } = createFakeRunner();
  const { inputs, createAndOpen } = createAndOpenRecorder();

  const result = await startWorktree(
    { projectPath: '/home/user/repo', label: '메뉴 개선' },
    { runGit: runner, createAndOpen, now: () => NOW },
  );

  assert.deepEqual(inputs, [{
    projectPath: '/home/user/repo',
    branch: 'wt/1111-1405',
    baseBranch: null,
    displayName: 'repo · 메뉴 개선',
  }]);
  assert.equal(result.branch, 'wt/1111-1405');
  // Where it started is kept in the branch's config, read later to tell "merged" from "untouched".
  assert.deepEqual(
    calls.find((call) => call.args[0] === 'config' && call.args[1].endsWith('.narubase')),
    { args: ['config', 'branch.wt/1111-1405.narubase', 'abc1234'], cwd: '/home/user/repo' },
  );
  // And the name is marked as naru's own, so the conversation's title may replace it later.
  assert.deepEqual(
    calls.find((call) => call.args[0] === 'config' && call.args[1].endsWith('.narulabel')),
    { args: ['config', 'branch.wt/1111-1405.narulabel', worktreeLabelMarker('repo · 메뉴 개선')], cwd: '/home/user/repo' },
  );
});

test('startWorktree skips branch names that already exist', async () => {
  const { runner } = createFakeRunner(['wt/1111-1405', 'wt/1111-1405-2']);
  const { inputs, createAndOpen } = createAndOpenRecorder();

  await startWorktree({ projectPath: '/home/user/repo', label: '' }, { runGit: runner, createAndOpen, now: () => NOW });

  assert.equal(inputs[0].branch, 'wt/1111-1405-3');
  // Without a request to name it after, the branch name stands in.
  assert.equal(inputs[0].displayName, 'repo · wt/1111-1405-3');
});

test('a worktree that cannot record its start is still returned', async () => {
  const { runner } = createFakeRunner();
  const failing = async (args: string[], cwd: string) => {
    if (args[0] === 'config') throw new Error('config is locked');
    return runner(args, cwd);
  };
  const { createAndOpen } = createAndOpenRecorder();

  const result = await startWorktree({ projectPath: '/home/user/repo', label: 'x' }, { runGit: failing, createAndOpen, now: () => NOW });

  assert.equal(result.project.projectId, 'worktree-project');
});

test('a typed name is tidied to one line, and is a branch name only when git would take it', () => {
  assert.equal(normalizeWorktreeName('  메뉴   개선\n작업 '), '메뉴 개선 작업');
  assert.equal(normalizeWorktreeName(null), '');
  assert.equal(normalizeWorktreeName('가'.repeat(80)).length, 60);
  assert.equal(worktreeNameAsBranch('menu-fix'), 'menu-fix');
  assert.equal(worktreeNameAsBranch('feature/menu.v2'), 'feature/menu.v2');
  assert.equal(worktreeNameAsBranch('메뉴 개선'), null);
  assert.equal(worktreeNameAsBranch('menu fix'), null);
  assert.equal(worktreeNameAsBranch('-menu'), null);
});

test('a name in letters and digits names both the worktree and its branch, and is never marked automatic', async () => {
  const { calls, runner } = createFakeRunner();
  const { inputs, createAndOpen } = createAndOpenRecorder();

  await startWorktree(
    { projectPath: '/home/user/repo', label: '요청의 첫머리는 쓰이지 않는다', name: ' menu-fix ' },
    { runGit: runner, createAndOpen, now: () => NOW },
  );

  assert.deepEqual(inputs, [{ projectPath: '/home/user/repo', branch: 'menu-fix', baseBranch: null, displayName: 'repo · menu-fix' }]);
  // No mark: the conversation's title must not replace a name someone chose.
  assert.equal(calls.some((call) => call.args[0] === 'config' && call.args[1].endsWith('.narulabel')), false);
  // Where it started is still recorded, under the branch it actually got.
  assert.ok(calls.some((call) => call.args[0] === 'config' && call.args[1] === 'branch.menu-fix.narubase'));
});

test('a Korean name is shown as typed while the branch keeps its automatic name', async () => {
  const { calls, runner } = createFakeRunner();
  const { inputs, createAndOpen } = createAndOpenRecorder();

  await startWorktree(
    { projectPath: '/home/user/repo', label: 'x', name: '메뉴 개선' },
    { runGit: runner, createAndOpen, now: () => NOW },
  );

  assert.deepEqual(inputs, [{ projectPath: '/home/user/repo', branch: 'wt/1111-1405', baseBranch: null, displayName: 'repo · 메뉴 개선' }]);
  assert.equal(calls.some((call) => call.args[0] === 'config' && call.args[1].endsWith('.narulabel')), false);
});

test('a blank name is the same as no name', async () => {
  const { calls, runner } = createFakeRunner();
  const { inputs, createAndOpen } = createAndOpenRecorder();

  await startWorktree({ projectPath: '/home/user/repo', label: '메뉴 개선', name: '   ' }, { runGit: runner, createAndOpen, now: () => NOW });

  assert.equal(inputs[0].branch, 'wt/1111-1405');
  assert.ok(calls.some((call) => call.args[0] === 'config' && call.args[1].endsWith('.narulabel')));
});
