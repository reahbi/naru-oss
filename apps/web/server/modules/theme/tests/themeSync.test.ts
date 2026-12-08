import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';
import sharp from 'sharp';

import { appIconFor } from '../theme.appicon.js';
import { packArtInfo } from '../theme.art.js';
import { computeThemeColors } from '../theme.colors.js';
import { listPacks, readPack, shippedPacks } from '../theme.packs.js';
import { createThemeRouter } from '../theme.routes.js';
import { FROM_HUB, createThemeMirror, mirrorHubPacks } from '../theme.sync.js';
import type { HubCall } from '../theme.sync.js';

// naru (docs/specs/theming.md §1, P1): every computer keeps a copy of the hub's packs.

const PACK = {
  id: 'snow', name: { ko: '눈', en: 'Snow' }, base: 'sumuk',
  seed: { ground: '#f4f6f8', ink: '#1a1d22', primary: '#2a5db0', accent: '#7ab0d0' },
  art: { boat: { file: 'art/boat.png' } },
  icon: { mark: { file: 'icon/mark.png' }, tile: 'background' },
};

async function withHub(run: (ctx: { hubDir: string; hereDir: string; call: HubCall; base: string }) => Promise<void>) {
  const hubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-hub-themes-'));
  const hereDir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-here-themes-'));
  fs.mkdirSync(path.join(hubDir, 'snow', 'art'), { recursive: true });
  fs.writeFileSync(path.join(hubDir, 'snow', 'theme.json'), JSON.stringify(PACK));
  await sharp({ create: { width: 108, height: 124, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } }).png().toFile(path.join(hubDir, 'snow', 'art', 'boat.png'));
  fs.mkdirSync(path.join(hubDir, 'snow', 'icon'));
  await sharp({ create: { width: 256, height: 256, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } }).png().toFile(path.join(hubDir, 'snow', 'icon', 'mark.png'));
  fs.writeFileSync(path.join(hubDir, 'snow', 'art', 'secret.png'), 'not named by theme.json');
  const app = express().use('/api/theme', createThemeRouter({ dir: () => hubDir }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/theme`;
  try {
    await run({ hubDir, hereDir, call: (p) => fetch(`${base}${p}`), base });
  } finally {
    server.close();
    fs.rmSync(hubDir, { recursive: true, force: true });
    fs.rmSync(hereDir, { recursive: true, force: true });
  }
}

test('a copy arrives whole, unchanged packs are kept, a changed picture comes again', async () => {
  await withHub(async ({ hubDir, hereDir, call }) => {
    const first = await mirrorHubPacks(hereDir, call);
    assert.deepEqual(first.copied, ['snow']);
    assert.deepEqual(fs.readdirSync(path.join(hereDir, 'snow')).sort(), [FROM_HUB, 'art', 'icon', 'theme.json'].sort());
    assert.deepEqual(fs.readdirSync(path.join(hereDir, 'snow', 'art')), ['boat.png'], 'only the pictures theme.json names travel');
    assert.deepEqual(fs.readdirSync(path.join(hereDir, 'snow', 'icon')), ['mark.png'], 'the icon mark travels too');
    assert.deepEqual((await mirrorHubPacks(hereDir, call)).kept, ['snow']);

    await sharp({ create: { width: 108, height: 124, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0.5 } } }).png().toFile(path.join(hubDir, 'snow', 'art', 'boat.png'));
    assert.deepEqual((await mirrorHubPacks(hereDir, call)).copied, ['snow']);
    assert.ok(fs.readFileSync(path.join(hereDir, 'snow', 'art', 'boat.png')).equals(fs.readFileSync(path.join(hubDir, 'snow', 'art', 'boat.png'))));
    assert.deepEqual(fs.readdirSync(hereDir).filter((name) => name.startsWith('.')), [], 'no half-made folders left');
  });
});

test('a pack the hub dropped goes, unless it was made here', async () => {
  await withHub(async ({ hubDir, hereDir, call }) => {
    await mirrorHubPacks(hereDir, call);
    fs.mkdirSync(path.join(hereDir, 'mine'));
    fs.writeFileSync(path.join(hereDir, 'mine', 'theme.json'), JSON.stringify({ ...PACK, id: 'mine', art: undefined }));
    fs.rmSync(path.join(hubDir, 'snow'), { recursive: true });
    const result = await mirrorHubPacks(hereDir, call);
    assert.deepEqual(result.removed, ['snow']);
    assert.ok(fs.existsSync(path.join(hereDir, 'mine', 'theme.json')), 'a pack made on this computer stays');
  });
});

test('a file changed on the way, or a bad pack, never replaces the copy in use', async () => {
  await withHub(async ({ hubDir, hereDir, call }) => {
    await mirrorHubPacks(hereDir, call);
    const before = fs.readFileSync(path.join(hereDir, 'snow', 'theme.json'), 'utf8');
    fs.writeFileSync(path.join(hubDir, 'snow', 'theme.json'), JSON.stringify({ ...PACK, name: { ko: '새 눈', en: 'New snow' } }));
    const tampered: HubCall = async (p) => {
      const answer = await call(p);
      return p.includes('/file?') ? new Response('{"id":"snow"}', { status: 200 }) : answer;
    };
    const result = await mirrorHubPacks(hereDir, tampered);
    assert.match(result.failed[0]?.reason ?? '', /changed on the way/);
    assert.equal(fs.readFileSync(path.join(hereDir, 'snow', 'theme.json'), 'utf8'), before);

    fs.writeFileSync(path.join(hubDir, 'snow', 'theme.json'), JSON.stringify({ ...PACK, css: 'body{}' }));
    // The hub cannot read its own pack now (it reports it as a problem): nothing comes, and the working copy here stays.
    const again = await mirrorHubPacks(hereDir, call);
    assert.deepEqual([again.copied, again.removed], [[], []]);
    assert.equal(fs.readFileSync(path.join(hereDir, 'snow', 'theme.json'), 'utf8'), before);
  });
});

test('the hub hands out only the pack\'s own files', async () => {
  await withHub(async ({ base }) => {
    const files = (await (await fetch(`${base}/packs/snow/files`)).json()) as { files: { path: string; sha256: string }[] };
    assert.deepEqual(files.files.map((f) => f.path).sort(), ['art/boat.png', 'icon/mark.png', 'theme.json']);
    assert.equal((await fetch(`${base}/packs/snow/file?path=art/boat.png`)).status, 200);
    for (const bad of ['art/secret.png', '../snow/theme.json', 'art/../theme.json', '/etc/passwd', '']) {
      assert.equal((await fetch(`${base}/packs/snow/file?path=${encodeURIComponent(bad)}`)).status, 404, bad);
    }
  });
});

test('a page asking for a pack this computer lacks gets it from the hub first', async () => {
  await withHub(async ({ hereDir, call }) => {
    const mirror = createThemeMirror({ dir: () => hereDir, hub: () => call, log: { log: () => {}, warn: () => {} } });
    const app = express().use('/api/theme', createThemeRouter({ dir: () => hereDir, fetchMissing: (id) => mirror.fetchMissing(id) }));
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const here = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/theme`;
    try {
      const style = await fetch(`${here}/packs/snow/style`);
      assert.equal(style.status, 200);
      assert.equal(((await style.json()) as { base: string }).base, 'sumuk');
      assert.equal((await fetch(`${here}/packs/nowhere/style`)).status, 404);
    } finally {
      server.close();
    }
  });
});

test('a leftover folder with a shipped id (made on the board before it shipped) does not hide the shipped pack', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-leftover-themes-'));
  try {
    // 2026-12-02's 냥이 코딩: same id, no boat, no character pictures on this computer.
    const shipped = shippedPacks().find((pack) => pack.id === 'kitty-coding');
    assert.ok(shipped);
    fs.mkdirSync(path.join(dir, 'kitty-coding', 'art'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'kitty-coding', 'theme.json'), JSON.stringify({
      id: 'kitty-coding', name: { ko: '옛 냥이', en: 'Old kitty' }, base: 'warm', seed: shipped.seed,
      character: { file: 'art/character.png', mode: 'colour' }, icon: { mark: 'character', tile: 'background' },
    }));
    const pack = readPack('kitty-coding', dir);
    assert.equal(pack.name.ko, shipped.name.ko);
    assert.ok(pack.art.boat, 'the shipped paw is the boat');
    const listing = listPacks(dir);
    assert.deepEqual(listing.packs.filter((entry) => entry.id === 'kitty-coding').map((entry) => [entry.name.ko, entry.shipped]), [[shipped.name.ko, true]]);
    const art = await packArtInfo(dir, pack, computeThemeColors(pack.seed, pack.overrides));
    assert.deepEqual(art.problems, []);
    const icon = await appIconFor('kitty-coding', dir);
    assert.ok(icon, 'the app icon is made from the shipped character');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the hub itself copies nothing', async () => {
  const mirror = createThemeMirror({ dir: () => '/nonexistent', hub: () => null });
  assert.equal(await mirror.run(), null);
  assert.equal(await mirror.fetchMissing('snow'), false);
});

test('packs that come with naru: listed everywhere, readable without a folder, readable colours, never copied', async () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-empty-themes-'));
  try {
    const listing = listPacks(empty);
    assert.deepEqual(listing.packs.map((pack) => pack.id), ['kitty-coding', 'deep-sea']);
    assert.ok(listing.packs.every((pack) => pack.shipped));
    for (const pack of shippedPacks()) {
      assert.equal(readPack(pack.id, empty).id, pack.id);
      const colors = computeThemeColors(pack.seed, pack.overrides);
      for (const side of ['light', 'dark'] as const) {
        for (const [pair, ratio] of Object.entries(colors.checks[side])) assert.ok(ratio >= (pair === 'foreground/background' ? 7 : 4.5), `${pack.id} ${side} ${pair} ${ratio}`);
      }
    }
    // 냥이 코딩 ships with its bundled art and custom app icon; 깊은 바다 keeps naru's 수묵 icons.
    const kitty = readPack('kitty-coding', empty);
    const kittyArt = await packArtInfo(empty, kitty, computeThemeColors(kitty.seed, kitty.overrides));
    assert.deepEqual(kittyArt.problems, []);
    assert.ok(kittyArt.info.landscape && kittyArt.info.chat && kittyArt.info.boat && kittyArt.info.character?.small);
    const kittyIcon = await appIconFor('kitty-coding', empty);
    assert.ok(kittyIcon && fs.existsSync(path.join(kittyIcon.folder, 'png-256.png')));
    assert.equal(await appIconFor('deep-sea', empty), null);
  } finally {
    fs.rmSync(empty, { recursive: true, force: true });
  }
  await withHub(async ({ hereDir, call }) => {
    const result = await mirrorHubPacks(hereDir, call);
    assert.deepEqual(result.copied, ['snow'], 'only the hub\'s own pack travels');
    assert.deepEqual(result.failed, []);
  });
});
