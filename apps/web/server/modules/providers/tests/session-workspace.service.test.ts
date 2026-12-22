import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  absolutePathsInCommand,
  cdTargetsInCommand,
  createSessionWorkspaceService,
  findLatestTranscriptLocation,
  findRecentCodexToolPaths,
  findRecentGeminiToolPaths,
  findRecentToolPaths,
  pickWorkingWorktree,
  unwrapShellCommand,
  worktreeShortName,
} from '@/modules/providers/services/session-workspace.service.js';

function sessionRow(overrides: Record<string, unknown> = {}) {
  return {
    session_id: 'app-session',
    provider: 'claude',
    provider_session_id: 'app-session',
    project_path: null,
    jsonl_path: null,
    custom_name: null,
    name_source: null,
    model: null,
    effort: null,
    forked_from_session_id: null,
    isArchived: 0,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  } as never;
}

function git(cwd: string, ...args: string[]) {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

/** A repo with one commit and a linked worktree at `.claude/worktrees/feature`. */
async function withRepo(run: (dirs: { root: string; repo: string; worktree: string }) => Promise<void>) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'session-workspace-')));
  const repo = path.join(root, 'repo');
  const worktree = path.join(repo, '.claude', 'worktrees', 'feature');
  try {
    execFileSync('git', ['init', '-q', '-b', 'main', repo], { stdio: 'ignore' });
    git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
    git(repo, 'worktree', 'add', '-q', '-b', 'naru/feature', worktree);
    await run({ root, repo, worktree });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function writeTranscript(root: string, rows: unknown[]): Promise<string> {
  const file = path.join(root, 'session.jsonl');
  await writeFile(file, `${rows.map((row) => (typeof row === 'string' ? row : JSON.stringify(row))).join('\n')}\n`);
  return file;
}

test('the newest transcript row with a cwd wins, skipping torn rows', () => {
  const content = [
    JSON.stringify({ type: 'user', cwd: '/a', gitBranch: 'main' }),
    JSON.stringify({ type: 'assistant', cwd: '/b', gitBranch: 'feature' }),
    JSON.stringify({ type: 'summary' }),
    '{"cwd": torn',
  ].join('\n');
  assert.deepEqual(findLatestTranscriptLocation(content), { cwd: '/b', gitBranch: 'feature' });
  assert.equal(findLatestTranscriptLocation('{"type":"summary"}'), null);
});

test('a session that moved into a worktree reports it with its branch', async () => {
  await withRepo(async ({ root, repo, worktree }) => {
    const jsonl = await writeTranscript(root, [
      { type: 'user', cwd: repo, gitBranch: 'main' },
      { type: 'assistant', cwd: path.join(worktree), gitBranch: 'naru/feature' },
    ]);
    const service = createSessionWorkspaceService({
      getSessionById: () => sessionRow({ project_path: repo, jsonl_path: jsonl }),
    });
    const result = await service.getSessionWorkspace('app-session');
    assert.equal(result.branch, 'naru/feature');
    assert.deepEqual(result.worktree, { name: 'feature', path: worktree, exists: true, branch: 'naru/feature' });
  });
});

test('a session in its project folder gets no worktree', async () => {
  await withRepo(async ({ root, repo }) => {
    const jsonl = await writeTranscript(root, [{ type: 'user', cwd: repo, gitBranch: 'main' }]);
    const service = createSessionWorkspaceService({
      getSessionById: () => sessionRow({ project_path: repo, jsonl_path: jsonl }),
    });
    // The repository has another worktree, so "original" is worth saying.
    assert.deepEqual(await service.getSessionWorkspace('app-session'), { cwd: repo, branch: 'main', worktree: null, inOriginal: true });
  });
});

test('a worktree opened as its own project is not badged again', async () => {
  await withRepo(async ({ root, worktree }) => {
    const jsonl = await writeTranscript(root, [{ type: 'user', cwd: worktree, gitBranch: 'naru/feature' }]);
    const service = createSessionWorkspaceService({
      getSessionById: () => sessionRow({ project_path: worktree, jsonl_path: jsonl }),
    });
    const result = await service.getSessionWorkspace('app-session');
    assert.equal(result.worktree, null);
    assert.equal(result.branch, 'naru/feature');
  });
});

test('a removed Claude worktree is still named, marked as gone', async () => {
  await withRepo(async ({ root, repo }) => {
    const gone = path.join(repo, '.claude', 'worktrees', 'old-work', 'apps', 'web');
    const jsonl = await writeTranscript(root, [{ type: 'user', cwd: gone, gitBranch: 'naru/old-work' }]);
    const service = createSessionWorkspaceService({
      getSessionById: () => sessionRow({ project_path: repo, jsonl_path: jsonl }),
    });
    const result = await service.getSessionWorkspace('app-session');
    assert.equal(result.branch, 'naru/old-work');
    assert.deepEqual(result.worktree, {
      name: 'old-work',
      path: path.join(repo, '.claude', 'worktrees', 'old-work'),
      exists: false,
      branch: 'naru/old-work',
    });
  });
});

test('a session without a transcript reports nothing', async () => {
  const service = createSessionWorkspaceService({
    getSessionById: () => sessionRow({ jsonl_path: null }),
  });
  assert.deepEqual(await service.getSessionWorkspace('app-session'), { cwd: null, branch: null, worktree: null });
});

test('an unknown session is a 404', async () => {
  const service = createSessionWorkspaceService({ getSessionById: () => null });
  await assert.rejects(service.getSessionWorkspace('missing'), { code: 'SESSION_NOT_FOUND' });
});

/** A Claude transcript row calling one tool. */
const toolCall = (name: string, input: Record<string, unknown>, cwd: string) => ({
  type: 'assistant',
  cwd,
  gitBranch: 'main',
  message: { content: [{ type: 'tool_use', id: `t-${name}`, name, input }] },
});

/** A repo plus a worktree beside it, the way Claude makes one when told to branch off. */
async function withSiblingWorktree(run: (dirs: { root: string; repo: string; sibling: string }) => Promise<void>) {
  await withRepo(async ({ root, repo }) => {
    const sibling = path.join(root, 'repo-vector');
    git(repo, 'worktree', 'add', '-q', '-b', 'codex/vector', sibling);
    await run({ root, repo, sibling });
  });
}

test('absolute paths are read out of shell commands', () => {
  assert.deepEqual(
    absolutePathsInCommand('cd /a/repo-x && V=/b/out; python3 tool.py --in "/c/d.txt" src/rel https://host/x', 'darwin'),
    ['/a/repo-x', '/b/out', '/c/d.txt'],
  );
  assert.deepEqual(absolutePathsInCommand('cd /c/Users/me/repo-x && ls', 'win32'), ['C:/Users/me/repo-x']);
  // The other system's paths are dropped; a Mac would resolve `C:\\x` against its own folder.
  assert.deepEqual(absolutePathsInCommand('copy C:\\x\\a.msi /qn /silent', 'darwin'), ['/qn', '/silent']);
  assert.deepEqual(absolutePathsInCommand('Set-Location C:\\work\\repo-x; dir', 'win32'), ['C:\\work\\repo-x']);
});

test('only file writes and commands count, oldest first', () => {
  const content = [
    toolCall('Read', { file_path: '/r/a.ts' }, '/r'),
    toolCall('Edit', { file_path: '/w/b.ts' }, '/r'),
    toolCall('Bash', { command: 'cd /w && npm test' }, '/r'),
    toolCall('Bash', { command: 'git status' }, '/r'),
    '{"type":"assistant","message":{"content":[{"type":"tool_use" torn',
  ].map((row) => (typeof row === 'string' ? row : JSON.stringify(row))).join('\n');
  // `git status` names no folder: it ran where the session was.
  assert.deepEqual(findRecentToolPaths(content), [['/w/b.ts'], ['/w'], ['/r']]);
});

test('a relative cd counts as the folder it moves into', () => {
  assert.deepEqual(cdTargetsInCommand('cd ../repo-x && git commit -am x', '/p/repo'), ['/p/repo-x']);
  assert.deepEqual(cdTargetsInCommand('npm test; cd "/a b" && ls | cd sub', '/p'), ['/a b', '/p/sub']);
  assert.deepEqual(cdTargetsInCommand('cd - && cd ~/x && cd $D', '/p'), []);
  assert.deepEqual(cdTargetsInCommand('echo abcd x', '/p'), []);
});

test('newer calls outweigh a longer run of older ones', () => {
  const entries = [
    { path: '/r', headSha: null, branch: 'main', isDetached: false, isLocked: false, isPrunable: false },
    { path: '/r-x', headSha: null, branch: 'x', isDetached: false, isLocked: false, isPrunable: false },
    { path: '/r/.claude/worktrees/y', headSha: null, branch: 'y', isDetached: false, isLocked: false, isPrunable: false },
  ];
  const original = Array.from({ length: 8 }, () => ['/r/src/a.ts']);
  // Three calls after branching off are enough to move the answer.
  assert.equal(pickWorkingWorktree([...original, ['/r-x/a'], ['/r-x/b']], entries)?.path, '/r');
  assert.equal(pickWorkingWorktree([...original, ['/r-x/a'], ['/r-x/b'], ['/r-x/c']], entries)?.path, '/r-x');
  // A worktree inside the original folder is told apart from the original.
  assert.equal(pickWorkingWorktree([['/r/.claude/worktrees/y/z.ts']], entries)?.path, '/r/.claude/worktrees/y');
  // Paths outside the repository say nothing.
  assert.equal(pickWorkingWorktree([['/elsewhere/a']], entries), null);
});

test('a worktree beside the original is named without the repository in front', () => {
  assert.equal(worktreeShortName('/p/budget-sheet-vector-score-p0', '/p/budget-sheet'), 'vector-score-p0');
  assert.equal(worktreeShortName('/p/budget-sheet/.claude/worktrees/teach', '/p/budget-sheet'), 'teach');
  assert.equal(worktreeShortName('/p/other', '/p/budget-sheet'), 'other');
});

test('a session told to branch off reports the worktree its commands work in', async () => {
  await withSiblingWorktree(async ({ root, repo, sibling }) => {
    const jsonl = await writeTranscript(root, [
      toolCall('Bash', { command: `git -C ${repo} worktree add ../repo-vector -b codex/vector` }, repo),
      toolCall('Write', { file_path: path.join(sibling, 'docs', 'plan.md'), content: 'x' }, repo),
      toolCall('Bash', { command: `cd ${sibling} && npm test` }, repo),
      toolCall('Read', { file_path: path.join(repo, 'README.md') }, repo),
    ]);
    const service = createSessionWorkspaceService({
      getSessionById: () => sessionRow({ project_path: repo, jsonl_path: jsonl }),
    });
    const result = await service.getSessionWorkspace('app-session');
    assert.equal(result.cwd, repo);
    assert.deepEqual(result.worktree, { name: 'vector', path: sibling, exists: true, branch: 'codex/vector' });

    const rows = await service.getSessionWorkTrees(['app-session']);
    assert.deepEqual(rows.get('app-session'), { name: 'vector', path: sibling, branch: 'codex/vector' });
  });
});

test('reading a worktree does not move a session there', async () => {
  await withSiblingWorktree(async ({ root, repo, sibling }) => {
    const jsonl = await writeTranscript(root, [
      toolCall('Read', { file_path: path.join(sibling, 'a.ts') }, repo),
      toolCall('Edit', { file_path: path.join(repo, 'a.ts'), old_string: 'a', new_string: 'b' }, repo),
    ]);
    const service = createSessionWorkspaceService({
      getSessionById: () => sessionRow({ project_path: repo, jsonl_path: jsonl }),
    });
    const result = await service.getSessionWorkspace('app-session');
    assert.equal(result.worktree, null);
    assert.equal(result.inOriginal, true);
  });
});

test('answers are reused while the transcript is unchanged', async () => {
  await withSiblingWorktree(async ({ root, repo, sibling }) => {
    const jsonl = await writeTranscript(root, [toolCall('Bash', { command: `cd ${sibling} && ls` }, repo)]);
    let reads = 0;
    let clock = 0;
    const service = createSessionWorkspaceService({
      getSessionById: () => sessionRow({ project_path: repo, jsonl_path: jsonl }),
      readTextFileTail: async (file) => {
        reads += 1;
        const { readFile } = await import('node:fs/promises');
        return readFile(file, 'utf8');
      },
      now: () => clock,
    });
    await service.getSessionWorkspace('app-session');
    await service.getSessionWorkTrees(['app-session']);
    assert.equal(reads, 1);
    // Back in the original: the transcript grows, and the answer follows it.
    await writeFile(jsonl, `${JSON.stringify(toolCall('Bash', { command: `cd ${sibling} && ls` }, repo))}\n${
      [1, 2, 3, 4, 5, 6].map((n) => JSON.stringify(toolCall('Write', { file_path: path.join(repo, `f${n}.ts`) }, repo))).join('\n')}\n`);
    clock += 1;
    const result = await service.getSessionWorkspace('app-session');
    assert.equal(reads, 2);
    assert.equal(result.worktree, null);
    assert.equal(result.inOriginal, true);
  });
});

test('sessions of unsupported providers get no tag while Gemini and Codex transcripts are tracked', async () => {
  const unsupported = createSessionWorkspaceService({
    getSessionById: () => sessionRow({ provider: 'cursor', jsonl_path: '/x/rollout.jsonl', project_path: '/x' }),
    statFile: () => ({ mtimeMs: 1, size: 1 }),
  });
  assert.equal((await unsupported.getSessionWorkTrees(['app-session'])).get('app-session'), null);

  await withSiblingWorktree(async ({ root, repo, sibling }) => {
    // Gemini (agy) transcript with double-encoded JSON args and relative paths.
    const geminiJsonl = await writeTranscript(root, [
      {
        type: 'PLANNER_RESPONSE',
        tool_calls: [
          { name: 'edit_file', args: JSON.stringify({ Path: JSON.stringify(path.join(sibling, 'src', 'app.ts')) }) },
          { name: 'run_command', args: JSON.stringify({ CommandLine: JSON.stringify('cd ../repo-vector && npm test') }) },
        ],
      },
    ]);
    const geminiService = createSessionWorkspaceService({
      getSessionById: () => sessionRow({ session_id: 'g-1', provider: 'gemini', project_path: repo, jsonl_path: geminiJsonl }),
      resolveGeminiTranscriptPath: (s) => s.jsonl_path,
    });
    const geminiRes = await geminiService.getSessionWorkspace('g-1');
    assert.deepEqual(geminiRes.worktree, { name: 'vector', path: sibling, exists: true, branch: 'codex/vector' });

    // Codex rollout with shell-wrapped command array and FileChange / patch_apply_end.
    const codexJsonl = await writeTranscript(root, [
      { type: 'turn_context', payload: { cwd: repo } },
      {
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          item: { type: 'CommandExecution', command: ['/bin/zsh', '-lc', 'cd ../repo-vector && npm test'] },
        },
      },
      {
        type: 'event_msg',
        payload: {
          type: 'patch_apply_end',
          changes: { [path.join(sibling, 'index.ts')]: { type: 'update' } },
        },
      },
    ]);
    const codexService = createSessionWorkspaceService({
      getSessionById: () => sessionRow({ session_id: 'c-1', provider: 'codex', project_path: repo, jsonl_path: codexJsonl }),
    });
    const codexRes = await codexService.getSessionWorkspace('c-1');
    assert.deepEqual(codexRes.worktree, { name: 'vector', path: sibling, exists: true, branch: 'codex/vector' });
    const rows = await codexService.getSessionWorkTrees(['c-1']);
    assert.deepEqual(rows.get('c-1'), { name: 'vector', path: sibling, branch: 'codex/vector' });

    // Explicit prepared_worktree_path works immediately even when jsonl_path is null (Turn 1).
    const explicitService = createSessionWorkspaceService({
      getSessionById: () => sessionRow({
        session_id: 'g-explicit',
        provider: 'gemini',
        project_path: repo,
        jsonl_path: null,
        prepared_worktree_path: sibling,
        prepared_worktree_branch: 'codex/vector',
      }),
    });
    const explicitRes = await explicitService.getSessionWorkspace('g-explicit');
    assert.deepEqual(explicitRes.worktree, { name: 'vector', path: sibling, exists: true, branch: 'codex/vector' });
  });
});

test('unwrapShellCommand and Windows cd /d + Set-Location are extracted cleanly', () => {
  assert.equal(unwrapShellCommand(['/bin/zsh', '-lc', 'cd ../wt && ls']), 'cd ../wt && ls');
  assert.equal(unwrapShellCommand('bash -lc "cd ../wt && ls"'), 'cd ../wt && ls');
  assert.deepEqual(cdTargetsInCommand('cd /d ../wt && dir', 'C:\\work\\repo', 'win32'), ['C:\\work\\wt']);
  assert.deepEqual(cdTargetsInCommand('Set-Location ../wt; npm test', 'C:\\work\\repo', 'win32'), ['C:\\work\\wt']);
  assert.deepEqual(
    findRecentGeminiToolPaths(
      JSON.stringify({ type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'write_to_file', args: { TargetFile: 'sub/a.ts' } }] }),
      '/work/repo-vector',
    ),
    [['/work/repo-vector/sub/a.ts']],
  );
  assert.deepEqual(
    findRecentCodexToolPaths(
      `${JSON.stringify({ type: 'turn_context', payload: { cwd: '/work/repo-vector' } })}\n${JSON.stringify({
        type: 'response_item',
        payload: { type: 'function_call', name: 'apply_patch', arguments: JSON.stringify({ input: '*** Update File: src/a.ts\n@@' }) },
      })}`,
      '/work/repo',
    ),
    [['/work/repo-vector/src/a.ts']],
  );
});

test('a stretch of work outside the repository keeps the last worktree', async () => {
  await withSiblingWorktree(async ({ root, repo, sibling }) => {
    const jsonl = await writeTranscript(root, [toolCall('Write', { file_path: path.join(sibling, 'a.ts') }, repo)]);
    let clock = 0;
    const service = createSessionWorkspaceService({
      getSessionById: () => sessionRow({ project_path: repo, jsonl_path: jsonl }),
      readTextFileTail: async (file) => (await import('node:fs/promises')).readFile(file, 'utf8'),
      now: () => clock,
    });
    assert.equal((await service.getSessionWorkspace('app-session')).worktree?.path, sibling);
    // The newest calls are all in a scratch folder, and the older ones have left the tail.
    await writeFile(jsonl, `${[1, 2, 3].map((n) => JSON.stringify(toolCall('Bash', { command: `cd ${root}/scratch${n} && ls` }, repo))).join('\n')}\n`);
    clock += 1;
    assert.equal((await service.getSessionWorkspace('app-session')).worktree?.path, sibling);
    // A fresh server has no last answer to keep.
    const fresh = createSessionWorkspaceService({ getSessionById: () => sessionRow({ project_path: repo, jsonl_path: jsonl }) });
    assert.equal((await fresh.getSessionWorkspace('app-session')).worktree, null);
  });
});

test('a worktree made a moment ago is seen at once, not after the list goes stale', async () => {
  await withRepo(async ({ root, repo }) => {
    const sibling = path.join(root, 'repo-late');
    const jsonl = await writeTranscript(root, [toolCall('Bash', { command: `cd ${sibling} && ls` }, repo)]);
    const service = createSessionWorkspaceService({
      getSessionById: () => sessionRow({ project_path: repo, jsonl_path: jsonl }),
      now: () => 0,
    });
    // Asked before the worktree exists: the path is no worktree of the repository.
    assert.equal((await service.getSessionWorkspace('app-session')).worktree, null);
    git(repo, 'worktree', 'add', '-q', '-b', 'late', sibling);
    // Same transcript, same moment: only the repository changed.
    assert.equal((await service.getSessionWorkspace('app-session')).worktree?.path, sibling);
  });
});

test('a Codex or Gemini conversation reads its branch from its project folder (provider-parity 단계 4)', async () => {
  await withRepo(async ({ root, repo, worktree }) => {
    // Their transcripts carry no Claude-style cwd rows; the project folder is what counts.
    const jsonl = await writeTranscript(root, [{ type: 'event_msg', payload: { type: 'task_started' } }]);
    const inOriginal = createSessionWorkspaceService({
      getSessionById: () => sessionRow({ provider: 'codex', project_path: repo, jsonl_path: jsonl }),
    });
    assert.deepEqual(await inOriginal.getSessionWorkspace('app-session'), { cwd: repo, branch: 'main', worktree: null, inOriginal: true });
    const inWorktree = createSessionWorkspaceService({
      getSessionById: () => sessionRow({ provider: 'gemini', project_path: worktree, jsonl_path: jsonl }),
    });
    const result = await inWorktree.getSessionWorkspace('app-session');
    assert.equal(result.branch, 'naru/feature');
  });
});
