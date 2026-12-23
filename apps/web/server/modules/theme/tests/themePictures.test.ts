import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';
import sharp from 'sharp';

import { resetGenerationCache } from '../theme.generate.js';
import { renderModelSvg, svgProblem, treatPhoto } from '../theme.images.js';
import { notePictureFailure, recentPictureFailures, retryPictureFailure, runningPictureJobs, runningPictures, startPictureJob } from '../theme.jobs.js';

// docs/specs/theme-pictures.md §4-B..F (2026-12-10): the AI draws when no service can, photo
// treatments, pictures go on the board as they finish, and the board waits for them.

const GOOD = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="99999" height="99999"><defs><linearGradient id="g"><stop offset="0" stop-color="#f00"/><stop offset="1" stop-color="#00f"/></linearGradient></defs><circle cx="50" cy="50" r="40" fill="url(#g)" stroke="#222" stroke-width="6"/><use href="#g"/></svg>';

test('svgProblem: shapes are fine; nothing outside the document, nothing that runs', () => {
  assert.equal(svgProblem(GOOD), null);
  const bad: [string, RegExp][] = [
    ['<svg viewBox="0 0 1 1"><image href="file:///etc/passwd"/></svg>', /<image>/],
    ['<svg viewBox="0 0 1 1"><use href="http://x/a.svg#b"/></svg>', /inside the SVG/],
    ['<svg viewBox="0 0 1 1"><rect fill="url(https://x/p.png)"/></svg>', /url\(\)/],
    ['<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg viewBox="0 0 1 1"/>', /DOCTYPE/],
    ['<svg viewBox="0 0 1 1"><script>alert(1)</script></svg>', /script/],
    ['<svg viewBox="0 0 1 1" onload="x()"></svg>', /event/],
    ['<svg viewBox="0 0 1 1"><style>@import "http://x/a.css";</style></svg>', /@import/],
    ['<svg width="10" height="10"></svg>', /viewBox/],
    ['<html><svg viewBox="0 0 1 1"/></html>', /start with <svg>/],
  ];
  for (const [svg, why] of bad) assert.match(svgProblem(svg) ?? 'accepted', why, svg);
  assert.match(svgProblem(`<svg viewBox="0 0 1 1">${'<rect/>'.repeat(40_000)}</svg>`) ?? '', /larger than/);
});

test('renderModelSvg: drawn at the slot size whatever the SVG claims, transparent around a mark', async () => {
  const mark = await renderModelSvg(GOOD, 'mark');
  const meta = await sharp(mark).metadata();
  assert.deepEqual([meta.width, meta.height, meta.hasAlpha], [1024, 1024, true]);
  const corner = await sharp(mark).extract({ left: 0, top: 0, width: 4, height: 4 }).raw().toBuffer();
  assert.equal(corner[3], 0, 'outside the circle stays clear');
  const land = await sharp(await renderModelSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 90"><rect width="160" height="90" fill="#cde"/></svg>', 'landscape-photo')).metadata();
  assert.deepEqual([land.width, land.height], [2400, 1350]);
  await assert.rejects(renderModelSvg('<svg viewBox="0 0 1 1"><image href="a.png"/></svg>', 'mark'), /SVG refused/);
});

test('treatPhoto: five treatments give pictures; duotone stays between the ink and ground colours', async () => {
  const photo = await sharp({ create: { width: 320, height: 180, channels: 3, background: '#7a9c4e' } }).composite([{ input: await sharp({ create: { width: 160, height: 180, channels: 3, background: '#f0e0c0' } }).png().toBuffer(), left: 160, top: 0 }]).png().toBuffer();
  const colours = { ink: '#1a2a40', ground: '#f6efe2', primary: '#3b5b7a', accent: '#d08040' };
  for (const treat of ['duotone', 'poster', 'paper', 'ink', 'soft'] as const) {
    const out = await treatPhoto(photo, treat, colours);
    const meta = await sharp(out).metadata();
    assert.equal(meta.format, 'png', treat);
    assert.ok(meta.width! >= 160, treat);
  }
  const duo = await sharp(await treatPhoto(photo, 'duotone', colours)).raw().toBuffer({ resolveWithObject: true });
  for (let i = 0; i < duo.data.length; i += duo.info.channels * 997) {
    const [r, g, b] = [duo.data[i], duo.data[i + 1], duo.data[i + 2]];
    assert.ok(r >= 0x1a - 1 && r <= 0xf6 + 1 && g >= 0x2a - 1 && g <= 0xef + 1 && b >= 0x40 - 1 && b <= 0xe2 + 1, `${r},${g},${b}`);
  }
});

test('picture jobs: counted per board with slot metadata, retryable failures, ended once', () => {
  const end1 = startPictureJob('dtest000001', { slot: 'landscape', name: '수채화 노을' });
  const end2 = startPictureJob('dtest000001', { slot: 'character', name: '치즈 냥이' });
  assert.equal(runningPictures('dtest000001'), 2);
  assert.equal(runningPictures('dother00001'), 0);
  const active = runningPictureJobs('dtest000001');
  assert.equal(active.length, 2);
  assert.deepEqual(active.map((j) => [j.slot, j.name]), [['landscape', '수채화 노을'], ['character', '치즈 냥이']]);
  end1(); end1();
  assert.equal(runningPictures('dtest000001'), 1);
  assert.equal(runningPictures('dtest000001', () => Date.now() + 41 * 60_000), 0, 'longer than any picture run');
  end2();

  let retried = 0;
  const fid = notePictureFailure('dtest000002', '달빛 정원', 'server busy', { slot: 'landscape', retry: () => { retried += 1; } });
  const list = recentPictureFailures('dtest000002');
  assert.equal(list.length, 1);
  assert.equal(list[0].id, fid);
  assert.equal(list[0].slot, 'landscape');
  assert.equal(list[0].canRetry, true);
  assert.equal(retryPictureFailure('dtest000002', fid), true);
  assert.equal(retried, 1);
  assert.equal(recentPictureFailures('dtest000002').length, 0);
  assert.equal(retryPictureFailure('dtest000002', fid), false);
});

test('theme_asset: draw and from_photo+treat go on the board with `add`; no service says to draw; /apply waits for pictures', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-pictures-'));
  const before = { themes: process.env.NARU_THEMES_DIR, service: process.env.NARU_THEME_IMAGE_SERVICE };
  process.env.NARU_THEMES_DIR = dir;
  process.env.NARU_THEME_IMAGE_SERVICE = 'off';
  resetGenerationCache();
  try {
    const { createDraft, draftsDir, readDraft } = await import('../theme.drafts.js');
    const { createThemeTools } = await import('../theme.tools.js');
    const photo = await sharp({ create: { width: 640, height: 360, channels: 3, background: '#507090' } }).png().toBuffer();
    const draft = await createDraft({ concept: '고양이', photo }, {}, dir);
    const tools = createThemeTools({ cwd: path.join(draftsDir(dir), draft.id), userId: null });
    const asset = tools.find((t) => t.name === 'theme_asset')!;
    const call = (args: Record<string, unknown>) => asset.handler(args as never, {} as never) as Promise<{ content: { type: string; text?: string }[]; isError?: boolean }>;
    const text = (result: { content: { type: string; text?: string }[] }) => result.content.find((c) => c.type === 'text')?.text ?? '';

    const status = await call({ action: 'status' });
    assert.match(text(status), /No picture service on this computer.*draw \(SVG\)/);
    const generated = await call({ action: 'generate', as: 'mark', prompt: 'a cat face' });
    assert.ok(generated.isError);
    assert.match(text(generated), /Use draw \(SVG\), from_photo with treat/);

    const drawn = await call({ action: 'draw', as: 'mark', svg: GOOD, add: { slot: 'icon', name: '동그라미 냥', line: '한 도형 마크', select: true, tile: 'primary' } });
    assert.ok(!drawn.isError, text(drawn));
    const drawnBody = JSON.parse(text(drawn));
    assert.ok(drawnBody.added[0].option, text(drawn));
    let fresh = readDraft(draft.id, dir);
    const iconOption = fresh.slots.icon.options.find((o) => o.id === drawnBody.added[0].option)!;
    assert.equal(iconOption.name, '동그라미 냥');
    assert.deepEqual({ ...(iconOption.value as object), assetId: 'x' }, { mark: 'asset', assetId: 'x', tile: 'primary' });
    assert.equal(fresh.slots.icon.picked, iconOption.id, 'select puts it on');

    const treated = await call({ action: 'from_photo', as: 'landscape-photo', treat: 'duotone', anchor: 'center', add: { slot: 'landscape', name: '두 색 사진' } });
    assert.ok(!treated.isError, text(treated));
    fresh = readDraft(draft.id, dir);
    assert.ok(fresh.slots.landscape.options.some((o) => o.name === '두 색 사진'));

    const wrong = await call({ action: 'draw', as: 'mark', svg: GOOD, add: { slot: 'landscape', name: '안 맞는 칸' } });
    assert.ok(wrong.isError);
    assert.match(text(wrong), /add\.slot landscape takes landscape-photo or landscape-mask, not mark/, 'said before any time is spent');

    // A wide drawing fills the frame: no black bands from a square viewBox.
    const square = await call({ action: 'draw', as: 'landscape-photo', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#e0c080"/></svg>', add: { slot: 'landscape', name: '네모 그림' } });
    assert.ok(!square.isError, text(square));
    const squareNote = JSON.parse(text(square)).assets[0];
    const { readAsset, assetPath } = await import('../theme.drafts.js');
    const squareFile = assetPath(draft.id, readAsset(draft.id, squareNote.asset, dir).file, dir);
    const edge = await sharp(squareFile).extract({ left: 0, top: 0, width: 2, height: 2 }).removeAlpha().raw().toBuffer();
    assert.ok(edge[0] > 150, `left edge is the drawing, not black (${edge[0]})`);

    // The photo switch: off means the photo is not sent to the picture service.
    const { updateDraftInfo } = await import('../theme.drafts.js');
    updateDraftInfo(draft.id, { photoForPictures: false }, dir);
    const tools2 = createThemeTools({ cwd: path.join(draftsDir(dir), draft.id), userId: null });
    const read = tools2.find((t) => t.name === 'theme_board_read')!;
    const readText = ((await read.handler({} as never, {} as never)) as { content: { type: string; text?: string }[] }).content[0].text!;
    assert.match(readText, /turned OFF sending it to the picture service/);

    // The AI's own apply waits for pictures too.
    const apply = tools.find((t) => t.name === 'theme_apply')!;
    const endHeld = startPictureJob(draft.id);
    const held = await apply.handler({} as never, {} as never) as { isError?: boolean; content: { text?: string }[] };
    assert.ok(held.isError);
    assert.match(held.content[0].text!, /still being made/);
    endHeld();
    assert.equal(runningPictures(draft.id), 0, 'every job ended');

    // The board's /apply waits while a picture is being made.
    const app = express().use(express.json()).use('/api/theme', (await import('../theme.board.routes.js')).createThemeBoardRouter({ dir: () => dir, currentLook: async () => null, userIdOf: () => null }));
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    try {
      const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/theme`;
      const end = startPictureJob(draft.id);
      const view = await (await fetch(`${base}/drafts/${draft.id}`)).json() as { pictures: { running: number } };
      assert.equal(view.pictures.running, 1);
      const refused = await fetch(`${base}/drafts/${draft.id}/apply`, { method: 'POST' });
      assert.equal(refused.status, 409);
      assert.match(((await refused.json()) as { error: string }).error, /1/);
      end();
      assert.equal((await fetch(`${base}/drafts/${draft.id}/apply`, { method: 'POST' })).status, 200);
    } finally { server.close(); }
  } finally {
    if (before.themes === undefined) delete process.env.NARU_THEMES_DIR; else process.env.NARU_THEMES_DIR = before.themes;
    if (before.service === undefined) delete process.env.NARU_THEME_IMAGE_SERVICE; else process.env.NARU_THEME_IMAGE_SERVICE = before.service;
    resetGenerationCache();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
