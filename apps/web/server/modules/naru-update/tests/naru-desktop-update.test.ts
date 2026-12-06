import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import { createNaruUpdate } from '@/modules/naru-update/naru-update.service.js';

// The desktop app step of an update (scripts/naru-desktop-update.mjs), against a fake installed
// app laid out like the real one: Mac naru.app/Contents/Resources/app.asar, Windows <dir>/resources/app.asar.
const SCRIPT = path.resolve(process.cwd(), '..', '..', 'scripts', 'naru-desktop-update.mjs');
const asar = createRequire(path.resolve(process.cwd(), 'package.json'))('@electron/asar');
const electronVersion = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'node_modules', 'electron', 'package.json'), 'utf8')).version;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const load = async (): Promise<any> => import(pathToFileURL(SCRIPT).href);

/** A fake installed app whose app.asar holds an older electron/naru, and an Electron binary of `electron`. */
async function fakeApp(root: string, electron = electronVersion) {
  const old = path.join(root, 'old-stage');
  fs.mkdirSync(path.join(old, 'electron', 'naru'), { recursive: true });
  fs.writeFileSync(path.join(old, 'electron', 'naru', 'main.js'), '// an older naru desktop\n');
  fs.writeFileSync(path.join(old, 'package.json'), '{"name":"naru-desktop","main":"electron/naru/main.js"}\n');
  const binaryText = `padding Mozilla/5.0 Chrome/140 Electron/${electron} Safari padding`;
  if (process.platform === 'win32') {
    const dir = path.join(root, 'Programs', 'naru');
    fs.mkdirSync(path.join(dir, 'resources'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'naru.exe'), binaryText);
    await asar.createPackage(old, path.join(dir, 'resources', 'app.asar'));
    return { app: path.join(dir, 'naru.exe'), asarPath: path.join(dir, 'resources', 'app.asar') };
  }
  const app = path.join(root, 'naru.app');
  const framework = path.join(app, 'Contents', 'Frameworks', 'Electron Framework.framework');
  fs.mkdirSync(framework, { recursive: true });
  fs.mkdirSync(path.join(app, 'Contents', 'Resources'), { recursive: true });
  fs.writeFileSync(path.join(framework, 'Electron Framework'), binaryText);
  await asar.createPackage(old, path.join(app, 'Contents', 'Resources', 'app.asar'));
  return { app, asarPath: path.join(app, 'Contents', 'Resources', 'app.asar') };
}

test('desktop update: an app with older code gets this commit\'s app.asar, then counts as the same', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-desktop-'));
  try {
    const { updateDesktopApp } = await load();
    const { app, asarPath } = await fakeApp(root);
    const dataDir = path.join(root, 'data');
    const lines: string[] = [];
    const log = (line: string) => lines.push(line);

    const check = await updateDesktopApp({ app, dataDir, check: true, log });
    assert.equal(check.state, 'differs');
    assert.equal(asar.extractFile(asarPath, path.join('electron', 'naru', 'main.js')).toString(), '// an older naru desktop\n', '--check changes nothing');

    const first = await updateDesktopApp({ app, dataDir, relaunch: false, log });
    assert.equal(first.state, 'updated', lines.join('\n'));
    asar.uncacheAll(); // the archive at asarPath is a new file now
    assert.deepEqual(first.electron, { installed: electronVersion, wanted: electronVersion });
    const head = execFileSync('git', ['show', 'HEAD:apps/web/electron/naru/main.js'], { cwd: path.resolve(process.cwd(), '..', '..') });
    assert.ok(asar.extractFile(asarPath, path.join('electron', 'naru', 'main.js')).equals(head), 'the commit\'s main.js, not the working tree\'s');
    assert.ok(asar.extractFile(asarPath, path.join('node_modules', 'ws', 'package.json')).length > 0, 'ws is packed with it');
    assert.equal(asar.extractFile(path.join(dataDir, 'desktop-backup', 'app.asar'), path.join('electron', 'naru', 'main.js')).toString(), '// an older naru desktop\n', 'the old app.asar is kept');
    assert.equal(fs.existsSync(`${asarPath}.new`), false);

    const second = await updateDesktopApp({ app, dataDir, relaunch: false, log });
    assert.equal(second.state, 'same', 'nothing to do the next time');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('desktop update: no app installed is not a failure', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-desktop-'));
  try {
    const { updateDesktopApp } = await load();
    const result = await updateDesktopApp({ app: path.join(root, process.platform === 'win32' ? 'naru.exe' : 'naru.app'), dataDir: path.join(root, 'data'), log: () => {} });
    assert.equal(result.state, 'none');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('desktop update: a new Electron means the whole app (only checked here, not built)', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-desktop-'));
  try {
    const { updateDesktopApp } = await load();
    const { app } = await fakeApp(root, '1.2.3');
    const result = await updateDesktopApp({ app, dataDir: path.join(root, 'data'), check: true, log: () => {} });
    assert.equal(result.state, 'differs');
    assert.equal(result.wholeApp, true);
    assert.deepEqual(result.electron, { installed: '1.2.3', wanted: electronVersion });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('desktop update: after an update by an older script, the server brings the app along once', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-desktop-'));
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();
  try {
    const repo = path.join(root, 'repo');
    fs.mkdirSync(path.join(repo, 'scripts'), { recursive: true });
    git(repo, 'init', '-q', '-b', 'main');
    // A stand-in for the desktop step: it only says it ran.
    const marker = path.join(root, 'ran');
    fs.writeFileSync(path.join(repo, 'scripts', 'naru-desktop-update.mjs'), `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(marker)}, process.argv.slice(2).join(' '));\n`);
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'init');
    const head = git(repo, 'rev-parse', 'HEAD');
    const dataDir = path.join(root, 'data');
    fs.mkdirSync(dataDir);
    const stateFile = path.join(dataDir, 'naru-update.json');
    const update = createNaruUpdate({ repo, dataDir });
    const waitMarker = async () => {
      for (let i = 0; i < 100 && !fs.existsSync(marker); i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
      return fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : null;
    };

    // An update into another commit: not this server's business.
    fs.writeFileSync(stateFile, JSON.stringify({ state: 'done', to: 'f'.repeat(40) }));
    assert.equal(await update.finishDesktop(), false);
    // A newer script already did the desktop step.
    fs.writeFileSync(stateFile, JSON.stringify({ state: 'done', to: head, desktop: { state: 'same' } }));
    assert.equal(await update.finishDesktop(), false);
    // An older script: done into this commit, no desktop step.
    fs.writeFileSync(stateFile, JSON.stringify({ state: 'done', to: head }));
    assert.equal(await update.finishDesktop(), true);
    assert.equal(await waitMarker(), '--record');
    assert.equal(JSON.parse(fs.readFileSync(stateFile, 'utf8')).desktop.state, 'running');
    // Once only.
    assert.equal(await update.finishDesktop(), false);
    // An updater stopped by systemd cgroup during restart: settles state to done on disk as well.
    fs.rmSync(marker, { force: true });
    fs.writeFileSync(stateFile, JSON.stringify({ state: 'restarting', step: 'restart', pid: 999_999_9, to: head }));
    assert.equal(await update.finishDesktop(), true);
    assert.equal(await waitMarker(), '--record');
    const settled = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    assert.equal(settled.state, 'done');
    assert.equal(settled.step, 'done');
    assert.ok(settled.finishedAt);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
