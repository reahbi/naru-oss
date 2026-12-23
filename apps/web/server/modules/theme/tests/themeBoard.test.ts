import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';
import sharp from 'sharp';

import { createThemeBoardRouter } from '../theme.board.routes.js';
import { addOption } from '../theme.drafts.js';

// naru (docs/specs/theming.md §3 · §5, P3 · P4): the board over HTTP, from a photo to an applied pack and its app icon.
// No real picture service in these tests (the test computer may have Antigravity or gcloud signed in).
process.env.NARU_THEME_IMAGE_SERVICE ??= 'off';

test('board: photo → server-filled draft → pick → preview style → apply → the app icon follows', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-board-'));
  let look: string | null = null;
  const app = express().use(express.json({ limit: '50mb' })).use('/api/theme', createThemeBoardRouter({ dir: () => dir, currentLook: async () => look, userIdOf: () => null }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/theme`;
  const json = async (p: string, init?: RequestInit) => { const r = await fetch(`${base}${p}`, init); return { status: r.status, body: await r.json() as any }; }; // eslint-disable-line @typescript-eslint/no-explicit-any
  const post = (p: string, body: unknown) => json(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1800" height="1000"><rect width="1800" height="1000" fill="#203040"/><circle cx="1400" cy="700" r="220" fill="#e0a050"/></svg>`;
    const photo = (await sharp(Buffer.from(svg)).jpeg().toBuffer()).toString('base64');
    const created = await post('/drafts', { concept: '저녁 노을 바다', photo });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const { draft, assets } = created.body;
    assert.equal(draft.slots.landscape.options[0].name, '올린 사진');
    // Fresh draft with a photo: only the uploaded photo + photo palettes, no pre-filled Sumuk defaults.
    assert.deepEqual(draft.slots.landscape.options.map((o: { name: string }) => o.name), ['올린 사진']);
    assert.deepEqual(draft.slots.character.options, []);
    assert.deepEqual(draft.slots.icon.options, []);
    assert.deepEqual(draft.slots.words.options, []);
    const landscapeAsset = assets[draft.slots.landscape.options[0].value.assetId];
    assert.equal((await fetch(`${base}/drafts/${draft.id}/assets/${landscapeAsset.file}`)).status, 200);
    assert.equal((await fetch(`${base}/drafts/${draft.id}/assets/..%2Fdraft.json`)).status, 404);

    assert.equal(created.body.variants.length, 6, 'six other colourings of the picked concept');
    const varied = await post(`/drafts/${draft.id}/variant`, { index: 2 });
    assert.equal(varied.status, 200);
    const pickedConcept = varied.body.draft.slots.concept.options.find((o: { id: string }) => o.id === varied.body.draft.slots.concept.picked);
    assert.match(pickedConcept.name, / · /);
    assert.equal(varied.body.draft.slots.concept.pinned, true);
    assert.equal((await post(`/drafts/${draft.id}/variant`, { index: 9 })).status, 404);
    // As the board's AI adds it: the character on the theme's ground.
    const { option: iconOption } = addOption(draft.id, 'icon', { name: '캐릭터', value: { mark: 'character', tile: 'background' }, source: 'ai' }, dir);
    const picked = await post(`/drafts/${draft.id}/pick`, { slot: 'icon', option: iconOption.id });
    assert.equal(picked.body.draft.slots.icon.pinned, true);
    const style = await json(`/drafts/${draft.id}/style`);
    assert.equal(style.status, 200);
    assert.equal(style.body.art.landscape.mode, 'photo');
    assert.ok(style.body.tokens.light.background.startsWith('#'), 'colours as values for the phone');

    const more = await post(`/drafts/${draft.id}/more`, { slot: 'concept' });
    assert.equal(more.status, 409, 'no model picked: the AI buttons answer that');

    const applied = await post(`/drafts/${draft.id}/apply`, {});
    assert.equal(applied.status, 200);
    const id = applied.body.id as string;
    assert.ok(fs.existsSync(path.join(dir, id, 'art', 'landscape.webp')));
    assert.deepEqual((await json('/drafts')).body.drafts, []);

    look = 'sumuk';
    assert.deepEqual((await json('/app-icon')).body, { version: null }, 'a built-in look keeps naru\'s icon');
    look = id;
    const icon = await json('/app-icon');
    assert.match(icon.body.version, /^[0-9a-f]{16}$/);
    const ico = Buffer.from(await (await fetch(`${base}/app-icon/win.ico`)).arrayBuffer());
    assert.deepEqual([ico.readUInt16LE(0), ico.readUInt16LE(2)], [0, 1], 'an ICO file');
    assert.ok(ico.readUInt16LE(4) >= 8, 'with every Windows size');
    const mac = await sharp(Buffer.from(await (await fetch(`${base}/app-icon/mac-1024.png`)).arrayBuffer())).metadata();
    assert.deepEqual([mac.width, mac.height, mac.hasAlpha], [1024, 1024, true]);
    assert.equal((await fetch(`${base}/app-icon/evil.exe`)).status, 404);

    // Custom pack can be deleted (and switches active look back to sumuk); built-in/shipped cannot.
    assert.equal((await fetch(`${base}/packs/sumuk`, { method: 'DELETE' })).status, 400);
    assert.equal((await fetch(`${base}/packs/kitty-coding`, { method: 'DELETE' })).status, 400);
    const del = await json(`/packs/${id}`, { method: 'DELETE' });
    assert.equal(del.status, 200);
    assert.deepEqual(del.body, { deleted: true, switchedTo: 'sumuk' });
    assert.equal(fs.existsSync(path.join(dir, id)), false);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('board by hand: own colours, words, pictures for each picture slot (chat backdrop too), a seal, no AI', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-board-hand-'));
  const app = express().use(express.json({ limit: '50mb' })).use('/api/theme', createThemeBoardRouter({ dir: () => dir, currentLook: async () => null, userIdOf: () => null }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/theme`;
  const post = async (p: string, body: unknown) => { const r = await fetch(`${base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() as any }; }; // eslint-disable-line @typescript-eslint/no-explicit-any
  const picked = (draft: any, slot: string) => draft.slots[slot].options.find((o: { id: string }) => o.id === draft.slots[slot].picked); // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    const created = await post('/drafts', { concept: '바다 마을' });
    const id = created.body.draft.id as string;
    assert.deepEqual(created.body.draft.slots.chat.options, [], 'fresh board starts with empty chat slot');
    assert.equal((await post(`/drafts/${id}/apply`, {})).status, 409, 'cannot apply an empty board with no options');

    // Uploading a photo later on a fresh board extracts palettes and picks the uploaded photo; removing clears them.
    const firstPhoto = (await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"><rect width="1600" height="900" fill="#224466"/><circle cx="1100" cy="600" r="240" fill="#f0a040"/></svg>')).jpeg().toBuffer()).toString('base64');
    const withPhoto = await post(`/drafts/${id}/photo`, { photo: firstPhoto });
    assert.equal(withPhoto.status, 200);
    assert.equal(picked(withPhoto.body.draft, 'landscape')?.name, '올린 사진');
    assert.equal(withPhoto.body.draft.slots.concept.options.length, 3);
    const cleared = await post(`/drafts/${id}/photo`, { photo: null });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.body.draft.slots.landscape.options.length, 0);
    assert.equal(cleared.body.draft.slots.concept.options.length, 0);

    const colours = await post(`/drafts/${id}/own`, { slot: 'concept', name: '내가 고친 색', value: { base: 'warm', seed: { ground: '#eef6fb', ink: '#10202c', primary: '#1f6f9a', accent: '#e0893a', first: 'light', corners: 'round', surface: 'paper' }, scenes: {} } });
    assert.equal(colours.status, 200, JSON.stringify(colours.body));
    assert.equal(picked(colours.body.draft, 'concept').name, '내가 고친 색');
    assert.equal(colours.body.draft.slots.concept.pinned, true, 'a hand edit pins the slot');
    assert.equal(picked(colours.body.draft, 'concept').source, 'user');
    assert.equal((await post(`/drafts/${id}/own`, { slot: 'concept', value: { base: 'nope' } })).status, 400, 'checked like the AI\'s options');

    const words = await post(`/drafts/${id}/own`, { slot: 'words', name: '내가 고친 말투', value: { kind: 'own', words: { ko: { verses: [['파도는', '쉬지 않는다']], listLabel: '포구' } } } });
    assert.equal(words.status, 200, JSON.stringify(words.body));

    const svg = (fill: string, w = 1800, h = 1000) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="${fill}"/><circle cx="${w * 0.7}" cy="${h * 0.6}" r="${h * 0.2}" fill="#204060"/></svg>`)).jpeg().toBuffer();
    const chat = await post(`/drafts/${id}/upload`, { slot: 'chat', photo: (await svg('#a8c8e0')).toString('base64') });
    assert.equal(chat.status, 200, JSON.stringify(chat.body));
    assert.equal(picked(chat.body.draft, 'chat').name, '내 사진');
    const land = await post(`/drafts/${id}/upload`, { slot: 'landscape', photo: (await svg('#f0e0c0')).toString('base64') });
    assert.equal(picked(land.body.draft, 'landscape').name, '내 사진');
    const figure = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600"><rect width="600" height="600" fill="#00ff00"/><circle cx="300" cy="300" r="180" fill="#ff6699"/></svg>')).png().toBuffer();
    const character = await post(`/drafts/${id}/upload`, { slot: 'character', photo: figure.toString('base64') });
    assert.equal(character.status, 200, JSON.stringify(character.body));
    const seal = await post(`/drafts/${id}/seal`, { text: '바' });
    assert.equal(picked(seal.body.draft, 'icon').name, "'바' 도장");
    assert.equal((await post(`/drafts/${id}/seal`, { text: '바다마을' })).status, 400);
    assert.equal((await post(`/drafts/${id}/upload`, { slot: 'words', photo: figure.toString('base64') })).status, 400);

    // The composed pack wears all of it: the chat backdrop as its own picture.
    const style = await (await fetch(`${base}/drafts/${id}/style`)).json() as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    assert.ok(style.art.chat.width >= 960, JSON.stringify(style.art.chat));
    assert.equal((await fetch(`${base}/drafts/${id}/art/chat`)).status, 200);
    assert.equal(style.words.ko.listLabel, '포구');
    const clearedChat = await post(`/drafts/${id}/own`, { slot: 'chat', name: '비우기', value: { kind: 'none' } });
    assert.equal(clearedChat.status, 200);
    const emptied = await (await fetch(`${base}/drafts/${id}/style`)).json() as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    assert.deepEqual(emptied.art.chat, { none: true });
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
