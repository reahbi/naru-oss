import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import JSZip from 'jszip';

import { installOnWindows, isNewer, pluginVersion, syncDeckPlugin } from '../deck-plugin-sync.js';

// naru (M15, specs/deck.md §12.1): the deck plugin follows naru's updates on each computer.

function plugin(dir: string, version: string) {
  fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'logs'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'node_modules', 'old'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ Version: version }));
  fs.writeFileSync(path.join(dir, 'bin', 'plugin.js'), '// plugin');
  fs.writeFileSync(path.join(dir, 'logs', 'deck.log'), 'private log');
  fs.writeFileSync(path.join(dir, 'node_modules', 'old', 'x.js'), '');
}

function setup(installed: string | null, source: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-deck-sync-'));
  const sourceDir = path.join(root, 'repo', 'com.naru.deck.sdPlugin');
  const installedDir = path.join(root, 'elgato', 'com.naru.deck.sdPlugin');
  const wsDir = path.join(root, 'ws');
  plugin(sourceDir, source);
  if (installed) plugin(installedDir, installed);
  fs.mkdirSync(path.join(wsDir, 'lib'), { recursive: true });
  fs.mkdirSync(path.join(wsDir, 'test'), { recursive: true });
  fs.writeFileSync(path.join(wsDir, 'package.json'), '{"name":"ws"}');
  fs.writeFileSync(path.join(wsDir, 'lib', 'websocket.js'), '');
  fs.writeFileSync(path.join(wsDir, 'test', 'big.js'), '');
  const opened: string[] = [];
  const options = { sourceDir, installedDir, wsDir, dataDir: path.join(root, 'data'), install: async (file: string) => { opened.push(file); return 'opened'; } };
  return { root, options, opened };
}

test('deck plugin sync: versions compare by number', () => {
  assert.equal(isNewer('0.6.0.0', '0.5.0.0'), true);
  assert.equal(isNewer('0.5.10.0', '0.5.9.0'), true);
  assert.equal(isNewer('0.5.0.0', '0.5.0.0'), false);
  assert.equal(isNewer('0.5', '0.5.0.1'), false);
});

test('deck plugin sync: a newer plugin in the clone is packed (without logs, with ws) and opened once', async () => {
  const { root, options, opened } = setup('0.5.0.0', '0.6.0.0');
  try {
    const result = await syncDeckPlugin({ ...options, now: 1_000 });
    assert.equal(result.action, 'opened');
    assert.equal(opened.length, 1);
    assert.match(opened[0], /com\.naru\.deck-0\.6\.0\.0\.streamDeckPlugin$/);
    const zip = await JSZip.loadAsync(fs.readFileSync(opened[0]));
    const names = Object.keys(zip.files).filter((name) => !zip.files[name].dir).sort();
    assert.deepEqual(names, [
      'com.naru.deck.sdPlugin/bin/plugin.js',
      'com.naru.deck.sdPlugin/manifest.json',
      'com.naru.deck.sdPlugin/node_modules/ws/lib/websocket.js',
      'com.naru.deck.sdPlugin/node_modules/ws/package.json',
    ]);
    // A server restart right after does not hand it over again; a later one does (Elgato said no, or failed).
    assert.equal((await syncDeckPlugin({ ...options, now: 2_000 })).action, 'recently-tried');
    assert.equal((await syncDeckPlugin({ ...options, now: 1_000 + 31 * 60_000 })).action, 'opened');
    assert.equal(pluginVersion(options.installedDir), '0.5.0.0', 'the installed plugin is left to Elgato');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('deck plugin sync (Windows): Elgato closed, old folder aside, new one unpacked, Elgato started again', async () => {
  const { root, options } = setup('0.5.0.0', '0.6.0.0');
  try {
    const events: string[] = [];
    let up = true;
    const elgato = { running: async () => up, stop: async () => { events.push('stop'); up = false; }, start: () => { events.push('start'); up = true; } };
    const result = await syncDeckPlugin({
      ...options,
      now: 5_000,
      install: (file) => installOnWindows(file, { pluginsDir: path.dirname(options.installedDir), backupDir: path.join(root, 'backup'), elgato, stamp: 'T' }),
    });
    assert.equal(result.action, 'installed');
    assert.equal(result.action === 'installed' && result.how, 'replaced');
    assert.deepEqual(events, ['stop', 'start']);
    assert.equal(pluginVersion(options.installedDir), '0.6.0.0');
    assert.ok(fs.existsSync(path.join(options.installedDir, 'node_modules', 'ws', 'package.json')), 'ws comes along');
    assert.ok(!fs.existsSync(path.join(options.installedDir, 'logs')), 'logs stay with the old folder');
    assert.equal(pluginVersion(path.join(root, 'backup', 'com.naru.deck.sdPlugin-0.5.0.0-T')), '0.5.0.0', 'the old one is kept aside');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('deck plugin sync (Windows): Elgato not running stays closed', async () => {
  const { root, options } = setup('0.5.0.0', '0.6.0.0');
  try {
    const events: string[] = [];
    const elgato = { running: async () => false, stop: async () => { events.push('stop'); }, start: () => { events.push('start'); } };
    const result = await syncDeckPlugin({ ...options, install: (file) => installOnWindows(file, { pluginsDir: path.dirname(options.installedDir), backupDir: path.join(root, 'backup'), elgato }) });
    assert.equal(result.action, 'installed');
    assert.deepEqual(events, []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('deck plugin sync: no plugin installed, or already as new, changes nothing', async () => {
  for (const [installed, source, action] of [[null, '0.6.0.0', 'not-installed'], ['0.6.0.0', '0.6.0.0', 'up-to-date'], ['0.7.0.0', '0.6.0.0', 'up-to-date']] as const) {
    const { root, options, opened } = setup(installed, source);
    try {
      assert.equal((await syncDeckPlugin(options)).action, action);
      assert.equal(opened.length, 0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});
