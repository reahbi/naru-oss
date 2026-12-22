import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  buildPreparedWorktreeInstructions,
  createMergeWorktreeTool,
  createPrepareWorktreeTool,
  resolveWorktreeSandboxDirs,
} from '@/modules/worktrees/worktree-naru.tool.js';
import { codexWorktreeWritableRootsConfig } from '@/modules/providers/list/codex/codex-runtime.provider.js';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

async function withTempRepo(run: (ctx: { root: string; repo: string }) => Promise<void>) {
  const rawRoot = await mkdtemp(path.join(os.tmpdir(), 'naru-wt-tool-'));
  const root = fs.realpathSync(rawRoot);
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  try {
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'config', 'user.email', 'test@example.com');
    git(repo, 'config', 'user.name', 'Test');
    await writeFile(path.join(repo, 'README.md'), 'hello\n');
    git(repo, 'add', 'README.md');
    git(repo, 'commit', '-q', '-m', 'init');
    await run({ root, repo });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('prepare_worktree creates a brand-new branch, is idempotent per session, and never hijacks an existing branch', async () => {
  await withTempRepo(async ({ repo }) => {
    // Pre-create a local branch named "feature" to prove prepare_worktree never checks it out.
    git(repo, 'branch', 'feature');

    const store = new Map<string, { path: string; branch: string | null }>();
    const invalidated: string[] = [];
    const tool = createPrepareWorktreeTool(
      { cwd: repo, appSessionId: () => 'sess-1' },
      {
        getPrepared: (sid) => store.get(sid) ?? null,
        setPrepared: (sid, wtPath, branch) => {
          store.set(sid, { path: wtPath, branch });
          return true;
        },
        invalidateWorkspace: (sid) => { invalidated.push(sid); },
      },
    );

    const firstRaw = await tool.handler({ name: 'feature', reason: 'test' }, {});
    const first = JSON.parse(firstRaw.content[0].text);
    assert.equal(first.alreadyPrepared, false);
    assert.equal(first.branch, 'feature-2', 'existing branch is never checked out; fresh suffixed branch is created');
    assert.equal(fs.existsSync(first.worktreePath), true);
    assert.deepEqual(invalidated, ['sess-1']);

    // Second call in the same session reuses the existing worktree (anti-spam / idempotency).
    const secondRaw = await tool.handler({ name: 'another-one' }, {});
    const second = JSON.parse(secondRaw.content[0].text);
    assert.equal(second.alreadyPrepared, true);
    assert.equal(second.worktreePath, first.worktreePath);
    assert.equal(second.branch, 'feature-2');
  });
});

test('merge_worktree merges a clean worktree branch into main with --no-ff and keeps the worktree folder', async () => {
  await withTempRepo(async ({ repo }) => {
    const store = new Map<string, { path: string; branch: string | null }>();
    const prepare = createPrepareWorktreeTool(
      { cwd: repo, appSessionId: () => 'sess-merge' },
      {
        getPrepared: (sid) => store.get(sid) ?? null,
        setPrepared: (sid, wtPath, branch) => { store.set(sid, { path: wtPath, branch }); return true; },
        invalidateWorkspace: () => {},
      },
    );
    const prepared = JSON.parse((await prepare.handler({ name: 'feat/add-note' }, {})).content[0].text);

    await writeFile(path.join(prepared.worktreePath, 'note.txt'), 'from worktree\n');
    git(prepared.worktreePath, 'add', 'note.txt');
    git(prepared.worktreePath, 'commit', '-q', '-m', 'add note');

    const merge = createMergeWorktreeTool({
      cwd: repo,
      worktreePath: prepared.worktreePath,
      mainRoot: repo,
    });
    const merged = JSON.parse((await merge.handler({ message: 'Merge feat/add-note' }, {})).content[0].text);
    assert.equal(merged.merged, true);
    assert.equal(merged.sourceBranch, 'feat/add-note');
    assert.equal(merged.targetBranch, 'main');
    assert.equal(merged.worktreeRemoved, false);
    assert.equal(fs.existsSync(path.join(repo, 'note.txt')), true, 'merged file lands in main');
    assert.equal(fs.existsSync(prepared.worktreePath), true, 'worktree folder is kept for user deletion');
  });
});

test('resolveWorktreeSandboxDirs and codexWorktreeWritableRootsConfig expose sibling container or main .git while preserving user roots', async () => {
  await withTempRepo(async ({ root, repo }) => {
    const origDirs = await resolveWorktreeSandboxDirs(repo);
    const expectedContainer = path.join(root, 'repo-worktrees');
    assert.deepEqual(origDirs, [expectedContainer]);

    const wtPath = path.join(expectedContainer, 'wt-test');
    fs.mkdirSync(expectedContainer, { recursive: true });
    git(repo, 'worktree', 'add', '-q', '-b', 'wt-test', wtPath);

    const linkedDirs = await resolveWorktreeSandboxDirs(wtPath);
    assert.deepEqual(linkedDirs, [path.join(repo, '.git')]);

    // Codex config merge preserves existing writable_roots and uses dotted key.
    const configPath = path.join(root, 'config.toml');
    await writeFile(
      configPath,
      '[sandbox_workspace_write]\nnetwork_access = true\nwritable_roots = ["/custom/dir"]\n',
    );
    const codexCfg = await codexWorktreeWritableRootsConfig(repo, configPath);
    assert.deepEqual(codexCfg, {
      'sandbox_workspace_write.writable_roots': ['/custom/dir', expectedContainer],
    });
  });
});

test('buildPreparedWorktreeInstructions points edits and commands at worktreePath and mentions merge_worktree', () => {
  const text = buildPreparedWorktreeInstructions({
    worktreePath: '/work/repo-worktrees/fix-1',
    branch: 'fix-1',
    mainRoot: '/work/repo',
    baseBranch: 'main',
    hasMergeTool: true,
  });
  assert.ok(text.includes('/work/repo-worktrees/fix-1'));
  assert.ok(text.includes('worktree.merge'));
  assert.ok(text.includes('do not call `worktree.prepare` again'));
});
