import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';

import { FONT_CATALOG, GOOGLE_FONTS_COMMIT, findFont } from '../../../../shared/fontCatalog.js';
import { compressFontCopies, fontFilePath, fontStatus, installFont, isInstalled } from '../theme.fonts.js';
import { createThemeRouter } from '../theme.routes.js';
import { packCss, validatePack } from '../theme.packs.js';

// naru (2026-12-01): free fonts downloaded on demand — only from the pinned commit, only at their catalog size.

const fakeFetch = (overrides: { badSize?: boolean; notFont?: boolean } = {}) => {
  const calls: string[] = [];
  const fetchImpl = async (url: string) => {
    calls.push(url);
    if (url.endsWith('OFL.txt')) return new Response('SIL Open Font License 1.1');
    const file = decodeURIComponent(url.split('/').pop() ?? '');
    const entry = FONT_CATALOG.flatMap((font) => (font.source.kind === 'google' ? font.source.files : [])).find((f) => f.file === file);
    const size = (entry?.bytes ?? 10) + (overrides.badSize ? 1 : 0);
    const bytes = Buffer.alloc(size);
    if (!overrides.notFont) Buffer.from([0, 1, 0, 0]).copy(bytes);
    return new Response(bytes);
  };
  return { calls, fetchImpl };
};

test('a font downloads from the pinned Google Fonts commit, with its licence, once', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-fonts-'));
  try {
    const { calls, fetchImpl } = fakeFetch();
    assert.equal(isInstalled(findFont('do-hyeon')!, dir), false);
    await Promise.all([installFont('do-hyeon', { dir, fetchImpl }), installFont('do-hyeon', { dir, fetchImpl })]);
    assert.ok(calls.every((url) => url.startsWith(`https://raw.githubusercontent.com/google/fonts/${GOOGLE_FONTS_COMMIT}/ofl/dohyeon/`)), calls.join(' '));
    assert.equal(calls.filter((url) => url.endsWith('.ttf')).length, 1, 'two pickers, one download');
    assert.ok(fs.existsSync(path.join(dir, 'do-hyeon', 'OFL.txt')));
    assert.equal(fontStatus(dir).find((f) => f.id === 'do-hyeon')?.installed, true);
    assert.equal(fontStatus(dir).find((f) => f.id === 'pretendard')?.installed, true, 'the app\'s own fonts are always there');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a file of the wrong size or not a font is refused and not kept', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-fonts-'));
  try {
    await assert.rejects(installFont('jua', { dir, fetchImpl: fakeFetch({ badSize: true }).fetchImpl }), /expected/);
    await assert.rejects(installFont('jua', { dir, fetchImpl: fakeFetch({ notFont: true }).fetchImpl }), /not a font/);
    assert.equal(isInstalled(findFont('jua')!, dir), false);
    await assert.rejects(installFont('comic-sans', { dir }), /not a catalog font/);
    await assert.rejects(fontFilePath('jua', '../../etc/passwd', { dir }), /not a file of this font/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the routes: list, install, and a file a page asks for (downloaded on the way)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-fonts-'));
  const original = globalThis.fetch;
  const fake = fakeFetch();
  const app = express().use('/api/theme', createThemeRouter({ dir: () => dir, fontsDir: () => dir }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/theme`;
  try {
    // The routes download through the global fetch; only font URLs go to the fake.
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => (String(url).startsWith('https://raw.githubusercontent.com/') ? fake.fetchImpl(String(url)) : original(url, init))) as typeof fetch;
    const list = (await (await original(`${base}/fonts`)).json()) as { fonts: { id: string; installed: boolean }[] };
    assert.equal(list.fonts.find((f) => f.id === 'gaegu')?.installed, false);
    const file = await original(`${base}/fonts/gaegu/Gaegu-Regular.ttf`);
    assert.equal(file.status, 200);
    assert.equal(file.headers.get('content-type'), 'font/ttf');
    assert.equal((await original(`${base}/fonts/gaegu/nope.ttf`)).status, 404);
  } finally {
    globalThis.fetch = original;
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('naru startup-speed S5: a font goes out as its Brotli copy once that is made, the TTF untouched', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-fonts-'));
  const app = express().use('/api/theme', createThemeRouter({ dir: () => dir, fontsDir: () => dir }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/theme`;
  try {
    await installFont('jua', { dir, fetchImpl: fakeFetch().fetchImpl });
    const ttf = path.join(dir, 'jua', 'Jua-Regular.ttf');
    const raw = fs.readFileSync(ttf);
    // First ask: no copies yet, so the TTF goes out and the copies are started.
    const first = await fetch(`${base}/fonts/jua/Jua-Regular.ttf`, { headers: { 'Accept-Encoding': 'br, gzip' } });
    assert.equal(first.headers.get('content-encoding'), null);
    assert.equal(Buffer.from(await first.arrayBuffer()).length, raw.length);
    await compressFontCopies(ttf);
    const second = await fetch(`${base}/fonts/jua/Jua-Regular.ttf`, { headers: { 'Accept-Encoding': 'br, gzip' } });
    assert.equal(second.headers.get('content-encoding'), 'br');
    assert.equal(second.headers.get('content-type'), 'font/ttf');
    assert.ok(Buffer.from(await second.arrayBuffer()).equals(raw), 'decodes to the very same font');
    const gzipOnly = await fetch(`${base}/fonts/jua/Jua-Regular.ttf`, { headers: { 'Accept-Encoding': 'gzip' } });
    assert.equal(gzipOnly.headers.get('content-encoding'), 'gzip');
    const plain = await fetch(`${base}/fonts/jua/Jua-Regular.ttf`, { headers: { 'Accept-Encoding': 'identity' } });
    assert.equal(plain.headers.get('content-encoding'), null);
    assert.equal(isInstalled(findFont('jua')!, dir), true, 'the copies leave the installed TTF as it was');
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a theme pack may name a catalog font that suits the role; the CSS names the family the page loads', () => {
  const GOOD = { id: 'ink', name: { ko: '먹', en: 'Ink' }, base: 'sumuk', seed: { ground: '#f4f0e7', ink: '#1f1d1a', primary: '#292724', accent: '#7ca8ba' } };
  const css = packCss(validatePack({ ...GOOD, fonts: { heading: 'nanum-myeongjo', brush: 'nanum-brush-script' } }));
  assert.match(css, /--naru-font-heading: "naru Nanum Myeongjo", serif;/);
  assert.match(css, /--naru-font-brush: "naru Nanum Brush Script", cursive;/);
  assert.throws(() => validatePack({ ...GOOD, fonts: { heading: 'nanum-brush-script' } }), /heading font/, 'a brush-only font is not a heading font');
});
