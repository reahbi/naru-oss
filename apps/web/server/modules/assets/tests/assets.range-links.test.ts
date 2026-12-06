import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import test from 'node:test';

import express from 'express';

// The secret has to exist before anything signs with it, and setting it here
// keeps the suite off the real ~/.cloudcli/auth.db.
process.env.JWT_SECRET = 'naru-test-secret-for-asset-links';

import { assetsPublicRoutes, assetsRoutes } from '@/modules/assets/index.js';
import { parseByteRange } from '@/modules/assets/assets.serve.js';
import { ASSET_LINK_TTL_MS, signAssetLink, verifyAssetLink } from '@/modules/assets/services/asset-links.service.js';
import { ensureImageAssetsDir } from '@/modules/assets/services/image-assets.service.js';

/**
 * naru (specs/file-transfer.md P2): ranges, HEAD and signed links.
 *
 * Ranges are what let a cut-off download resume and audio start before it has
 * all arrived; HEAD is what stops the hub's probe reading a remote disk; the
 * signed link is what keeps a 100MB download out of browser memory.
 */
const BODY = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyz');
const written: string[] = [];

async function writeFixture(extension = '.bin', body: Buffer = BODY): Promise<string> {
  const assetsDir = await ensureImageAssetsDir();
  const name = `naru-test-${randomUUID()}${extension}`;
  await fs.writeFile(path.join(assetsDir, name), body);
  written.push(path.join(assetsDir, name));
  return name;
}

test.after(async () => {
  await Promise.all(written.map((file) => fs.rm(file, { force: true })));
});

type Fetched = { status: number; headers: http.IncomingHttpHeaders; body: Buffer };

async function withServer(
  run: (request: (url: string, headers?: Record<string, string>, method?: string) => Promise<Fetched>) => Promise<void>,
) {
  const app = express();
  // Same order as the server: the signed route is reachable without a token,
  // and the authenticated router is mounted behind it. No auth middleware here
  // — these cases are about the serving behaviour, not about the login.
  app.use('/api/assets', assetsPublicRoutes);
  app.use('/api/assets', assetsRoutes);
  const server = http.createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;

  const request = (url: string, headers: Record<string, string> = {}, method = 'GET'): Promise<Fetched> =>
    new Promise((resolve, reject) => {
      // agent: false — a kept-alive socket would hold server.close() open.
      const clientRequest = http.request({ host: '127.0.0.1', port, path: url, headers, method, agent: false }, (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk) => chunks.push(chunk as Buffer));
        response.on('end', () => resolve({
          status: response.statusCode ?? 0,
          headers: response.headers,
          body: Buffer.concat(chunks),
        }));
      });
      clientRequest.on('error', reject);
      clientRequest.end();
    });

  try {
    await run(request);
  } finally {
    server.close();
    await once(server, 'close');
  }
}

test('parseByteRange reads the forms a browser actually sends', () => {
  assert.equal(parseByteRange(undefined, 100), null);
  assert.deepEqual(parseByteRange('bytes=0-9', 100), { start: 0, end: 9 });
  // An open end means "to the end of the file".
  assert.deepEqual(parseByteRange('bytes=90-', 100), { start: 90, end: 99 });
  // A suffix range asks for the last N bytes.
  assert.deepEqual(parseByteRange('bytes=-10', 100), { start: 90, end: 99 });
  assert.deepEqual(parseByteRange('bytes=-500', 100), { start: 0, end: 99 });
  // Running past the end is clamped rather than refused.
  assert.deepEqual(parseByteRange('bytes=50-500', 100), { start: 50, end: 99 });

  assert.equal(parseByteRange('bytes=100-200', 100), 'unsatisfiable');
  assert.equal(parseByteRange('bytes=10-5', 100), 'unsatisfiable');
  assert.equal(parseByteRange('bytes=-0', 100), 'unsatisfiable');
  assert.equal(parseByteRange('bytes=abc', 100), 'unsatisfiable');
  // Multi-range needs a multipart body; nothing here asks for one.
  assert.equal(parseByteRange('bytes=0-1,5-6', 100), 'unsatisfiable');
  assert.equal(parseByteRange('bytes=0-9', 0), 'unsatisfiable');
});

test('a ranged request gets 206 with just those bytes', async () => {
  const name = await writeFixture();
  await withServer(async (request) => {
    const whole = await request(`/api/assets/files/${name}`);
    assert.equal(whole.headers['accept-ranges'], 'bytes');

    const part = await request(`/api/assets/files/${name}`, { Range: 'bytes=5-9' });
    assert.equal(part.status, 206);
    assert.equal(part.body.toString(), '56789');
    assert.equal(part.headers['content-range'], `bytes 5-9/${BODY.length}`);
    assert.equal(part.headers['content-length'], '5');

    const tail = await request(`/api/assets/files/${name}`, { Range: 'bytes=-6' });
    assert.equal(tail.status, 206);
    assert.equal(tail.body.toString(), 'uvwxyz');
  });
});

test('a range that cannot be met is 416, not a silent whole file', async () => {
  const name = await writeFixture();
  await withServer(async (request) => {
    const response = await request(`/api/assets/files/${name}`, { Range: 'bytes=999-1000' });
    assert.equal(response.status, 416);
    assert.equal(response.headers['content-range'], `bytes */${BODY.length}`);
  });
});

test('a resume is answered with its bytes even when the client holds the etag', async () => {
  const name = await writeFixture();
  await withServer(async (request) => {
    const first = await request(`/api/assets/files/${name}`);
    const etag = String(first.headers.etag);

    // Without the range this is a 304; with it, the client is resuming and
    // wants the bytes.
    const resumed = await request(`/api/assets/files/${name}`, { 'If-None-Match': etag, Range: 'bytes=30-' });
    assert.equal(resumed.status, 206);
    assert.equal(resumed.body.toString(), 'uvwxyz');
  });
});

test('HEAD answers with the headers and no body', async () => {
  const name = await writeFixture('.png');
  await withServer(async (request) => {
    const response = await request(`/api/assets/images/${name}`, {}, 'HEAD');
    assert.equal(response.status, 200);
    assert.equal(response.body.length, 0);
    assert.equal(response.headers['content-length'], String(BODY.length));
    assert.equal(response.headers['accept-ranges'], 'bytes');
    assert.ok(response.headers.etag);

    assert.equal((await request('/api/assets/images/naru-test-missing.png', {}, 'HEAD')).status, 404);
  });
});

test('a signed link downloads without a token, and a tampered one does not', async () => {
  const name = await writeFixture('.txt');
  await withServer(async (request) => {
    const signed = await request(`/api/assets/sign/${name}`);
    assert.equal(signed.status, 200);
    const { url } = JSON.parse(signed.body.toString()) as { url: string };
    assert.match(url, /^\/api\/assets\/d\//);
    // The session token must never be the thing in the URL.
    assert.equal(/token=/.test(url), false);

    const downloaded = await request(url);
    assert.equal(downloaded.status, 200);
    assert.equal(downloaded.body.toString(), BODY.toString());
    assert.match(String(downloaded.headers['content-disposition']), /^attachment/);

    assert.equal((await request(`${url}X`)).status, 403);
    assert.equal((await request(url.replace(/exp=\d+/, 'exp=99999999999999'))).status, 403);
    assert.equal((await request(`/api/assets/d/${name}`)).status, 403);
  });
});

test('signing refuses a name that is not a stored asset', async () => {
  await withServer(async (request) => {
    assert.equal((await request('/api/assets/sign/naru-test-missing.txt')).status, 404);
    assert.equal((await request('/api/assets/sign/..%2Fauth.db')).status, 400);
  });
});

test('a link stops working once it has expired', () => {
  const now = Date.now();
  const url = signAssetLink('uuid-report.zip', now);
  const exp = new URL(url, 'http://x').searchParams.get('exp');
  const sig = new URL(url, 'http://x').searchParams.get('sig');

  assert.equal(verifyAssetLink('uuid-report.zip', exp, sig, now + 1000), true);
  assert.equal(verifyAssetLink('uuid-report.zip', exp, sig, now + ASSET_LINK_TTL_MS + 1), false);
  // A link is good for the one name it was issued for.
  assert.equal(verifyAssetLink('uuid-other.zip', exp, sig, now + 1000), false);
  assert.equal(verifyAssetLink('uuid-report.zip', exp, 'forged', now + 1000), false);
  assert.equal(verifyAssetLink('uuid-report.zip', undefined, sig, now + 1000), false);
});
