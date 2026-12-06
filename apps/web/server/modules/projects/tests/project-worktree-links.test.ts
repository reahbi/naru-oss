import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  attachWorktreeLinks,
  type ProjectListItem,
} from '@/modules/projects/services/projects-with-sessions-fetch.service.js';
import { readBranchConfigValue, worktreeLabelMarker } from '@/shared/utils.js';

/** No conversations and nothing to rename: the tests about linking need no store. */
const NO_STORE = { listSessions: () => [], renameProject: () => { throw new Error('unexpected rename'); } };

function project(projectId: string, fullPath: string, displayName = projectId): ProjectListItem {
  return {
    projectId,
    path: fullPath,
    fullPath,
    displayName,
    isStarred: false,
    sessions: [],
    sessionMeta: { hasMore: false, total: 0 },
  };
}

async function withRepo(run: (dirs: { root: string; repo: string; worktree: string; plain: string }) => Promise<void>) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'project-worktree-links-')));
  const repo = path.join(root, 'repo');
  const worktree = path.join(root, 'repo-worktrees', 'wt-1');
  const plain = path.join(root, 'plain');
  try {
    await mkdir(plain);
    execFileSync('git', ['init', '-q', '-b', 'main', repo], { stdio: 'ignore' });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['worktree', 'add', '-q', '-b', 'wt/1', worktree], { cwd: repo, stdio: 'ignore' });
    await run({ root, repo, worktree, plain });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('a worktree project points at the listed project it was made from', async () => {
  await withRepo(async ({ repo, worktree, plain }) => {
    const projects = [project('repo', repo), project('wt', worktree), project('plain', plain)];

    await attachWorktreeLinks(projects, NO_STORE);

    assert.deepEqual(
      projects.map(({ projectId, isGitRoot, worktreeOf }) => ({ projectId, isGitRoot, worktreeOf })),
      [
        { projectId: 'repo', isGitRoot: true, worktreeOf: null },
        { projectId: 'wt', isGitRoot: true, worktreeOf: { projectId: 'repo', branch: 'wt/1' } },
        { projectId: 'plain', isGitRoot: false, worktreeOf: null },
      ],
    );
  });
});

test('a worktree whose repository is not a listed project stays a project of its own', async () => {
  await withRepo(async ({ worktree }) => {
    const projects = [project('wt', worktree)];

    await attachWorktreeLinks(projects, NO_STORE);

    assert.equal(projects[0].isGitRoot, true);
    assert.equal(projects[0].worktreeOf, null);
  });
});

test('the repository is found when it was registered through a symlink', { skip: process.platform === 'win32' }, async () => {
  await withRepo(async ({ root, repo, worktree }) => {
    // Git recorded the real path in the worktree; the project list has the other spelling.
    const alias = path.join(root, 'alias');
    await symlink(repo, alias);
    const projects = [project('repo', alias), project('wt', worktree)];

    await attachWorktreeLinks(projects, NO_STORE);

    assert.deepEqual(projects[1].worktreeOf, { projectId: 'repo', branch: 'wt/1' });
  });
});

type Session = { created_at: string; custom_name: string | null; forked_from_session_id: string | null };

/** Lists a repository with one worktree named the way the new-chat switch names it, holding `sessions`. */
async function listWithWorktree(
  dirs: { repo: string; worktree: string },
  displayName: string,
  sessions: Session[],
  { marked = true }: { marked?: boolean } = {},
) {
  if (marked) {
    execFileSync('git', ['config', 'branch.wt/1.narulabel', worktreeLabelMarker('repo · 세션 줄을 오른쪽 클릭하면 메뉴가 뜨게 해…')], { cwd: dirs.repo });
  }
  const renames: Array<[string, string]> = [];
  const projects = [project('repo', dirs.repo), project('wt', dirs.worktree, displayName)];
  await attachWorktreeLinks(projects, {
    listSessions: (projectPath) => (projectPath === dirs.worktree ? sessions : []),
    renameProject: (projectId, name) => { renames.push([projectId, name]); },
  });
  return { worktree: projects[1], renames };
}

const OPENING = 'repo · 세션 줄을 오른쪽 클릭하면 메뉴가 뜨게 해…';
const session = (custom_name: string | null, overrides: Partial<Session> = {}): Session => (
  { created_at: '2026-11-11T02:00:00.000Z', custom_name, forked_from_session_id: null, ...overrides }
);

test('the branch mark is read from the config file, last assignment first', async () => {
  await withRepo(async ({ repo }) => {
    assert.equal(await readBranchConfigValue(repo, 'wt/1', 'narulabel'), null);
    execFileSync('git', ['config', 'branch.wt/1.narulabel', 'aaa111'], { cwd: repo });
    execFileSync('git', ['config', 'branch.other.narulabel', 'bbb222'], { cwd: repo });
    assert.equal(await readBranchConfigValue(repo, 'wt/1', 'narulabel'), 'aaa111');
    assert.equal(await readBranchConfigValue(repo, 'missing', 'narulabel'), null);
  });
});

test('a worktree named after the opening of a request takes the conversation\'s title', async () => {
  await withRepo(async (dirs) => {
    const { worktree, renames } = await listWithWorktree(dirs, OPENING, [session('사이드바 오른쪽 클릭 메뉴')]);

    assert.equal(worktree.displayName, 'repo · 사이드바 오른쪽 클릭 메뉴');
    assert.deepEqual(renames, [['wt', 'repo · 사이드바 오른쪽 클릭 메뉴']]);
  });
});

test('a session name that is still the opening of the request is waited out', async () => {
  await withRepo(async (dirs) => {
    // What a brand-new session is called before Claude has titled it.
    const { worktree, renames } = await listWithWorktree(dirs, OPENING, [session('세션 줄을 오른쪽 클릭하면 메뉴가')]);

    assert.equal(worktree.displayName, OPENING);
    assert.deepEqual(renames, []);
  });
});

test('the title comes from the conversation the worktree was made for, not a later one', async () => {
  await withRepo(async (dirs) => {
    const { worktree } = await listWithWorktree(dirs, OPENING, [
      session('나중에 연 대화', { created_at: '2026-11-11T05:00:00.000Z' }),
      session('사이드바 오른쪽 클릭 메뉴'),
    ]);

    assert.equal(worktree.displayName, 'repo · 사이드바 오른쪽 클릭 메뉴');
  });
});

test('a name someone typed, or a worktree naru did not name, is left alone', async () => {
  await withRepo(async (dirs) => {
    const renamed = await listWithWorktree(dirs, 'repo · 내가 붙인 이름', [session('사이드바 오른쪽 클릭 메뉴')]);
    assert.deepEqual(renamed.renames, []);
  });
  await withRepo(async (dirs) => {
    const unmarked = await listWithWorktree(dirs, OPENING, [session('사이드바 오른쪽 클릭 메뉴')], { marked: false });
    assert.deepEqual(unmarked.renames, []);
  });
});

test('a worktree made for a copy keeps the name of the conversation it was copied from', async () => {
  await withRepo(async (dirs) => {
    const { renames } = await listWithWorktree(dirs, OPENING, [
      session('사이드바 오른쪽 클릭 메뉴 (fork)', { forked_from_session_id: 'source' }),
    ]);

    assert.deepEqual(renames, []);
  });
});
