import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import spawn from 'cross-spawn';
import express from 'express';

import { cleanCommitMessage, commitMessageAis, generateCommitMessage, COMMIT_MESSAGE_MODELS } from '@/modules/git/git-commit-message.service.js';
import { createGitRouter } from '@/modules/git/git.routes.js';
import type { OneShotInput } from '@/modules/providers/services/one-shot.service.js';

// codex-parity G3: the Git panel's AI commit message comes from Claude, Codex or Gemini through
// the one-shot path; another name goes to the background AI; a failure gives the old fallback.

const quiet = () => {};

test('the AI the panel names answers, on its light model; the answer is cleaned', async () => {
  for (const provider of ['claude', 'codex', 'gemini'] as const) {
    const calls: OneShotInput[] = [];
    const result = await generateCommitMessage({ files: ['a.ts'], diffContext: '+x', provider }, {
      runOneShot: async (input) => { calls.push(input); return { text: 'Here you go:\n```\nfeat(a): add x\n\nAdds x.\n```', ms: 5 }; },
      auxOrder: () => { throw new Error('not asked'); },
      log: quiet,
    });
    assert.deepEqual(result, { message: 'feat(a): add x\n\nAdds x.', provider });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].provider, provider);
    assert.equal(calls[0].model, COMMIT_MESSAGE_MODELS[provider]);
    assert.ok(calls[0].timeoutMs > 0);
    assert.match(calls[0].prompt, /- a\.ts\n\nDIFFS:\n\+x/);
  }
});

test('Cursor or an unknown name goes to the background AI order; a failure there tries the next once', async () => {
  assert.deepEqual(commitMessageAis('cursor', () => ['gemini', 'codex', 'claude']), ['gemini', 'codex']);
  assert.deepEqual(commitMessageAis(undefined, () => []), ['claude']);
  const asked: string[] = [];
  const health: string[] = [];
  const result = await generateCommitMessage({ files: ['a.ts'], diffContext: '', provider: 'cursor' }, {
    runOneShot: async (input) => {
      asked.push(input.provider);
      if (input.provider === 'gemini') throw new Error('quota exceeded');
      return { text: 'fix: something', ms: 1 };
    },
    auxOrder: () => ['gemini', 'codex'],
    health: { failure: (p) => health.push(`fail:${p}`), success: (p) => health.push(`ok:${p}`) },
    log: quiet,
  });
  assert.deepEqual(asked, ['gemini', 'codex']);
  assert.deepEqual(health, ['fail:gemini', 'ok:codex']);
  assert.deepEqual(result, { message: 'fix: something', provider: 'codex' });
});

test('a failing or empty answer gives the fallback message', async () => {
  const failed = await generateCommitMessage({ files: ['a.ts', 'b.ts'], diffContext: '', provider: 'claude' }, {
    runOneShot: async () => { throw new Error('Claude did not answer within 90s'); }, auxOrder: () => ['claude'], log: quiet,
  });
  assert.deepEqual(failed, { message: 'chore: update 2 files', provider: null });
  const empty = await generateCommitMessage({ files: ['a.ts'], diffContext: '', provider: 'codex' }, {
    runOneShot: async () => ({ text: '```\n```', ms: 1 }), auxOrder: () => ['codex'], log: quiet,
  });
  assert.equal(empty.message, 'chore: update 1 file');
  assert.equal(cleanCommitMessage('"docs: x"'), 'docs: x');
});

test('POST /generate-commit-message reads the diff and answers with the chosen AI (codex)', async (t) => {
  try { execFileSync('git', ['--version'], { stdio: 'ignore' }); } catch { t.skip('no git'); return; }
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-git-msg-'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: repo, stdio: 'ignore' });
  git('init', '-q');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  git('add', '.');
  git('commit', '-qm', 'init');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\ntwo\n');
  const calls: OneShotInput[] = [];
  const router = createGitRouter({
    fileSystem: fsp,
    spawnProcess: spawn,
    resolveProjectPathById: () => repo,
    commitMessage: { runOneShot: async (input) => { calls.push(input); return { text: 'feat: add line two', ms: 1 }; }, auxOrder: () => ['claude'], log: quiet },
  });
  const app = express();
  app.use(express.json());
  app.use('/api/git', router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const { port } = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port}/api/git/generate-commit-message`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ project: 'p', files: ['a.txt'], provider: 'codex' }),
    });
    assert.deepEqual(await response.json(), { message: 'feat: add line two' });
    assert.equal(calls[0].provider, 'codex');
    assert.match(calls[0].prompt, /\+two/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(repo, { recursive: true, force: true });
  }
});
