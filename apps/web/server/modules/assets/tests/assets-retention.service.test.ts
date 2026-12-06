import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { readRetentionLimits, sweepAssets, type RetentionLimits } from '@/modules/assets/services/assets-retention.service.js';

/**
 * naru (specs/file-transfer.md P1, decision §7 (a)): chat attachments are kept
 * for a month, voice replies for three days, and a total cap protects the disk
 * whatever the dates say.
 */
const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 9, 27, 12, 0, 0);

const LIMITS: RetentionLimits = {
  speechTtlMs: 3 * DAY_MS,
  defaultTtlMs: 30 * DAY_MS,
  maxBytes: 1024,
};

/** A fresh temp folder per case, so nothing touches the real assets folder. */
async function makeAssetsDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'naru-retention-'));
}

/** Writes one asset of `size` bytes, last modified `ageMs` before NOW. */
async function writeAsset(dir: string, name: string, ageMs: number, size = 1): Promise<string> {
  const assetPath = path.join(dir, name);
  await fs.writeFile(assetPath, Buffer.alloc(size, 'a'));
  const modified = new Date(NOW - ageMs);
  await fs.utimes(assetPath, modified, modified);
  return assetPath;
}

const exists = (target: string): Promise<boolean> => fs.access(target).then(() => true, () => false);

test('a voice reply goes after three days, an attachment survives to thirty', async () => {
  const dir = await makeAssetsDir();
  await writeAsset(dir, 'naru-speech-old.mp3', 4 * DAY_MS);
  await writeAsset(dir, 'naru-speech-today.mp3', 2 * DAY_MS);
  // An attachment at the same age as the expired mp3 is nowhere near its TTL.
  await writeAsset(dir, 'uuid-screenshot.png', 4 * DAY_MS);
  await writeAsset(dir, 'uuid-ancient-notes.txt', 31 * DAY_MS);

  const result = await sweepAssets(dir, LIMITS, NOW);

  assert.equal(result.removed, 2);
  assert.equal(await exists(path.join(dir, 'naru-speech-old.mp3')), false);
  assert.equal(await exists(path.join(dir, 'uuid-ancient-notes.txt')), false);
  assert.equal(await exists(path.join(dir, 'naru-speech-today.mp3')), true);
  assert.equal(await exists(path.join(dir, 'uuid-screenshot.png')), true);

  await fs.rm(dir, { recursive: true, force: true });
});

test('over the cap the oldest go first, and it stops as soon as it fits', async () => {
  const dir = await makeAssetsDir();
  // 1600 bytes against a 1024 cap: dropping the two oldest is enough.
  await writeAsset(dir, 'uuid-a-oldest.bin', 5 * DAY_MS, 400);
  await writeAsset(dir, 'uuid-b.bin', 4 * DAY_MS, 400);
  await writeAsset(dir, 'uuid-c.bin', 3 * DAY_MS, 400);
  await writeAsset(dir, 'uuid-d-newest.bin', 1 * DAY_MS, 400);

  const result = await sweepAssets(dir, LIMITS, NOW);

  assert.equal(result.removed, 2);
  assert.equal(result.freedBytes, 800);
  assert.equal(result.keptBytes, 800);
  assert.ok(result.keptBytes <= LIMITS.maxBytes);
  assert.equal(await exists(path.join(dir, 'uuid-a-oldest.bin')), false);
  assert.equal(await exists(path.join(dir, 'uuid-b.bin')), false);
  assert.equal(await exists(path.join(dir, 'uuid-c.bin')), true);
  assert.equal(await exists(path.join(dir, 'uuid-d-newest.bin')), true);

  await fs.rm(dir, { recursive: true, force: true });
});

test('nothing inside a subfolder is touched, so the thumbnail cache is safe', async () => {
  const dir = await makeAssetsDir();
  await fs.mkdir(path.join(dir, '.thumbs'));
  await writeAsset(dir, path.join('.thumbs', 'uuid-shot.512.webp'), 90 * DAY_MS);
  await writeAsset(dir, 'uuid-kept.png', 1 * DAY_MS);

  const result = await sweepAssets(dir, LIMITS, NOW);

  assert.equal(result.removed, 0);
  assert.equal(await exists(path.join(dir, '.thumbs', 'uuid-shot.512.webp')), true);

  await fs.rm(dir, { recursive: true, force: true });
});

test('a folder that was never created is not an error', async () => {
  const result = await sweepAssets(path.join(os.tmpdir(), 'naru-retention-missing-folder'), LIMITS, NOW);
  assert.deepEqual(result, { removed: 0, freedBytes: 0, keptBytes: 0 });
});

test('the limits come from the environment, and fall back when it is unset or junk', async (t) => {
  const original = { ...process.env };
  t.after(() => {
    process.env = original;
  });

  delete process.env.NARU_ASSET_TTL_DAYS;
  delete process.env.NARU_ASSET_SPEECH_TTL_DAYS;
  delete process.env.NARU_ASSET_MAX_MB;
  assert.deepEqual(readRetentionLimits(), {
    speechTtlMs: 3 * DAY_MS,
    defaultTtlMs: 30 * DAY_MS,
    maxBytes: 2048 * 1024 * 1024,
  });

  process.env.NARU_ASSET_TTL_DAYS = '7';
  process.env.NARU_ASSET_MAX_MB = 'not-a-number';
  const tuned = readRetentionLimits();
  assert.equal(tuned.defaultTtlMs, 7 * DAY_MS);
  assert.equal(tuned.maxBytes, 2048 * 1024 * 1024);
});
