import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';

// @ts-expect-error -- a plain .mjs build script, imported for its exports.
import { pruneOldBuilds, precompressDirectory } from '../../../scripts/precompress-assets.mjs';

/** naru (startup-speed S4/S7): the build's compressed copies and the builds it keeps. */

test('compressible assets get .br and .gz copies that decode to the file; small and woff2 files do not', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'precompress-'));
  try {
    const js = 'export const a = "naru";\n'.repeat(200);
    await writeFile(path.join(dir, 'index-1.js'), js);
    await writeFile(path.join(dir, 'tiny-1.js'), 'x');
    await writeFile(path.join(dir, 'font-1.woff2'), Buffer.alloc(4096, 7));
    const result = await precompressDirectory(dir);
    assert.equal(result.files, 1);
    assert.equal(brotliDecompressSync(readFileSync(path.join(dir, 'index-1.js.br'))).toString(), js);
    assert.equal(gunzipSync(readFileSync(path.join(dir, 'index-1.js.gz'))).toString(), js);
    const names = await readdir(dir);
    assert.ok(!names.includes('tiny-1.js.br') && !names.includes('font-1.woff2.br'));
    assert.equal((await precompressDirectory(dir)).files, 0, 'a file that has its copies is not compressed again');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the last three builds stay, with their copies; older files go', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'precompress-builds-'));
  try {
    const build = async (n: number) => {
      const files = [`index-${n}.js`, `settings-${n}.js`];
      for (const name of files) {
        await writeFile(path.join(dir, name), `build ${n}`);
        await writeFile(path.join(dir, `${name}.br`), 'br');
      }
      return pruneOldBuilds(dir, new Set(files));
    };
    await writeFile(path.join(dir, 'left-over-from-before.js'), 'old');
    await build(1);
    assert.ok(!(await readdir(dir)).includes('left-over-from-before.js'), 'files of no recorded build go at once');
    await build(2);
    await build(3);
    await build(4);
    const names = (await readdir(dir)).filter((name) => !name.startsWith('.')).sort();
    assert.deepEqual(names, [
      'index-2.js', 'index-2.js.br', 'index-3.js', 'index-3.js.br', 'index-4.js', 'index-4.js.br',
      'settings-2.js', 'settings-2.js.br', 'settings-3.js', 'settings-3.js.br', 'settings-4.js', 'settings-4.js.br',
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
