import assert from 'node:assert/strict';
import test from 'node:test';

import sharp from 'sharp';

import { buildPrompt, cropDeckStrip, generate, generationStatus, resetGenerationCache, splitDeckTiles, splitSheet } from '../theme.generate.js';
import type { ExecLike } from '../theme.generate.js';

// naru (docs/specs/theming.md §4.3 — P2): generation through Vertex AI, offline with fake exec/fetch.

const TOKEN = 'ya29.fake-token-never-shown';
// These tests are about Vertex: no Antigravity (the real one may be installed on the test computer).
const noAgy = { agyStatus: async () => ({ ok: false, why: 'no Antigravity in this test' }) };

function fakeExec(options: { project?: string; missing?: boolean; loggedOut?: boolean } = {}) {
  const calls: string[][] = [];
  const exec: ExecLike = async (command, args) => {
    calls.push([command, ...args]);
    if (options.missing) throw Object.assign(new Error('spawn gcloud ENOENT'), { code: 'ENOENT' });
    if (args[0] === 'config') return { stdout: `${options.project ?? 'my-project-123'}\n` };
    if (options.loggedOut) throw Object.assign(new Error('Command failed'), { stderr: 'ERROR: (gcloud.auth.print-access-token) You do not currently have an active account selected. Please run: gcloud auth login' });
    return { stdout: `${TOKEN}\n` };
  };
  return { ...noAgy, exec, calls };
}

const png = (colour: string, width = 64, height = 64) => sharp({ create: { width, height, channels: 3, background: colour } }).png().toBuffer();

test('generationStatus: available with a gcloud login; plain reasons otherwise; cached', async () => {
  resetGenerationCache();
  const ok = fakeExec();
  assert.deepEqual(await generationStatus({ ...noAgy, exec: ok.exec, env: {} }), { available: true, service: 'vertex', model: 'gemini-3.1-flash-image', label: 'Google Vertex' });
  await generationStatus({ ...noAgy, exec: ok.exec, env: {} });
  assert.equal(ok.calls.length, 2, 'project + token once, then cached');

  resetGenerationCache();
  const missing = await generationStatus({ ...noAgy, exec: fakeExec({ missing: true }).exec, env: {} });
  assert.equal(missing.available, false);
  assert.equal(missing.service, null);
  assert.match(missing.why!, /not installed/);

  resetGenerationCache();
  const out = await generationStatus({ ...noAgy, exec: fakeExec({ loggedOut: true }).exec, env: {} });
  assert.match(out.why!, /not logged in/);

  resetGenerationCache();
  const unset = await generationStatus({ ...noAgy, exec: fakeExec({ project: '(unset)' }).exec, env: {} });
  assert.match(unset.why!, /no Google Cloud project/);

  resetGenerationCache();
  const fromEnv = fakeExec();
  const viaEnv = await generationStatus({ ...noAgy, exec: fromEnv.exec, env: { NARU_THEME_VERTEX_PROJECT: 'other-project-9', NARU_THEME_IMAGE_MODEL: 'gemini-9-image' } });
  assert.deepEqual(viaEnv, { available: true, service: 'vertex', model: 'gemini-9-image', label: 'Google Vertex' });
  assert.deepEqual(fromEnv.calls.map((c) => c[1]), ['auth'], 'the env project skips gcloud config');
  resetGenerationCache();
});

test('buildPrompt: the common negative clause; a sheet asks for 2×2 and drops "single image"', () => {
  const single = buildPrompt('A pink cat holding an umbrella, flat colours.');
  assert.match(single, /^A pink cat holding an umbrella, flat colours\. no text, no letters, no logo, no watermark, no signature, no border, no drop shadow, no ground shadow, no gradient background, single image, no collage, no grid\.$/);
  const sheet = buildPrompt('A pink cat', true);
  assert.match(sheet, /two by two/);
  assert.match(sheet, /no grid, no panels/);
  assert.match(sheet, /no watermark/);
  assert.doesNotMatch(sheet, /single image/);
});

test('generate: posts to the measured Vertex endpoint and returns a PNG', async () => {
  resetGenerationCache();
  const { exec } = fakeExec();
  const picture = await sharp({ create: { width: 32, height: 18, channels: 3, background: '#ff4fa3' } }).jpeg().toBuffer();
  const reference = await png('#00ff00');
  let seen: { url: string; init: RequestInit } | null = null;
  const fetchImpl = async (url: string, init?: RequestInit) => {
    seen = { url, init: init! };
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'here' }, { inlineData: { mimeType: 'image/jpeg', data: picture.toString('base64') } }] } }] }), { headers: { 'content-type': 'application/json' } });
  };
  const result = await generate({ prompt: 'A misty river at dawn', aspectRatio: '16:9', references: [reference] }, { ...noAgy, exec, fetchImpl, env: {}, now: () => Date.UTC(2026, 10, 30) });
  assert.equal(seen!.url, 'https://aiplatform.googleapis.com/v1beta1/projects/my-project-123/locations/global/publishers/google/models/gemini-3.1-flash-image:generateContent');
  assert.equal(new Headers(seen!.init.headers).get('authorization'), `Bearer ${TOKEN}`);
  const body = JSON.parse(String(seen!.init.body));
  assert.equal(body.contents[0].role, 'user');
  assert.equal(body.contents[0].parts[0].inlineData.mimeType, 'image/png');
  assert.match(body.contents[0].parts[1].text, /^A misty river at dawn\. no text/);
  assert.deepEqual(body.generationConfig, { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: '16:9', imageSize: '2K' } });
  const meta = await sharp(result.image).metadata();
  assert.equal(meta.format, 'png');
  assert.deepEqual([meta.width, meta.height], [32, 18]);
  assert.equal(result.service, 'vertex');
  assert.equal(result.model, 'gemini-3.1-flash-image');
  assert.equal(result.date, '2026-11-30T00:00:00.000Z');
  assert.match(result.prompt, /no watermark/);
  assert.ok(!JSON.stringify(result).includes(TOKEN));
  resetGenerationCache();
});

test('buildPrompt: the slot recipe goes after what to draw (images.md §3 as presets)', () => {
  const land = buildPrompt('A rainy neon street, woodblock print', false, { as: 'landscape-photo' });
  assert.match(land, /^A rainy neon street, woodblock print\. Wide scene filling the whole frame edge to edge\. Everything sits in the lower right third/);
  assert.match(land, /no blank paper, panel or border/);
  assert.match(land, /single image/);
  const character = buildPrompt('A round grey cat in a raincoat', true, { as: 'character', mode: 'colour' });
  assert.match(character, /compact pose .*pure green \(#00ff00\) background/);
  assert.match(character, /two by two/);
  const ink = buildPrompt('A heron', false, { as: 'mark', mode: 'mask' });
  assert.match(ink, /black ink only on plain white paper/);
  assert.doesNotMatch(ink, /green/);
});

test('generate: a refused call (429) waits and tries again; the size can be turned off', async () => {
  resetGenerationCache();
  const { exec } = fakeExec();
  const picture = await png('#ff4fa3');
  let calls = 0;
  const waits: number[] = [];
  const configs: unknown[] = [];
  const fetchImpl = async (_url: string, init?: RequestInit) => {
    calls += 1;
    configs.push(JSON.parse(String(init!.body)).generationConfig);
    if (calls < 3) return new Response(JSON.stringify({ error: { status: 'RESOURCE_EXHAUSTED' } }), { status: 429, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: picture.toString('base64') } }] } }] }), { headers: { 'content-type': 'application/json' } });
  };
  const made = await generate({ prompt: 'x' }, { ...noAgy, exec, fetchImpl, env: { NARU_THEME_IMAGE_SIZE: 'off' }, sleep: async (ms) => { waits.push(ms); } });
  assert.equal(calls, 3);
  assert.equal(waits.length, 2);
  assert.ok((await sharp(made.image).metadata()).width! > 0);
  assert.deepEqual(configs[0], { responseModalities: ['IMAGE'] });
  calls = 2;
  await generate({ prompt: 'a heron', purpose: { as: 'mark' } }, { ...noAgy, exec, fetchImpl, env: {} });
  await generate({ prompt: 'a heron', sheet: true, purpose: { as: 'character' } }, { ...noAgy, exec, fetchImpl, env: {} });
  assert.deepEqual(configs.slice(-2).map((c) => (c as { imageConfig?: { imageSize?: string } }).imageConfig?.imageSize), ['1K', '2K'], 'one small mark at 1K, a sheet at 2K');
  calls = -10;
  await assert.rejects(generate({ prompt: 'x' }, { ...noAgy, exec, fetchImpl, env: {}, sleep: async () => {} }), /answered 429/);
  resetGenerationCache();
});

test('generate: errors are plain and never carry the token', async () => {
  resetGenerationCache();
  const { exec } = fakeExec();
  const failing = async () => new Response(JSON.stringify({ error: { status: 'PERMISSION_DENIED', message: `denied for ${TOKEN}` } }), { status: 403, headers: { 'content-type': 'application/json' } });
  await assert.rejects(generate({ prompt: 'x' }, { ...noAgy, exec, fetchImpl: failing, env: {} }), (error: Error) => {
    assert.match(error.message, /answered 403 PERMISSION_DENIED/);
    assert.ok(!error.message.includes(TOKEN));
    return true;
  });
  const blocked = async () => new Response(JSON.stringify({ promptFeedback: { blockReason: 'SAFETY' } }), { headers: { 'content-type': 'application/json' } });
  await assert.rejects(generate({ prompt: 'x' }, { ...noAgy, exec, fetchImpl: blocked, env: {} }), /no picture \(SAFETY\)/);
  await assert.rejects(generate({ prompt: 'x', aspectRatio: '7:5' as never }, { ...noAgy, exec, env: {} }), /aspect ratio/);
  await assert.rejects(generate({ prompt: '  ' }, { ...noAgy, exec, env: {} }), /what to draw/);
  resetGenerationCache();
  await assert.rejects(generate({ prompt: 'x' }, { ...noAgy, exec: fakeExec({ missing: true }).exec, env: {} }), /not installed/);
  resetGenerationCache();
});

test('splitSheet: four cells in reading order, trimmed, even when the gutters are off-centre', async () => {
  const W = 1000, H = 800;
  const sheet = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="${W}" height="${H}" fill="#f4f4f4"/>
    <circle cx="200" cy="180" r="120" fill="#e02020"/>
    <rect x="620" y="80" width="260" height="200" fill="#20a020"/>
    <circle cx="230" cy="600" r="100" fill="#2020e0"/>
    <rect x="520" y="480" width="420" height="260" fill="#e0a020"/></svg>`)).png().toBuffer();
  const cells = await splitSheet(sheet);
  assert.equal(cells.length, 4);
  const expected = [[240, 240, [224, 32, 32]], [260, 200, [32, 160, 32]], [200, 200, [32, 32, 224]], [420, 260, [224, 160, 32]]] as const;
  for (const [i, cell] of cells.entries()) {
    const { data, info } = await sharp(cell).raw().toBuffer({ resolveWithObject: true });
    const [w, h, colour] = expected[i];
    // Trimmed to the drawing plus a 6 % margin (of its longer side) where the cell allows.
    const margin = Math.ceil(Math.max(w, h) * 0.06) + 1;
    assert.ok(info.width >= w && info.width <= w + 2 * margin, `cell ${i} width ${info.width}`);
    assert.ok(info.height >= h && info.height <= h + 2 * margin, `cell ${i} height ${info.height}`);
    const mid = ((info.height >> 1) * info.width + (info.width >> 1)) * info.channels;
    assert.deepEqual([data[mid], data[mid + 1], data[mid + 2]], colour, `cell ${i} colour`);
  }
});

test('D3 cropDeckStrip & splitDeckTiles: 21:9->8:1 center crop WebP and filled-background 2x2 fixed quadrant split', async () => {
  // 21:9 image with bright middle horizontal band -> center 8:1 crop keeps the middle band
  const wide = await sharp(Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="1680" height="720">'
    + '<rect width="1680" height="720" fill="#101010"/>'
    + '<rect x="0" y="240" width="1680" height="240" fill="#5a78d6"/>'
    + '</svg>',
  )).png().toBuffer();
  const strip = await cropDeckStrip(wide);
  const stripMeta = await sharp(strip).metadata();
  assert.equal(stripMeta.format, 'webp');
  assert.equal(stripMeta.width, 1600);
  assert.equal(stripMeta.height, 200);
  const { data: sData, info: sInfo } = await sharp(strip).raw().toBuffer({ resolveWithObject: true });
  const centerIdx = (100 * sInfo.width + 800) * sInfo.channels;
  assert.ok(sData[centerIdx + 2] > 180, 'center strip keeps blue middle band');

  // Filled-background 2x2 sheet (4 solid colours, no blank gutters) -> splitDeckTiles preserves each filled quadrant
  const filledSheet = await sharp(Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024">'
    + '<rect x="0" y="0" width="512" height="512" fill="#d94f4f"/>'
    + '<rect x="512" y="0" width="512" height="512" fill="#4fb868"/>'
    + '<rect x="0" y="512" width="512" height="512" fill="#4f74d9"/>'
    + '<rect x="512" y="512" width="512" height="512" fill="#d9b44f"/>'
    + '</svg>',
  )).png().toBuffer();
  const tiles = await splitDeckTiles(filledSheet);
  assert.equal(tiles.length, 4);
  for (const [i, tile] of tiles.entries()) {
    const meta = await sharp(tile).metadata();
    assert.equal(meta.format, 'webp', `tile ${i} is webp`);
    assert.equal(meta.width, 512);
    assert.equal(meta.height, 512);
  }
  const sampleCenter = async (buf: Buffer) => {
    const { data, info } = await sharp(buf).raw().toBuffer({ resolveWithObject: true });
    const k = (256 * info.width + 256) * info.channels;
    return [data[k], data[k + 1], data[k + 2]];
  };
  const [c0, c1, c2, c3] = await Promise.all(tiles.map(sampleCenter));
  assert.ok(c0[0] > 180 && c0[1] < 110, 'top-left red preserved');
  assert.ok(c1[1] > 150 && c1[0] < 110, 'top-right green preserved');
  assert.ok(c2[2] > 180 && c2[0] < 110, 'bottom-left blue preserved');
  assert.ok(c3[0] > 180 && c3[1] > 150, 'bottom-right gold preserved');
});

// docs/specs/theme-pictures.md §4-A (2026-12-10): Antigravity first, then Vertex; the file agy leaves.
test('generationStatus: Antigravity first, Vertex next, "off" and fixed services; plain reasons', async () => {
  const agyOk = { agyStatus: async () => ({ ok: true }) };
  resetGenerationCache();
  assert.deepEqual(await generationStatus({ ...agyOk, exec: fakeExec().exec, env: {} }), { available: true, service: 'agy', model: 'antigravity', label: 'Antigravity' });
  resetGenerationCache();
  const both = await generationStatus({ ...noAgy, exec: fakeExec({ missing: true }).exec, env: {} });
  assert.equal(both.available, false);
  assert.match(both.why!, /no Antigravity in this test; gcloud .*not installed/);
  resetGenerationCache();
  assert.equal((await generationStatus({ ...agyOk, exec: fakeExec().exec, env: { NARU_THEME_IMAGE_SERVICE: 'vertex' } })).service, 'vertex');
  resetGenerationCache();
  const off = await generationStatus({ ...agyOk, exec: fakeExec().exec, env: { NARU_THEME_IMAGE_SERVICE: 'off' } });
  assert.equal(off.available, false);
  assert.match(off.why!, /turned off/);
  resetGenerationCache();
  const agyOnly = await generationStatus({ ...noAgy, exec: fakeExec().exec, env: { NARU_THEME_IMAGE_SERVICE: 'agy' } });
  assert.equal(agyOnly.available, false, 'fixed to agy: Vertex is not tried');
  resetGenerationCache();
});

test('generate: through Antigravity with the slot recipe and references; one retry; Vertex when agy fails', async () => {
  const picture = await png('#ff4fa3', 40, 20);
  const seen: { prompt: string; aspectRatio: string | null; references: number }[] = [];
  let fail = 1;
  const agyGenerate = async (request: { prompt: string; aspectRatio: string | null; references: Buffer[] }) => {
    seen.push({ prompt: request.prompt, aspectRatio: request.aspectRatio, references: request.references.length });
    if (fail-- > 0) throw new Error('Antigravity did not return a picture');
    return picture;
  };
  resetGenerationCache();
  const made = await generate({ prompt: 'A sleeping cat', aspectRatio: '16:9', references: [await png('#00ff00')], purpose: { as: 'landscape-photo' } }, { agyStatus: async () => ({ ok: true }), agyGenerate, env: {}, now: () => Date.UTC(2026, 11, 10) });
  assert.equal(made.service, 'agy');
  assert.equal(made.label, 'Antigravity');
  assert.equal(seen.length, 2, 'one more try after nothing came back');
  assert.match(seen[0].prompt, /^A sleeping cat\. Wide scene .*no watermark/);
  assert.equal(seen[0].aspectRatio, '16:9');
  assert.equal(seen[0].references, 1);

  resetGenerationCache();
  const picture2 = await png('#123456');
  const fetchImpl = async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: picture2.toString('base64') } }] } }] }), { headers: { 'content-type': 'application/json' } });
  const fallback = await generate({ prompt: 'x' }, { agyStatus: async () => ({ ok: true }), agyGenerate: async () => { throw new Error('agy broke'); }, exec: fakeExec().exec, fetchImpl, env: {} });
  assert.equal(fallback.service, 'vertex', 'agy failed twice: Vertex on a computer that has it');
  resetGenerationCache();
  await assert.rejects(generate({ prompt: 'x' }, { agyStatus: async () => ({ ok: true }), agyGenerate: async () => { throw new Error('agy broke'); }, exec: fakeExec({ missing: true }).exec, env: {} }), /agy broke/);
  resetGenerationCache();
  await assert.rejects(generate({ prompt: 'x' }, { ...noAgy, exec: fakeExec({ missing: true }).exec, env: {} }), /not set up on this computer/);
  resetGenerationCache();
});

test('generate: a busy Antigravity ("server capacity") waits and tries a third time, and is not rested', async () => {
  const picture = await png('#abcdef');
  let calls = 0;
  const waits: number[] = [];
  const agyGenerate = async () => {
    calls += 1;
    if (calls < 3) throw new Error('Antigravity did not return a picture: Unable to generate the image due to a server capacity error');
    return picture;
  };
  resetGenerationCache();
  const made = await generate({ prompt: 'x' }, { agyStatus: async () => ({ ok: true }), agyGenerate, env: {}, sleep: async (ms) => { waits.push(ms); } });
  assert.equal(made.service, 'agy');
  assert.equal(calls, 3);
  assert.deepEqual(waits, [15_000, 30_000]);
  // Still Antigravity afterwards (a busy moment does not rest it).
  assert.equal((await generationStatus({ agyStatus: async () => ({ ok: true }), env: {} })).service, 'agy');

  resetGenerationCache();
  let broken = 0;
  await assert.rejects(generate({ prompt: 'x' }, { agyStatus: async () => ({ ok: true }), agyGenerate: async () => { broken += 1; throw new Error('agy broke'); }, exec: fakeExec({ missing: true }).exec, env: {} }), /agy broke/);
  assert.equal(broken, 2, 'anything else: one more run, then stop');
  const rested = await generationStatus({ agyStatus: async () => ({ ok: true }), exec: fakeExec({ missing: true }).exec, env: {} });
  assert.equal(rested.available, false);
  assert.match(rested.why!, /resting/);
  resetGenerationCache();
});
