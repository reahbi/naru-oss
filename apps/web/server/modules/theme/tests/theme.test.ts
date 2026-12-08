import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';
import sharp from 'sharp';

import { BUILTIN_THEMES, builtinAsPack } from '../../../../shared/builtinThemes.js';
import { BUILTIN_SCENES, resolveScenes, sceneAttribute } from '../../../../shared/themeSlots.js';
import { veilFor } from '../theme.art.js';

import { computeThemeColors, contrast } from '../theme.colors.js';
import type { ThemeSeed } from '../theme.colors.js';
import { listPacks, packCss, readPack, validatePack } from '../theme.packs.js';
import { createThemeRouter } from '../theme.routes.js';

// naru (docs/specs/theming.md §1.1, §7): seeds → every colour, readable whatever the seed.

const SEEDS: Record<string, ThemeSeed> = {
  neon: { ground: '#0e1220', ink: '#e9ecf5', primary: '#ff4fa3', accent: '#35e0d0', first: 'dark', corners: 'round', surface: 'glass' },
  dawn: { ground: '#161b2e', ink: '#e6e8f0', primary: '#c9d3ff', accent: '#ff7eb6', first: 'dark', corners: 'soft', surface: 'paper' },
  hanji: { ground: '#f4f0e7', ink: '#1f1d1a', primary: '#292724', accent: '#a0402f', first: 'light', corners: 'square', surface: 'paper' },
  // Seeds a careless model could send: ink as pale as the ground, a mid-grey ground, a yellow button.
  washedOut: { ground: '#f2f2f2', ink: '#d0d0d0', primary: '#ffe600', accent: '#fff3a0', first: 'light', corners: 'soft', surface: 'glass' },
  midGrey: { ground: '#777777', ink: '#888888', primary: '#7a7a7a', accent: '#6f6f6f', first: 'dark', corners: 'round', surface: 'paper' },
  allBlack: { ground: '#000000', ink: '#000000', primary: '#000000', accent: '#000000', first: 'dark', corners: 'square', surface: 'paper' },
};

for (const [name, seed] of Object.entries(SEEDS)) {
  test(`${name}: every text pair reaches AA on both sides`, () => {
    const colors = computeThemeColors(seed);
    for (const side of ['light', 'dark'] as const) {
      const t = colors[side].tokens;
      assert.ok(contrast(t.foreground, t.background) >= 7 - 1e-9, `${side} body ${contrast(t.foreground, t.background)}`);
      for (const [fg, bg] of [['foreground', 'card'], ['muted-foreground', 'background'], ['muted-foreground', 'card'], ['primary-foreground', 'primary'],
        ['secondary-foreground', 'secondary'], ['accent-foreground', 'accent'], ['destructive-foreground', 'destructive'], ['popover-foreground', 'popover']] as const) {
        assert.ok(contrast(t[fg], t[bg]) >= 4.5 - 1e-9, `${side} ${fg}/${bg} = ${contrast(t[fg], t[bg]).toFixed(2)}`);
      }
      const term = colors[side].terminal;
      assert.equal(term.ansi.length, 16);
      for (const index of [1, 2, 3, 4, 5, 6, 9, 10, 11, 12, 13, 14]) {
        assert.ok(contrast(term.ansi[index], term.background) >= 3 - 1e-9, `${side} ansi ${index}`);
      }
    }
  });
}

test('the side the seeds describe keeps them; the other side flips', () => {
  const colors = computeThemeColors(SEEDS.neon);
  assert.equal(colors.dark.tokens.background, '#0e1220');
  assert.ok(contrast(colors.light.tokens.background, '#ffffff') < 1.3, 'derived day ground is near white');
  assert.ok(contrast(colors.light.tokens.foreground, colors.light.tokens.background) >= 7);
});

test('palette: 7 families × 11 steps, light to dark, status hues keep their meaning', () => {
  const { palette } = computeThemeColors(SEEDS.neon);
  assert.deepEqual(Object.keys(palette), ['ink', 'blue', 'green', 'red', 'orange', 'amber', 'plum']);
  for (const steps of Object.values(palette)) {
    assert.equal(steps.length, 11);
    for (let i = 1; i < steps.length; i++) assert.ok(contrast(steps[i], '#ffffff') >= contrast(steps[i - 1], '#ffffff') - 1e-9, 'each step darker');
  }
  // The neon pink lends its hue to the purple family; red stays red.
  const hue = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    return r > g && r > b ? 'red-ish' : b >= r && b >= g ? 'blue-ish' : 'other';
  };
  assert.equal(hue(palette.red[5]), 'red-ish');
  assert.equal(hue(palette.blue[5]), 'blue-ish');
});

test('an override wins but its text partner is pulled back to AA', () => {
  const colors = computeThemeColors(SEEDS.hanji, { light: { primary: '#ffff00' } });
  assert.equal(colors.light.tokens.primary, '#ffff00');
  assert.ok(contrast(colors.light.tokens['primary-foreground'], '#ffff00') >= 4.5);
});

const GOOD = { id: 'neon-rain', name: { ko: '비 오는 네온', en: 'Neon Rain' }, base: 'warm', seed: SEEDS.neon };

test('pack schema: accepts a good pack and fills defaults', () => {
  const pack = validatePack({ ...GOOD, seed: { ground: '#000000', ink: '#ffffff', primary: '#ff0000', accent: '#00ff00' } });
  assert.deepEqual([pack.seed.first, pack.seed.corners, pack.seed.surface], ['light', 'soft', 'paper']);
  assert.equal(validatePack({ ...GOOD, icon: { mark: 'character' }, credits: [], deck: { stripMode: 'art', stripArt: 'art/deck-strip.webp', idleTiles: ['art/deck-tile-1.webp', 'art/deck-tile-2.webp'], keyCorners: 'round', nightDark: true } }).deck?.stripArt, 'art/deck-strip.webp', 'valid deck section accepted');
  assert.equal(validatePack({ ...GOOD, futureSection: { version: 2 } }).id, 'neon-rain', 'D3-pre: unknown data sections from newer versions are ignored rather than dropping the pack');
  assert.deepEqual(validatePack(GOOD).scenes, {}, 'scenes left out stay the base\'s');
});

test('pack schema: refuses anything that is not plain data', () => {
  const refuse = (raw: unknown, pattern: RegExp) => assert.throws(() => validatePack(raw), pattern);
  refuse({ ...GOOD, css: 'body{}' }, /unknown field "css"/);
  refuse({ ...GOOD, script: { src: 'x.js' } }, /unknown field "script"/);
  refuse({ ...GOOD, deck: { stripArt: 'art/deck-strip.jpg' } }, /webp or \.png/);
  refuse({ ...GOOD, deck: { idleTiles: ['art/a.webp', 'art/b.webp', 'art/c.webp', 'art/d.webp', 'art/e.webp'] } }, /at most 4/);
  refuse({ ...GOOD, deck: { unknownProp: true } }, /unknown deck field/);
  refuse({ ...GOOD, id: '../x' }, /id must be/);
  refuse({ ...GOOD, id: 'sumuk' }, /built-in/);
  refuse({ ...GOOD, base: 'neon' }, /base must be/);
  refuse({ ...GOOD, seed: { ...SEEDS.neon, ground: 'red' } }, /seed.ground/);
  refuse({ ...GOOD, seed: { ...SEEDS.neon, glow: true } }, /unknown seed field/);
  refuse({ ...GOOD, overrides: { light: { background: 'url(x)' } } }, /#rrggbb/);
  refuse({ ...GOOD, overrides: { light: { 'nav-glass-bg': '#000000' } } }, /not a colour token/);
  refuse({ ...GOOD, fonts: { heading: 'Comic Sans' } }, /fonts.heading/);
  refuse({ ...GOOD, name: { ko: '' , en: 'x' } }, /name needs/);
  assert.throws(() => validatePack(GOOD, 'other-folder'), /does not match its folder/);
});

test('packCss: two blocks keyed on the pack id, tokens as HSL triplets, palette as channels, no url()', () => {
  const css = packCss(validatePack({ ...GOOD, fonts: { heading: 'gungseo' } }));
  assert.match(css, /:root\[data-naru-ui="neon-rain"\] \{/);
  assert.match(css, /:root\[data-naru-ui="neon-rain"\]\.dark \{/);
  assert.match(css, /--background: \d+ \d+% \d+%;/);
  assert.match(css, /--sumuk-plum-500: \d+ \d+ \d+;/);
  assert.match(css, /--naru-radius-xl: 0\.75rem;/);
  assert.match(css, /--naru-font-heading: "Chosun Gungseo"/);
  assert.doesNotMatch(css, /url\(|@import|expression|<\//);
});

test('folders on disk: good packs listed, broken ones reported with why, and the router serves both', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-themes-'));
  try {
    fs.mkdirSync(path.join(dir, 'neon-rain'));
    fs.writeFileSync(path.join(dir, 'neon-rain', 'theme.json'), JSON.stringify(GOOD));
    fs.mkdirSync(path.join(dir, 'broken'));
    fs.writeFileSync(path.join(dir, 'broken', 'theme.json'), '{ not json');
    fs.mkdirSync(path.join(dir, 'Bad Name'));
    const listing = listPacks(dir);
    const own = listing.packs.filter((p) => !p.shipped);
    assert.deepEqual(own.map((p) => p.id), ['neon-rain']);
    assert.deepEqual(own[0].swatch, ['#0e1220', '#ff4fa3', '#35e0d0']);
    assert.deepEqual(listing.problems, [{ folder: 'broken', reason: 'theme.json is not valid JSON' }]);
    assert.equal(readPack('neon-rain', dir).base, 'warm');

    const app = express().use('/api/theme', createThemeRouter({ dir: () => dir }));
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/theme`;
    try {
      const list = (await (await fetch(`${base}/packs`)).json()) as { packs: { shipped?: boolean }[] };
      assert.equal(list.packs.filter((p) => !p.shipped).length, 1);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const style = (await (await fetch(`${base}/packs/neon-rain/style`)).json()) as any;
      assert.equal(style.base, 'warm');
      assert.equal(style.first, 'dark');
      assert.match(style.css, /data-naru-ui="neon-rain"/);
      assert.ok(style.checks.dark['foreground/background'] >= 7);
      assert.deepEqual(Object.keys(style.terminal), ['light', 'dark', 'black']);
      assert.equal(style.terminal.dark.theme.background, style.terminal.dark.theme.cursorAccent);
      assert.equal(Object.keys(style.terminal.light.theme).length, 22);
      assert.equal((await fetch(`${base}/packs/broken/style`)).status, 404);
      assert.equal((await fetch(`${base}/packs/..%2F..%2Fetc/style`)).status, 404);
    } finally {
      server.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── P0b: scenes, pictures, character, words, brush font (docs/specs/theming.md §2.3–§2.6) ──

test('scenes: a pack names only what it changes; the rest is its base\'s, and a bad value is refused', () => {
  const pack = validatePack({ ...GOOD, base: 'sumuk', scenes: { tabs: 'pill', providerLogo: 'colour' } });
  assert.deepEqual(resolveScenes(pack.base, pack.scenes), { firstScreen: 'landscape', wordmark: 'brush', flowMap: 'river', tabs: 'pill', providerLogo: 'colour' });
  assert.deepEqual(resolveScenes('warm', {}), BUILTIN_SCENES.warm);
  assert.throws(() => validatePack({ ...GOOD, scenes: { tabs: 'glow' } }), /scenes.tabs/);
  assert.throws(() => validatePack({ ...GOOD, scenes: { sidebar: 'left' } }), /unknown scene/);
  // A pack from before 2026-12-06 may still name the desktop rail's scene: kept working, ignored.
  assert.deepEqual(validatePack({ ...GOOD, scenes: { rail: 'plain', tabs: 'pill' } }).scenes, { tabs: 'pill' });
  assert.equal(sceneAttribute('firstScreen'), 'data-naru-scene-first-screen');
});

test('pictures and character: only webp/png inside the pack folder, known modes', () => {
  const pack = validatePack({ ...GOOD, art: { landscape: { file: 'art/sky.webp', mode: 'photo' }, boat: { file: 'art/boat.png' } }, character: { file: 'art/me.png', mode: 'colour', poses: { waiting: null } } });
  assert.deepEqual(pack.art.landscape, { file: 'art/sky.webp', mode: 'photo', anchor: 'bottom-right' });
  assert.equal(pack.character?.mode, 'colour');
  const refuse = (raw: unknown, pattern: RegExp) => assert.throws(() => validatePack({ ...GOOD, ...(raw as object) }), pattern);
  refuse({ art: { landscape: { file: '../../secret.png' } } }, /art\/<name>/);
  refuse({ art: { landscape: { file: 'art/x.svg' } } }, /art\/<name>/);
  refuse({ art: { landscape: { file: 'art/x.webp', mode: 'video' } } }, /mode must be mask or photo/);
  refuse({ art: { landscape: { file: 'art/x.webp', anchor: 'top' } } }, /anchor/);
  refuse({ art: { banner: { file: 'art/x.webp' } } }, /unknown art slot/);
  refuse({ character: { file: 'art/me.png', mode: 'neon' } }, /character.mode/);
  refuse({ character: { file: 'art/me.png', poses: { dancing: 'art/d.png' } } }, /unknown pose/);
});

test('words: ko and en only, known slots, short, plain text, verses as two lines', () => {
  const pack = validatePack({ ...GOOD, words: { ko: { verses: [['젖은 길 위에', '불빛이 번진다']], listLabel: '불 켜진 창', flowQuietCount: '꺼진 창 {{count}}' }, en: { chatEmptyTitle: 'What tonight?' } } });
  assert.deepEqual(pack.words.ko?.verses, [['젖은 길 위에', '불빛이 번진다']]);
  const refuse = (words: unknown, pattern: RegExp) => assert.throws(() => validatePack({ ...GOOD, words }), pattern);
  refuse({ ja: {} }, /only ko and en/);
  refuse({ ko: { menuSettings: '설정' } }, /not a word slot/);
  refuse({ ko: { listLabel: 'x'.repeat(21) } }, /1-20 characters/);
  refuse({ ko: { listLabel: '<img src=x>' } }, /no < or >/);
  refuse({ ko: { flowQuietCount: '조용' } }, /\{\{count\}\}/);
  refuse({ ko: { verses: [['한 줄만']] } }, /two lines/);
  refuse({ ko: { verses: Array.from({ length: 7 }, () => ['가', '나']) } }, /up to 6/);
});

test('fonts: heading, brush and body pick from naru\'s fonts (the body only readable ones)', () => {
  const css = packCss(validatePack({ ...GOOD, fonts: { heading: 'pretendard', brush: 'pretendard' } }));
  assert.match(css, /--naru-font-brush: "Pretendard Variable";/);
  assert.throws(() => validatePack({ ...GOOD, fonts: { brush: 'Nanum Pen' } }), /fonts.brush/);
  assert.throws(() => validatePack({ ...GOOD, fonts: { body: 'gungseo' } }), /fonts.body/, 'a brush face is not a body font');
  assert.match(packCss(validatePack({ ...GOOD, fonts: { body: 'nanum-gothic' } })), /--naru-font-body: "naru Nanum Gothic", sans-serif;/);
});

test('colour decorations: the open session row and the night glint come from the seed, text still reads', () => {
  for (const [name, seed] of Object.entries(SEEDS)) {
    const colors = computeThemeColors(seed);
    for (const side of ['light', 'dark'] as const) {
      assert.ok(colors.checks[side]['foreground/session-current'] >= 5.5, `${name} ${side}: ${colors.checks[side]['foreground/session-current']}`);
      assert.notEqual(colors[side].deco.sessionCurrent, colors[side].tokens.background, `${name} ${side}: the open row stands out`);
    }
  }
  const css = packCss(validatePack(GOOD));
  assert.match(css, /--naru-session-current: \d+ \d+ \d+;/);
  assert.match(css, /--naru-river-glint: \d+ \d+ \d+;/);
});

test('the built-in looks fit the pack format, and their seeds make readable themes', () => {
  for (const look of ['sumuk', 'warm', 'classic'] as const) {
    const pack = validatePack(builtinAsPack(look), look, { builtin: true });
    assert.deepEqual(resolveScenes(pack.base, pack.scenes), BUILTIN_THEMES[look].scenes);
    const colors = computeThemeColors(pack.seed);
    for (const side of ['light', 'dark'] as const) assert.ok(colors.checks[side]['foreground/background'] >= 7, `${look} ${side}`);
  }
  assert.throws(() => validatePack(builtinAsPack('sumuk')), /built-in/, 'a user pack still cannot take a built-in id');
});

test('veil: as thin as the text allows — none on a calm photo, thick on one that fights the text', () => {
  const pixels = (rgb: [number, number, number]) => Buffer.from(Array.from({ length: 100 }, () => rgb).flat());
  assert.equal(veilFor(pixels([250, 248, 240]), '#f4f0e7', '#1f1d1a'), 0, 'dark text on a pale photo needs nothing');
  const onWhite = veilFor(pixels([255, 255, 255]), '#101420', '#e9ecf5');
  assert.ok(onWhite >= 0.6, `pale text on a white photo needs a thick film (${onWhite})`);
  const mid = veilFor(pixels([128, 128, 128]), '#101420', '#e9ecf5');
  assert.ok(mid > 0 && mid < onWhite, `a mid-grey photo needs some (${mid})`);
});

test('pictures on disk: the style answer describes them, the art route serves them, a missing one is reported', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-themes-art-'));
  try {
    const folder = path.join(dir, 'snow-photo');
    fs.mkdirSync(path.join(folder, 'art'), { recursive: true });
    // A bright snowy photo (pale grey) and a black boat on transparent.
    await sharp({ create: { width: 1600, height: 900, channels: 3, background: { r: 236, g: 240, b: 244 } } }).webp({ quality: 78 }).toFile(path.join(folder, 'art', 'snow.webp'));
    await sharp({ create: { width: 108, height: 124, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } }).png().toFile(path.join(folder, 'art', 'boat.png'));
    fs.writeFileSync(path.join(folder, 'art', 'fake.png'), 'not a picture');
    fs.writeFileSync(path.join(folder, 'theme.json'), JSON.stringify({
      ...GOOD, id: 'snow-photo', base: 'warm', scenes: { firstScreen: 'landscape' },
      art: { landscape: { file: 'art/snow.webp', mode: 'photo', anchor: 'bottom' }, boat: { file: 'art/boat.png' } },
      character: { file: 'art/fake.png', mode: 'colour' },
    }));

    const app = express().use('/api/theme', createThemeRouter({ dir: () => dir }));
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/theme/packs/snow-photo`;
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const style = (await (await fetch(`${base}/style`)).json()) as any;
      assert.equal(style.scenes.firstScreen, 'landscape');
      assert.equal(style.scenes.flowMap, 'list', 'the rest from the base (warm)');
      assert.equal(style.scenes.wordmark, 'brush');
      assert.deepEqual([style.art.landscape.mode, style.art.landscape.anchor, style.art.landscape.width, style.art.landscape.height], ['photo', 'bottom', 1600, 900]);
      assert.equal(style.art.landscape.veil.light, 0, 'dark day text on snow: no film');
      assert.ok(style.art.landscape.veil.dark >= 0.6, `pale night text on snow: a thick film (${style.art.landscape.veil.dark})`);
      assert.match(style.css, /\.dark \{[^}]*--naru-art-veil: 0\.\d+;/);
      assert.deepEqual(style.art.boat, { width: 108, height: 124 });
      assert.equal(style.art.character, undefined, 'the broken character is left out');
      assert.ok(style.problems.some((p: string) => /character/.test(p)), JSON.stringify(style.problems));

      const boat = await fetch(`${base}/art/boat`);
      assert.equal(boat.status, 200);
      assert.equal(boat.headers.get('content-type'), 'image/png');
      assert.equal((await fetch(`${base}/art/landscape`)).headers.get('content-type'), 'image/webp');
      assert.equal((await fetch(`${base}/art/banner`)).status, 404);

      // A mask that is a full picture is refused (it would sit under the text as a slab).
      await sharp({ create: { width: 1024, height: 572, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } }).png().toFile(path.join(folder, 'art', 'slab.png'));
      fs.writeFileSync(path.join(folder, 'theme.json'), JSON.stringify({ ...GOOD, id: 'snow-photo', base: 'sumuk', art: { landscape: { file: 'art/slab.png', mode: 'mask' } } }));
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const slab = (await (await fetch(`${base}/style`)).json()) as any;
      assert.equal(slab.art.landscape, undefined);
      assert.ok(slab.problems.some((p: string) => /covers 100 %/.test(p)), JSON.stringify(slab.problems));
      await sharp({ create: { width: 429, height: 625, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toFile(path.join(folder, 'art', 'tall.png'));
      fs.writeFileSync(path.join(folder, 'theme.json'), JSON.stringify({ ...GOOD, id: 'snow-photo', base: 'sumuk', art: { landscape: { file: 'art/tall.png', mode: 'mask' } } }));
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const tall = (await (await fetch(`${base}/style`)).json()) as any;
      assert.ok(tall.problems.some((p: string) => /must be wide/.test(p)), JSON.stringify(tall.problems));
      assert.equal((await fetch(`${base.replace('snow-photo', 'neon-x')}/art/boat`)).status, 404);
    } finally {
      server.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
