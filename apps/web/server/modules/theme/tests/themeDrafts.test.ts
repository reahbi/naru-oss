import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import sharp from 'sharp';

import { addOption, applyDraft, createDraft, deleteDraft, saveDraft, draftPackDir, keptBoard, listDrafts, photoPalette, pickOption, readDraft, seedsFromPalette, setPinned, storeAsset, undoDraft, updateDraftInfo } from '../theme.drafts.js';
import { computeThemeColors } from '../theme.colors.js';
import { packCss, readPack, validatePack } from '../theme.packs.js';

// naru (docs/specs/theming.md §3, P3): drafts — options, picks, pins, undo, the composed pack, apply.

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'naru-drafts-'));
const photo = async () => {
  // Left half a dusky blue, right half warm orange, a pale band: a photo with clear main colours.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#1d2b4f"/><rect x="160" width="160" height="180" fill="#e08a3c"/><rect y="140" width="320" height="40" fill="#f1e9dc"/></svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
};

test('a draft from a few words starts from the built-in looks; every slot has a pick', async () => {
  const dir = tmp();
  try {
    const draft = await createDraft({ concept: '비 오는 밤 네온' }, {}, dir);
    for (const slot of ['concept', 'landscape', 'character', 'icon', 'words'] as const) assert.ok(draft.slots[slot].picked, slot);
    assert.equal(draft.slots.concept.options.length, 3);
    assert.equal(draft.materials.photo, null);
    assert.ok(!draft.slots.landscape.options.some((o) => o.name === '올린 사진'), 'no photo option without a photo');
    assert.ok(listDrafts(dir).some((d) => d.id === draft.id));
    assert.ok(readPack(draft.packId, draftPackDir(draft.id, dir)), 'the picks compose a valid pack at once');
    const empty = await createDraft({}, {}, dir);
    assert.equal(empty.materials.concept, '');
    assert.equal(empty.slots.concept.options.length, 3, 'an empty board starts from the built-in looks');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a photo gives three readable concept seeds from its own colours', async () => {
  const palette = await photoPalette(await photo());
  assert.ok(palette.length >= 3);
  const seeds = seedsFromPalette(palette);
  assert.deepEqual(seeds.map((s) => s.name), ['사진에 가깝게', '차분하게', '진하게']);
  for (const seed of seeds) {
    const colors = computeThemeColors(seed.value.seed);
    for (const side of ['light', 'dark'] as const) assert.ok(colors.checks[side]['foreground/background'] >= 7, `${seed.name} ${side}`);
  }
  const hues = seeds[0].value.seed;
  assert.ok([hues.primary, hues.accent].some((c) => parseInt(c.slice(1, 3), 16) > 150), `the orange is kept as a main colour: ${JSON.stringify(hues)}`);
});

test('picking pins the slot and leaves a note for the chat; the AI cannot change a pinned slot; undo goes back', async () => {
  const dir = tmp();
  try {
    const draft = await createDraft({ concept: '조용한 숲', photo: await photo() }, { landscapePhoto: async (p) => ({ file: await sharp(p).resize(1600, 900).webp().toBuffer() }) }, dir);
    assert.equal(draft.slots.landscape.options[0].name, '올린 사진');
    const second = draft.slots.concept.options[1];
    const picked = pickOption(draft.id, 'concept', second.id, {}, dir);
    assert.equal(picked.slots.concept.pinned, true);
    assert.deepEqual(picked.notes, ['보드에서 컨셉: 차분하게']);
    const { option } = addOption(draft.id, 'concept', { name: '숲 밤', value: { base: 'sumuk', seed: { ground: '#10170f', ink: '#e6efe2', primary: '#8fc28a', accent: '#d4b26a', first: 'dark' }, scenes: {} }, select: true }, dir);
    assert.equal(readDraft(draft.id, dir).slots.concept.picked, second.id, 'select does not override a pin');
    assert.throws(() => pickOption(draft.id, 'concept', option.id, { by: 'ai' }, dir), /pinned/);
    setPinned(draft.id, 'concept', false, dir);
    pickOption(draft.id, 'concept', option.id, { by: 'ai' }, dir);
    assert.equal(readDraft(draft.id, dir).slots.concept.picked, option.id);
    undoDraft(draft.id, dir);
    assert.equal(readDraft(draft.id, dir).slots.concept.picked, second.id, 'undo: the AI pick is gone');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('options are checked when added: bad seeds, unknown assets and long words are refused', async () => {
  const dir = tmp();
  try {
    const draft = await createDraft({ concept: 'x' }, {}, dir);
    assert.throws(() => addOption(draft.id, 'concept', { name: 'bad', value: { base: 'sumuk', seed: { ground: 'red' } } }, dir), /seed/);
    assert.throws(() => addOption(draft.id, 'landscape', { name: 'bad', value: { kind: 'asset', assetId: 'a0000000000' } }, dir), /no asset/);
    assert.throws(() => addOption(draft.id, 'words', { name: 'bad', value: { kind: 'own', words: { ko: { listLabel: 'x'.repeat(30) } } } }, dir), /1-20/);
    assert.throws(() => addOption(draft.id, 'icon', { name: '', value: { mark: 'current' } }, dir), /short name/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('words are taken line by line: a long line or verse is left out and named, the rest is kept (theme-pictures §4-E)', async () => {
  const dir = tmp();
  try {
    const draft = await createDraft({ concept: 'x' }, {}, dir);
    const { option, dropped } = addOption(draft.id, 'words', { name: '냥 말투', value: { kind: 'own', words: {
      ko: { listLabel: '냥이 일', emptyDescription: '왼쪽에서 고르면 냥이가 달려가요.', verses: [['꾹꾹 누르면', '일이 풀린다'], ['이 줄은 열여섯 글자를 훌쩍 넘어 버립니다', '짧은 줄']] },
      en: { listLabel: 'Cat jobs', emptyDescription: 'x'.repeat(80) },
      fr: { listLabel: 'Chat' },
    } } }, dir);
    const words = (option.value as { words: Record<string, Record<string, unknown>> }).words;
    assert.equal(words.ko.listLabel, '냥이 일');
    assert.deepEqual(words.ko.verses, [['꾹꾹 누르면', '일이 풀린다']]);
    assert.equal(words.en.listLabel, 'Cat jobs');
    assert.equal(words.en.emptyDescription, undefined);
    assert.equal(words.fr, undefined);
    assert.equal(dropped.length, 3);
    assert.match(dropped.join(' | '), /verses\[1\].*\| words\.en\.emptyDescription: 1-60.*\| words\.fr: only ko and en|verses\[1\]/);
    // The kept option composes into a valid pack.
    pickOption(draft.id, 'words', option.id, {}, dir);
    const id = applyDraft(draft.id, dir);
    assert.equal(readPack(id, dir).words.ko?.listLabel, '냥이 일');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('apply: the composed pack with its pictures lands in the themes folder, and the draft closes', async () => {
  const dir = tmp();
  try {
    const draft = await createDraft({ concept: 'x', name: { ko: '숲의 밤', en: 'Forest night' } }, {}, dir);
    const character = await sharp({ create: { width: 1024, height: 1024, channels: 4, background: { r: 200, g: 40, b: 90, alpha: 1 } } }).png().toBuffer();
    const note = await storeAsset(draft.id, { kind: 'character', file: character, small: await sharp(character).resize(256).png().toBuffer(), source: 'generated', credit: { service: 'vertex', prompt: 'a fox', date: '2026-11-30' } }, dir);
    addOption(draft.id, 'character', { name: '여우', value: { kind: 'asset', assetId: note.id, mode: 'colour' }, select: true }, dir);
    addOption(draft.id, 'words', { name: '숲 말투', value: { kind: 'own', words: { ko: { listLabel: '숲속에' } } }, select: true }, dir);
    addOption(draft.id, 'icon', { name: '캐릭터', value: { mark: 'character', tile: 'primary' }, select: true }, dir);
    const id = applyDraft(draft.id, dir);
    assert.equal(id, 'forest-night');
    const pack = readPack(id, dir);
    assert.equal(pack.character?.mode, 'colour');
    assert.ok(fs.existsSync(path.join(dir, id, 'art', 'character.png')));
    assert.equal(pack.words.ko?.listLabel, '숲속에');
    const raw = JSON.parse(fs.readFileSync(path.join(dir, id, 'theme.json'), 'utf8'));
    assert.deepEqual(raw.icon, { mark: 'character', tile: 'primary' });
    assert.equal(raw.credits[0].service, 'vertex');
    assert.deepEqual(listDrafts(dir), [], 'the applied board is kept, not listed as a draft');
    // A second draft named the same gets its own id; one based on the pack edits it.
    const again = await createDraft({ concept: 'x', name: { ko: '숲의 밤', en: 'Forest night' } }, {}, dir);
    assert.equal(again.packId, 'forest-night-2');
    deleteDraft(keptBoard(id, dir)!.id, dir); // the fresh path: a pack with no kept board
    const edit = await createDraft({ basedOn: id }, {}, dir);
    assert.equal(edit.packId, id);
    assert.equal(edit.slots.concept.options[0].name, '이 테마 그대로');
    // 2026-12-02: a new theme starts from the one in use — its pieces first and picked, the defaults beside them.
    const fresh = await createDraft({ startFrom: id }, {}, dir);
    assert.notEqual(fresh.packId, id, 'a new pack, not the one in use');
    assert.equal(fresh.basedOn, null);
    assert.deepEqual(fresh.startedFrom, { id, name: { ko: '숲의 밤', en: 'Forest night' } });
    assert.equal(fresh.slots.concept.options[0].name, '쓰던 테마 그대로');
    assert.equal(fresh.slots.concept.picked, fresh.slots.concept.options[0].id);
    const names = (slot: 'character' | 'icon' | 'words') => fresh.slots[slot].options.map((o) => o.name);
    assert.deepEqual(names('character'), ['쓰던 테마의 캐릭터', '기본 선비']);
    assert.deepEqual(names('icon'), ['쓰던 테마의 아이콘', '기본 나룻배']);
    assert.deepEqual(names('words'), ['쓰던 테마의 말투', '기본 말투']);
    for (const slot of ['character', 'icon', 'words'] as const) assert.equal(fresh.slots[slot].picked, fresh.slots[slot].options[0].id);
    // A built-in look in use: nothing to carry, the defaults alone.
    const plain = await createDraft({ startFrom: 'sumuk' }, {}, dir);
    assert.deepEqual(plain.slots.character.options.map((o) => o.name), ['기본 선비']);
    assert.equal(plain.startedFrom, undefined);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a first-screen picture brings the picture layout with it; "그림 없이" the centred one', async () => {
  const dir = tmp();
  try {
    const draft = await createDraft({ concept: 'x', photo: await photo() }, { landscapePhoto: async (p) => ({ file: await sharp(p).resize(1600, 900).webp().toBuffer() }) }, dir);
    const warm = addOption(draft.id, 'concept', { name: '따뜻', value: { base: 'warm', seed: { ground: '#fbf4ec', ink: '#2b1d16', primary: '#c4532a', accent: '#d9973d' }, scenes: {} }, select: true }, dir);
    void warm;
    assert.equal(readPack(draft.packId, draftPackDir(draft.id, dir)).scenes.firstScreen, 'landscape', 'the photo is picked: shown even on a warm base');
    const { option: none } = addOption(draft.id, 'landscape', { name: '그림 없이', value: { kind: 'none' } }, dir);
    pickOption(draft.id, 'landscape', none.id, {}, dir);
    assert.equal(readPack(draft.packId, draftPackDir(draft.id, dir)).scenes.firstScreen, 'centered');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a picked character brings the brush wordmark with it (shown beside 나루)', async () => {
  const dir = tmp();
  try {
    const draft = await createDraft({ concept: 'x' }, {}, dir);
    addOption(draft.id, 'concept', { name: '따뜻', value: { base: 'warm', seed: { ground: '#fbf4ec', ink: '#2b1d16', primary: '#c4532a', accent: '#d9973d' }, scenes: {} }, select: true }, dir);
    assert.equal(readPack(draft.packId, draftPackDir(draft.id, dir)).scenes.wordmark, undefined, 'the base (tile) until a character is picked');
    const character = await sharp({ create: { width: 1024, height: 1024, channels: 4, background: { r: 200, g: 40, b: 90, alpha: 1 } } }).png().toBuffer();
    const note = await storeAsset(draft.id, { kind: 'character', file: character, source: 'generated' }, dir);
    addOption(draft.id, 'character', { name: '고양이', value: { kind: 'asset', assetId: note.id, mode: 'colour' }, select: true }, dir);
    assert.equal(readPack(draft.packId, draftPackDir(draft.id, dir)).scenes.wordmark, 'brush');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('고치기: a draft from a pack keeps its own pictures, character, boat and icon picked — applying it changes nothing', async () => {
  const dir = tmp();
  try {
    const first = await createDraft({ concept: 'x', name: { ko: '원본', en: 'Original' }, photo: await photo() }, { landscapePhoto: async (p) => ({ file: await sharp(p).resize(1600, 900).webp().toBuffer() }) }, dir);
    const character = await sharp({ create: { width: 1024, height: 1024, channels: 4, background: { r: 200, g: 40, b: 90, alpha: 1 } } }).png().toBuffer();
    const note = await storeAsset(first.id, { kind: 'character', file: character, small: await sharp(character).resize(256).png().toBuffer(), source: 'generated' }, dir);
    const boat = await storeAsset(first.id, { kind: 'boat', file: await sharp({ create: { width: 108, height: 124, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } }).png().toBuffer(), source: 'generated' }, dir);
    addOption(first.id, 'character', { name: 'c', value: { kind: 'asset', assetId: note.id, mode: 'colour', boatAssetId: boat.id }, select: true }, dir);
    addOption(first.id, 'icon', { name: 'i', value: { mark: 'character', tile: 'primary' }, select: true }, dir);
    const id = applyDraft(first.id, dir);
    const before = JSON.parse(fs.readFileSync(path.join(dir, id, 'theme.json'), 'utf8'));
    const files = (p: string) => fs.readFileSync(path.join(dir, id, p));
    const landscapeBefore = files('art/landscape.webp');

    deleteDraft(keptBoard(id, dir)!.id, dir); // the fresh path: a pack with no kept board
    const edit = await createDraft({ basedOn: id }, {}, dir);
    for (const slot of ['landscape', 'character', 'icon'] as const) {
      const picked = edit.slots[slot].options.find((o) => o.id === edit.slots[slot].picked);
      assert.match(picked?.name ?? '', /^이 테마의/, `${slot}: ${picked?.name}`);
    }
    applyDraft(edit.id, dir);
    const after = JSON.parse(fs.readFileSync(path.join(dir, id, 'theme.json'), 'utf8'));
    for (const key of ['character', 'icon', 'seed', 'base']) assert.deepEqual(after[key], before[key], key);
    const [packBefore, packAfter] = [validatePack(before, id), validatePack(after, id)];
    assert.deepEqual(packAfter.art, packBefore.art, 'the same pictures (defaults filled)');
    assert.deepEqual(packAfter.scenes, packBefore.scenes);
    assert.ok(files('art/landscape.webp').equals(landscapeBefore), 'the same picture bytes');
    assert.ok(fs.existsSync(path.join(dir, id, 'art', 'boat.png')));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('colour variants: six readable other colourings of a concept, made without an AI', async () => {
  const { colorVariants } = await import('../theme.drafts.js');
  const base = { base: 'sumuk' as const, seed: { ground: '#f4f0e7', ink: '#1f1d1a', primary: '#b6542b', accent: '#7ca8ba', first: 'light' as const, corners: 'soft' as const, surface: 'paper' as const }, scenes: { flowMap: 'river' as const } };
  const variants = colorVariants(base);
  assert.equal(variants.length, 6);
  assert.deepEqual(variants.map((v) => v.name).slice(3), ['더 차분하게', '더 진하게', '밤 먼저']);
  assert.equal(new Set(variants.map((v) => v.value.seed.primary)).size >= 4, true, 'different colours');
  for (const variant of variants) {
    assert.deepEqual(variant.value.scenes, base.scenes, 'same layout');
    const colors = computeThemeColors(variant.value.seed);
    for (const side of ['light', 'dark'] as const) assert.ok(colors.checks[side]['foreground/background'] >= 7, `${variant.name} ${side}`);
  }
  assert.equal(variants[5].value.seed.first, 'dark');
});

test('a built-in look is edited as a copy: "내 수묵" on 수묵\'s own colours, until a colour is changed; board fonts go into the pack', async () => {
  const dir = tmp();
  try {
    const draft = await createDraft({ basedOn: 'sumuk' }, {}, dir);
    assert.deepEqual(draft.name, { ko: '내 수묵', en: 'My Ink wash' });
    assert.equal(draft.packId, 'my-ink-wash');
    const first = draft.slots.concept.options[0];
    assert.equal(first.name, '수묵 그대로');
    let pack = readPack(draft.packId, draftPackDir(draft.id, dir));
    assert.equal(pack.colors, 'base');
    assert.doesNotMatch(packCss(pack), /--background/, 'no colours of its own: index.css keeps 수묵\'s');
    updateDraftInfo(draft.id, { fonts: { heading: 'nanum-myeongjo', body: 'nanum-gothic' } }, dir);
    assert.throws(() => updateDraftInfo(draft.id, { fonts: { body: 'nanum-brush-script' } }, dir), /not a body font/);
    pack = readPack(draft.packId, draftPackDir(draft.id, dir));
    assert.deepEqual(pack.fonts, { heading: 'nanum-myeongjo', body: 'nanum-gothic' });
    // A colour variant leaves the base colours.
    const { colorVariants } = await import('../theme.drafts.js');
    const variant = colorVariants(first.value as never)[0];
    assert.equal((variant.value as { colors?: string }).colors, undefined);
    const id = applyDraft(draft.id, dir);
    assert.equal(readPack(id, dir).colors, 'base');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a board opened before the chat backdrop slot gets it, as it was (the first-screen picture)', async () => {
  const dir = tmp();
  try {
    const draft = await createDraft({ concept: 'x' }, {}, dir);
    const file = path.join(dir, '.drafts', draft.id, 'draft.json');
    const old = JSON.parse(fs.readFileSync(file, 'utf8'));
    delete old.slots.chat;
    fs.writeFileSync(file, JSON.stringify(old));
    const read = readDraft(draft.id, dir);
    const picked = read.slots.chat.options.find((o) => o.id === read.slots.chat.picked);
    assert.deepEqual(picked?.value, { kind: 'landscape' });
    assert.equal(readPack(draft.packId, draftPackDir(draft.id, dir)).art.chat, undefined, 'nothing written: the screen keeps the first-screen picture');
    void applyDraft;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('boards made before 2026-12-02 show the defaults by their new names', async () => {
  const dir = tmp();
  try {
    const draft = await createDraft({ concept: 'x' }, {}, dir);
    const file = path.join(dir, '.drafts', draft.id, 'draft.json');
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const slot of ['character', 'icon', 'words', 'landscape']) raw.slots[slot].options[raw.slots[slot].options.length - 1].name = '지금 그대로';
    fs.writeFileSync(file, JSON.stringify(raw));
    const read = readDraft(draft.id, dir);
    assert.equal(read.slots.character.options.at(-1)?.name, '기본 선비');
    assert.equal(read.slots.icon.options.at(-1)?.name, '기본 나룻배');
    assert.equal(read.slots.words.options.at(-1)?.name, '기본 말투');
    assert.equal(read.slots.landscape.options.at(-1)?.name, '기본 그림');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('고치기 reopens the board a pack was made on: its photo, every option and the chat stay (2026-12-02)', async () => {
  const dir = tmp();
  try {
    const made = await createDraft({ concept: '우리 고양이', name: { ko: '고양이', en: 'Cat' }, photo: await photo() }, { landscapePhoto: async (p) => ({ file: await sharp(p).resize(1600, 900).webp().toBuffer() }) }, dir);
    addOption(made.id, 'words', { name: '냥 말투', value: { kind: 'own', words: { ko: { listLabel: '냥' } } }, select: true }, dir);
    const options = readDraft(made.id, dir).slots.concept.options.length;
    saveDraft({ ...readDraft(made.id, dir), chatSessionId: 'chat-1' }, { dir });
    const id = applyDraft(made.id, dir);
    assert.deepEqual(listDrafts(dir), []);
    assert.equal(keptBoard(id, dir)?.id, made.id);

    const edit = await createDraft({ basedOn: id }, {}, dir);
    assert.equal(edit.id, made.id, 'the same board, not a fresh one');
    assert.equal(edit.basedOn, id);
    assert.ok(edit.reopened);
    assert.equal(edit.materials.concept, '우리 고양이');
    assert.ok(edit.materials.photo, 'the photo is still there');
    assert.equal(edit.slots.concept.options.length, options, 'every concept option is still there');
    assert.ok(edit.slots.words.options.some((o) => o.name === '냥 말투'));
    assert.equal(edit.chatSessionId, 'chat-1');
    assert.deepEqual(listDrafts(dir).map((d) => d.id), [made.id], 'open again: listed as a draft of the pack');

    // Applied again it stays one kept board for the pack, under the same id.
    assert.equal(applyDraft(edit.id, dir), id);
    assert.equal(keptBoard(id, dir)?.id, made.id);

    // A pack changed since (another board applied over it) starts a fresh board; the newer board is the kept one.
    deleteDraft(made.id, dir);
    const other = await createDraft({ basedOn: id }, {}, dir);
    addOption(other.id, 'words', { name: '다른 말투', value: { kind: 'own', words: { ko: { listLabel: '다른' } } }, select: true }, dir);
    applyDraft(other.id, dir);
    assert.equal(keptBoard(id, dir)?.id, other.id);
    fs.writeFileSync(path.join(dir, id, 'theme.json'), fs.readFileSync(path.join(dir, id, 'theme.json'), 'utf8').replace('다른', '바뀐'));
    const fresh = await createDraft({ basedOn: id }, {}, dir);
    assert.notEqual(fresh.id, other.id, 'a pack changed elsewhere does not reopen an old board');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
