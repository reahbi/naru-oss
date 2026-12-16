import assert from 'node:assert/strict';
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { brotliCompressSync, brotliDecompressSync, gunzipSync, gzipSync } from 'node:zlib';

import express from 'express';

import { acceptedEncodings, precompressedStatic } from '@/shared/precompressed-static.js';

/** naru (startup-speed S4): the build's compressed copies of client assets. */

const source = 'console.log("naru");\n'.repeat(400);
let root: string;
let server: http.Server;
let port: number;

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'precompressed-'));
  await writeFile(path.join(root, 'app-abc.js'), source);
  await writeFile(path.join(root, 'app-abc.js.br'), brotliCompressSync(source));
  await writeFile(path.join(root, 'app-abc.js.gz'), gzipSync(source));
  await writeFile(path.join(root, 'only-gz.css'), 'body{}'.repeat(500));
  await writeFile(path.join(root, 'only-gz.css.gz'), gzipSync('body{}'.repeat(500)));
  await writeFile(path.join(root, 'stale.js'), source);
  await writeFile(path.join(root, 'stale.js.br'), brotliCompressSync('old build'));
  // The copy predates its file: left over from an earlier build.
  const old = new Date(Date.now() - 60_000);
  await utimes(path.join(root, 'stale.js.br'), old, old);

  const app = express();
  app.use('/assets', precompressedStatic(root));
  app.use('/assets', express.static(root));
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  port = (server.address() as { port: number }).port;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(root, { recursive: true, force: true });
});

function get(url: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    http.get({ hostname: '127.0.0.1', port, path: url, headers }, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode!, headers: response.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
}

test('a browser that takes Brotli gets the .br copy with the original type and caching', async () => {
  const response = await get('/assets/app-abc.js', { 'Accept-Encoding': 'gzip, deflate, br, zstd' });
  assert.equal(response.status, 200);
  assert.equal(response.headers['content-encoding'], 'br');
  assert.match(String(response.headers['content-type']), /^text\/javascript/);
  assert.equal(response.headers.vary, 'Accept-Encoding');
  assert.match(String(response.headers['cache-control']), /immutable/);
  assert.equal(brotliDecompressSync(response.body).toString(), source);
});

test('gzip when Brotli is not accepted or has no copy', async () => {
  const js = await get('/assets/app-abc.js', { 'Accept-Encoding': 'gzip' });
  assert.equal(js.headers['content-encoding'], 'gzip');
  assert.equal(gunzipSync(js.body).toString(), source);
  const css = await get('/assets/only-gz.css', { 'Accept-Encoding': 'br, gzip' });
  assert.equal(css.headers['content-encoding'], 'gzip');
  assert.match(String(css.headers['content-type']), /^text\/css/);
});

test('the plain file when no encoding is accepted, br;q=0, a Range request, or a stale copy', async () => {
  const cases: Array<Record<string, string>> = [{}, { 'Accept-Encoding': 'identity' }, { 'Accept-Encoding': 'br;q=0' }, { 'Accept-Encoding': 'br', Range: 'bytes=0-9' }];
  for (const headers of cases) {
    const response = await get('/assets/app-abc.js', headers);
    assert.equal(response.headers['content-encoding'], undefined, JSON.stringify(headers));
  }
  const stale = await get('/assets/stale.js', { 'Accept-Encoding': 'br' });
  assert.equal(stale.headers['content-encoding'], undefined);
  assert.equal(stale.body.toString(), source);
});

test('paths outside the folder and missing files fall through', async () => {
  assert.equal((await get('/assets/..%2f..%2fetc%2fpasswd.js', { 'Accept-Encoding': 'br' })).status, 404);
  assert.equal((await get('/assets/missing.js', { 'Accept-Encoding': 'br' })).status, 404);
});

test('acceptedEncodings reads q-values', () => {
  assert.deepEqual([...acceptedEncodings('gzip;q=1.0, br;q=0, *')], ['gzip', '*']);
  assert.deepEqual([...acceptedEncodings(undefined)], []);
});
