import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import sharp from 'sharp';

import { BUILTIN_THEMES } from '../../../../shared/builtinThemes.js';
import { runnerAssetPath } from '../theme.art.js';
import { addOption, applyDraft, createDraft, pickOption } from '../theme.drafts.js';
import { buildPrompt } from '../theme.generate.js';
import { makeRunnerStrip } from '../theme.images.js';
import { readPack, shippedPacks, validatePack } from '../theme.packs.js';
import { packFilePaths } from '../theme.sync.js';
import { optionValueFor, processPicture } from '../theme.tools.js';

describe('theme runner slot', () => {
  it('ships kitty-coding with all three runner variants and valid WebP files', () => {
    const kitty = shippedPacks().find((p) => p.id === 'kitty-coding');
    assert.ok(kitty, 'kitty-coding shipped pack exists');
    assert.ok(kitty.runner, 'kitty-coding declares runner');
    assert.equal(kitty.runner.defaultVariant, 'real-ragdoll');
    assert.deepEqual(
      kitty.runner.variants.map((v) => v.id),
      ['real-ragdoll', 'real-kitten', 'glasses-watercolor'],
    );

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-runner-test-'));
    try {
      for (const variant of kitty.runner.variants) {
        const runPath = runnerAssetPath(tmpDir, kitty, variant.run.file);
        assert.ok(fs.existsSync(runPath), `run strip exists: ${variant.run.file}`);
        if (variant.turbo) {
          const turboPath = runnerAssetPath(tmpDir, kitty, variant.turbo.file);
          assert.ok(fs.existsSync(turboPath), `turbo strip exists: ${variant.turbo.file}`);
        }
        if (variant.idle) {
          const idlePath = runnerAssetPath(tmpDir, kitty, variant.idle.file);
          assert.ok(fs.existsSync(idlePath), `idle frame exists: ${variant.idle.file}`);
        }
      }

      // Reject undeclared files and path traversal
      assert.throws(() => runnerAssetPath(tmpDir, kitty, 'art/landscape.webp'), /not declared/);
      assert.throws(() => runnerAssetPath(tmpDir, kitty, '../theme.json'), /not declared/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('includes runner files in packFilePaths for hub sync and validates runner schema', () => {
    const raw = {
      id: 'my-cat',
      name: { ko: '내 냥이', en: 'My Cat' },
      base: 'warm',
      seed: { ground: '#F5F7FC', ink: '#3A3242', primary: '#6B7FE8', accent: '#EB7D9B', first: 'light', corners: 'round', surface: 'glass' },
      runner: {
        defaultVariant: 'run-a',
        variants: [
          {
            id: 'run-a',
            label: { ko: '달리기', en: 'Run' },
            idle: { file: 'art/idle.webp', frameWidth: 180, frameHeight: 132 },
            run: { file: 'art/run.webp', frames: 10, frameWidth: 180, frameHeight: 132 },
            turbo: { file: 'art/turbo.webp', frames: 8, frameWidth: 180, frameHeight: 132 },
          },
        ],
      },
    };
    const pack = validatePack(raw);
    const synced = packFilePaths(pack, raw);
    assert.ok(synced.includes('art/idle.webp'));
    assert.ok(synced.includes('art/run.webp'));
    assert.ok(synced.includes('art/turbo.webp'));

    assert.throws(() => validatePack({
      ...raw,
      runner: { defaultVariant: 'missing', variants: raw.runner.variants },
    }), /defaultVariant/);
  });

  it('ships built-in sumuk theme with 3 AGY ink-wash runner variants and valid public WebP files', () => {
    const sumuk = BUILTIN_THEMES.sumuk;
    assert.ok(sumuk.runner, 'sumuk built-in theme declares runner');
    assert.equal(sumuk.runner.defaultVariant, 'scholar-boat');
    assert.deepEqual(
      sumuk.runner.variants.map((v) => v.id),
      ['scholar-boat', 'ink-horse', 'ink-crane'],
    );
    const publicDir = path.resolve(import.meta.dirname, '../../../../public');
    for (const variant of sumuk.runner.variants) {
      const files = [variant.run.file, variant.turbo?.file, variant.idle?.file].filter(
        (f): f is string => typeof f === 'string',
      );
      for (const rel of files) {
        assert.ok(rel.startsWith('/runners/sumuk/'), `expected public sumuk runner URL: ${rel}`);
        const abs = path.join(publicDir, rel.slice(1));
        assert.ok(fs.existsSync(abs), `public sumuk runner file exists: ${abs}`);
        const header = fs.readFileSync(abs).subarray(0, 4).toString('ascii');
        assert.equal(header, 'RIFF', `valid WebP RIFF header: ${rel}`);
      }
    }
  });

  it('slices a 3×2 green-screen or ink-on-white sheet into a 6-frame WebP strip and builds clean runner prompts', async () => {
    const prompt = buildPrompt('A cute fox running', false, { as: 'runner-sheet', mode: 'colour' });
    assert.match(prompt, /3 columns by 2 rows/i);
    assert.doesNotMatch(prompt, /single image/i);

    // Build a synthetic 3x2 sheet (540x360) with 6 crimson circles on pure chroma green (#00ff00).
    const makeSheet = async (bg: string, fg: string) => {
      const circles: string[] = [];
      for (let r = 0; r < 2; r++) {
        for (let c = 0; c < 3; c++) {
          const cx = c * 180 + 90;
          const cy = r * 180 + 95 + (c % 2) * 8;
          circles.push(`<circle cx="${cx}" cy="${cy}" r="42" fill="${fg}"/>`);
        }
      }
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="540" height="360"><rect width="540" height="360" fill="${bg}"/>${circles.join('')}</svg>`;
      return sharp(Buffer.from(svg)).png().toBuffer();
    };

    const colourStrip = await makeRunnerStrip(await makeSheet('#00ff00', '#d9483b'), 'colour');
    assert.equal(colourStrip.frames, 6);
    assert.equal(colourStrip.frameWidth, 180);
    assert.equal(colourStrip.frameHeight, 132);
    assert.equal(colourStrip.width, 1080);
    assert.equal(colourStrip.height, 132);
    assert.equal(colourStrip.inkMask, false);
    assert.equal(colourStrip.file.subarray(0, 4).toString('ascii'), 'RIFF');

    const maskStrip = await makeRunnerStrip(await makeSheet('#ffffff', '#111111'), 'mask');
    assert.equal(maskStrip.frames, 6);
    assert.equal(maskStrip.inkMask, true);
    assert.equal(maskStrip.width, 1080);
  });

  it('composes 1st and later added runner variants into a theme pack and preserves them when editing', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-runner-board-'));
    try {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="540" height="360"><rect width="540" height="360" fill="#00ff00"/>${
        [0, 1, 2, 3, 4, 5].map((i) => `<circle cx="${(i % 3) * 180 + 90}" cy="${Math.floor(i / 3) * 180 + 90}" r="40" fill="#3a66cc"/>`).join('')
      }</svg>`;
      const sheetPng = await sharp(Buffer.from(svg)).png().toBuffer();

      const draft = await createDraft({ concept: 'Blue fox night', name: { ko: '푸른 여우', en: 'Blue Fox' } }, {}, dir);
      assert.ok(draft.slots.runner, 'new draft includes runner slot');

      const note1 = await processPicture(draft.id, 'runner-sheet', sheetPng, { source: 'generated', mode: 'colour' }, dir);
      const { option: opt1 } = addOption(draft.id, 'runner', {
        name: '여우 달리기',
        line: '기본 러너',
        value: optionValueFor('runner', note1, 'colour'),
        select: true,
      }, dir);

      const note2 = await processPicture(draft.id, 'runner-sheet', sheetPng, { source: 'generated', mode: 'mask' }, dir);
      const { option: opt2 } = addOption(draft.id, 'runner', {
        name: '수묵 여우',
        line: '추가 스타일',
        value: optionValueFor('runner', note2, 'mask'),
        select: false,
      }, dir);

      pickOption(draft.id, 'runner', opt2.id, { by: 'user' }, dir);
      const packId = applyDraft(draft.id, dir);
      const pack = readPack(packId, dir);
      assert.ok(pack.runner, 'applied pack contains runner');
      assert.equal(pack.runner.defaultVariant, opt2.id);
      assert.equal(pack.runner.variants.length, 2);
      assert.ok(pack.runner.variants.some((v) => v.id === opt1.id && !v.inkMask));
      assert.ok(pack.runner.variants.some((v) => v.id === opt2.id && v.inkMask === true));

      // Creating a copy/edit draft from the applied pack imports both runners cleanly.
      const copyDraft = await createDraft({ startFrom: packId, concept: 'Copy' }, {}, dir);
      const assetOpts = copyDraft.slots.runner.options.filter((o) => (o.value as { kind?: string }).kind === 'asset');
      assert.equal(assetOpts.length, 2);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
