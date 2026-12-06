import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { hasDeniedName, SEND_FILE_MAX_BYTES, SendFileError, shareFile, storedAssetName } from '@/modules/send-file/index.js';

async function sandbox(run: (dirs: { home: string; cwd: string; assets: string }) => Promise<void>) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'naru-send-file-'));
  const dirs = { home: path.join(root, 'home'), cwd: path.join(root, 'home', 'repo'), assets: path.join(root, 'assets') };
  await mkdir(dirs.cwd, { recursive: true });
  try {
    await run(dirs);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('a relative path is copied into the assets store with its name, size, type and caption', async () => {
  await sandbox(async ({ home, cwd, assets }) => {
    await writeFile(path.join(cwd, 'report.md'), '# hi\n');
    const shared = await shareFile({ path: 'report.md', caption: '  weekly  ' }, { cwd, home, assetsDir: assets });
    assert.equal(shared.name, 'report.md');
    assert.equal(shared.size, 5);
    assert.equal(shared.mimeType, 'text/markdown');
    assert.equal(shared.caption, 'weekly');
    assert.match(shared.asset, /^[0-9a-f-]{36}-report\.md$/);
    assert.equal(await readFile(path.join(assets, shared.asset), 'utf8'), '# hi\n');
  });
});

test('~ paths, missing files, folders and credential folders', async () => {
  await sandbox(async ({ home, cwd, assets }) => {
    await writeFile(path.join(home, 'note.txt'), 'x');
    assert.equal((await shareFile({ path: '~/note.txt' }, { cwd, home, assetsDir: assets })).name, 'note.txt');
    await assert.rejects(shareFile({ path: 'nope.txt' }, { cwd, home, assetsDir: assets }), SendFileError);
    await assert.rejects(shareFile({ path: '.' }, { cwd, home, assetsDir: assets }), /Not a file/);
    await mkdir(path.join(home, '.ssh'));
    await writeFile(path.join(home, '.ssh', 'config'), 'Host x');
    await assert.rejects(shareFile({ path: '~/.ssh/config' }, { cwd, home, assetsDir: assets }), /credentials/);
    // a link into a credential folder is followed and refused
    await symlink(path.join(home, '.ssh', 'config'), path.join(cwd, 'innocent.txt'));
    await assert.rejects(shareFile({ path: 'innocent.txt' }, { cwd, home, assetsDir: assets }), /credentials/);
  });
});

test('stored names never contain separators or ".."', () => {
  assert.equal(storedAssetName('/a/b/..evil..txt', 'id'), 'id-.evil.txt');
  assert.equal(storedAssetName('C:\\x\\y.pdf', 'id').includes('\\'), false);
  assert.ok(SEND_FILE_MAX_BYTES >= 50 * 1024 * 1024);
});

test('secret-looking names are refused anywhere in the path, also behind a link', async () => {
  assert.equal(hasDeniedName('/repo/.env.local'), true);
  assert.equal(hasDeniedName('/repo/certs/server.pem'), true);
  assert.equal(hasDeniedName('/repo/my-secrets/a.txt'), true);
  assert.equal(hasDeniedName('/repo/docs/report.pdf'), false);
  await sandbox(async ({ home, cwd, assets }) => {
    await writeFile(path.join(cwd, '.env'), 'TOKEN=x');
    await assert.rejects(shareFile({ path: '.env' }, { cwd, home, assetsDir: assets }), /secret/);
    await symlink(path.join(cwd, '.env'), path.join(cwd, 'config.txt'));
    await assert.rejects(shareFile({ path: 'config.txt' }, { cwd, home, assetsDir: assets }), /secret/);
  });
});
