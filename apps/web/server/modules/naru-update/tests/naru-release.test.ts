import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createNaruUpdate } from '../naru-update.service.js';

// naru (docs/specs/update-release.md): release installs. The lib is the same file the installer,
// the updater and the server use.
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..', '..');
const libPath = path.join(repoRoot, 'scripts', 'naru-release-lib.mjs');
/* eslint-disable @typescript-eslint/no-explicit-any */
const lib: any = await import(pathToFileURL(libPath).href);

const keys = crypto.generateKeyPairSync('ed25519');
const privatePem = keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const publicPem = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();

function makeFeed(dir: string, version: string, extra: Record<string, unknown> = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const bundle = path.join(dir, `naru-${version}-${lib.platformKey()}.tar.gz`);
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-rel-src-'));
  fs.writeFileSync(path.join(src, 'release.json'), JSON.stringify({ version, platform: lib.platformKey() }));
  lib.pack(src, bundle);
  const sha256 = crypto.createHash('sha256').update(fs.readFileSync(bundle)).digest('hex');
  const manifest = { schema: 1, version, date: '2026-12-17T00:00:00Z', assets: { [lib.platformKey()]: { file: path.basename(bundle), size: fs.statSync(bundle).size, sha256 } }, ...extra };
  const bytes = Buffer.from(JSON.stringify(manifest));
  fs.writeFileSync(path.join(dir, 'manifest.json'), bytes);
  fs.writeFileSync(path.join(dir, 'manifest.json.sig'), lib.signManifest(bytes, privatePem));
  return { manifest, bytes };
}

test('release: only a manifest signed with naru\'s key is accepted', () => {
  const bytes = Buffer.from(JSON.stringify({ schema: 1, version: '0.2.0', assets: {} }));
  const signature = lib.signManifest(bytes, privatePem);
  assert.equal(lib.verifyManifest(bytes, signature, { publicKey: publicPem }).version, '0.2.0');
  // Changed after signing.
  const tampered = Buffer.from(JSON.stringify({ schema: 1, version: '9.9.9', assets: {} }));
  assert.throws(() => lib.verifyManifest(tampered, signature, { publicKey: publicPem }), { code: 'bad-signature' });
  // Signed by someone else (the built-in key is naru's, not this test key).
  assert.throws(() => lib.verifyManifest(bytes, signature), { code: 'bad-signature' });
  assert.throws(() => lib.verifyManifest(bytes, '', { publicKey: publicPem }), { code: 'bad-signature' });
  // A file name that could leave the cache folder.
  const evil = Buffer.from(JSON.stringify({ schema: 1, version: '0.2.0', assets: { x: { file: '../x', sha256: 'a'.repeat(64) } } }));
  assert.throws(() => lib.verifyManifest(evil, lib.signManifest(evil, privatePem), { publicKey: publicPem }), { code: 'bad-manifest' });
});

test('release: versions compare as semver, pre-releases first', () => {
  assert.equal(lib.compareVersions('0.2.10', '0.2.9'), 1);
  assert.equal(lib.compareVersions('0.2.0', '0.2.0'), 0);
  assert.equal(lib.compareVersions('0.3.0-rc.1', '0.3.0'), -1);
  assert.equal(lib.compareVersions('1.0.0', '0.99.99'), 1);
  assert.throws(() => lib.compareVersions('v1', '1.0.0'));
});

test('release: a download that does not match its checksum is thrown away', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-rel-dl-'));
  fs.writeFileSync(path.join(dir, 'a.bin'), 'hello');
  const good = crypto.createHash('sha256').update('hello').digest('hex');
  const dest = path.join(dir, 'out', 'a.bin');
  await assert.rejects(lib.download(pathToFileURL(path.join(dir, 'a.bin')).href, dest, { sha256: 'b'.repeat(64) }), { code: 'checksum' });
  assert.equal(fs.existsSync(dest), false);
  assert.equal(fs.existsSync(`${dest}.part`), false);
  await lib.download(pathToFileURL(path.join(dir, 'a.bin')).href, dest, { sha256: good, size: 5 });
  assert.equal(fs.readFileSync(dest, 'utf8'), 'hello');
});

test('release: a bundle with a path outside its folder is refused', { skip: process.platform === 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-rel-x-'));
  fs.mkdirSync(path.join(dir, 'in'));
  fs.writeFileSync(path.join(dir, 'evil.txt'), 'x');
  const archive = path.join(dir, 'evil.tar.gz');
  execFileSync('tar', ['-czf', archive, '-C', path.join(dir, 'in'), '../evil.txt']);
  assert.throws(() => lib.extract(archive, path.join(dir, 'dest')), { code: 'extract' });
});

test('release: the server sees a release install, its version and a newer release in the feed', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-rel-root-'));
  const repo = path.join(root, 'versions', '0.2.0');
  fs.mkdirSync(path.join(repo, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'release.json'), JSON.stringify({ version: '0.2.0', platform: lib.platformKey(), commit: 'c'.repeat(40), date: '2026-12-16T00:00:00Z' }));
  fs.writeFileSync(path.join(root, 'current'), '0.2.0\n');
  const feed = path.join(root, 'feed');
  makeFeed(feed, '0.2.1');
  fs.writeFileSync(path.join(root, 'install.json'), JSON.stringify({ feed }));
  const previous = process.env.NARU_RELEASE_PUBLIC_KEY;
  process.env.NARU_RELEASE_PUBLIC_KEY = publicPem;
  try {
    const update = createNaruUpdate({ repo, dataDir: path.join(root, 'data'), releaseLibPath: libPath, env: {} });
    assert.equal(update.kind(), 'release');
    assert.equal(update.channel, 'release');
    const version = await update.version();
    assert.equal(version.release?.version, '0.2.0');
    assert.equal(version.subject, 'naru 0.2.0');
    assert.equal(version.restartNeeded, false);
    const { target } = await update.target({ fetch: true });
    assert.equal(target?.version, '0.2.1');
    assert.deepEqual(await update.compare(version.commit), { behind: 1, ahead: 0 });
    // Switched on disk but not restarted yet.
    fs.writeFileSync(path.join(root, 'current'), '0.2.1\n');
    assert.equal((await update.version()).restartNeeded, true);
    assert.deepEqual(await update.compare(version.commit), { behind: 0, ahead: 0 });
  } finally {
    if (previous === undefined) delete process.env.NARU_RELEASE_PUBLIC_KEY; else process.env.NARU_RELEASE_PUBLIC_KEY = previous;
  }
});

test('release: a feed whose manifest was swapped is not believed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-rel-feed-'));
  makeFeed(dir, '0.2.1');
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ schema: 1, version: '0.2.2', assets: {} }));
  await assert.rejects(lib.loadManifest(dir, { publicKey: publicPem }), { code: 'bad-signature' });
});

test('dev channel: a git clone with NARU_UPDATE_CHANNEL=dev follows its own main, not origin/main', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-dev-'));
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();
  const hub = path.join(root, 'hub');
  fs.mkdirSync(hub);
  git(hub, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(hub, 'a.txt'), '1');
  git(hub, 'add', '.');
  git(hub, 'commit', '-q', '-m', 'one');
  const pushed = git(hub, 'rev-parse', 'HEAD');
  git(hub, 'update-ref', 'refs/remotes/origin/main', pushed);
  const other = path.join(root, 'other');
  git(root, 'clone', '-q', hub, other);
  // A commit on the hub that was never pushed.
  fs.writeFileSync(path.join(hub, 'b.txt'), '2');
  git(hub, 'add', '.');
  git(hub, 'commit', '-q', '-m', 'two');
  const local = git(hub, 'rev-parse', 'HEAD');
  // An uncommitted edit is not part of what the others follow.
  fs.writeFileSync(path.join(hub, 'a.txt'), 'half done');

  const devHub = createNaruUpdate({ repo: hub, dataDir: path.join(root, 'data'), env: { NARU_UPDATE_CHANNEL: 'dev' } });
  assert.equal(devHub.channel, 'dev');
  assert.deepEqual(await devHub.compare(pushed), { behind: 1, ahead: 0 });
  assert.equal((await devHub.target()).target?.commit, local);
  const bundle = await devHub.bundleSince(pushed);
  assert.ok(bundle);
  // The receiving side takes refs/remotes/origin/main from the bundle, as every naru-update.mjs does.
  git(other, 'fetch', '-q', bundle as string, '+refs/remotes/origin/main:refs/naru/update');
  assert.equal(git(other, 'rev-parse', 'refs/naru/update'), local);
  // The hub's own origin/main did not move.
  assert.equal(git(hub, 'rev-parse', 'refs/remotes/origin/main'), pushed);
  fs.rmSync(bundle as string, { force: true });

  const plain = createNaruUpdate({ repo: hub, dataDir: path.join(root, 'data2'), env: {} });
  assert.equal(plain.channel, 'git');
  assert.deepEqual(await plain.compare(local), { behind: 0, ahead: 1 });
});
