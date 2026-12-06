import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import test from 'node:test';

import express from 'express';

import { assetsRoutes } from '@/modules/assets/index.js';
import { ensureImageAssetsDir } from '@/modules/assets/services/image-assets.service.js';

/**
 * naru (specs/file-transfer.md P0/P2): the serving route's caching and range
 * behaviour. Fixtures are written into the real assets folder under a unique
 * name (the folder location comes from the home directory, like in production)
 * and removed again at the end of the run.
 */
const BODY = Buffer.from('naru-asset-body-0123456789');
const written: string[] = [];

async function writeFixture(extension: string, body: Buffer = BODY): Promise<string> {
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

async function withServer(run: (request: (url: string, headers?: Record<string, string>, method?: string) => Promise<Fetched>) => Promise<void>) {
  const app = express();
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

test('serves an image asset with cache validators and a length', async () => {
  const name = await writeFixture('.png');
  await withServer(async (request) => {
    const response = await request(`/api/assets/images/${name}`);
    assert.equal(response.status, 200);
    assert.equal(response.body.toString(), BODY.toString());
    assert.equal(response.headers['content-length'], String(BODY.length));
    assert.equal(response.headers['content-type'], 'image/png');
    assert.equal(response.headers['cache-control'], 'private, max-age=31536000, immutable');
    assert.equal(response.headers['x-content-type-options'], 'nosniff');
    assert.match(String(response.headers.etag), /^"[0-9a-f]+-[0-9a-f]+"$/);
    assert.ok(response.headers['last-modified']);
    // An image stays viewable in the chat; only the files route forces a download.
    assert.equal(response.headers['content-disposition'], undefined);
  });
});

test('answers a matching If-None-Match with 304 and no body', async () => {
  const name = await writeFixture('.png');
  await withServer(async (request) => {
    const first = await request(`/api/assets/images/${name}`);
    const etag = String(first.headers.etag);

    const revalidated = await request(`/api/assets/images/${name}`, { 'If-None-Match': etag });
    assert.equal(revalidated.status, 304);
    assert.equal(revalidated.body.length, 0);
    assert.equal(revalidated.headers.etag, etag);
    assert.equal(revalidated.headers['cache-control'], 'private, max-age=31536000, immutable');

    const weak = await request(`/api/assets/images/${name}`, { 'If-None-Match': `W/${etag}` });
    assert.equal(weak.status, 304);

    const stale = await request(`/api/assets/images/${name}`, { 'If-None-Match': '"0-0"' });
    assert.equal(stale.status, 200);
  });
});

test('answers If-Modified-Since at second resolution', async () => {
  const name = await writeFixture('.png');
  await withServer(async (request) => {
    const first = await request(`/api/assets/images/${name}`);
    const lastModified = String(first.headers['last-modified']);

    const fresh = await request(`/api/assets/images/${name}`, { 'If-Modified-Since': lastModified });
    assert.equal(fresh.status, 304);

    const older = new Date(Date.parse(lastModified) - 10_000).toUTCString();
    assert.equal((await request(`/api/assets/images/${name}`, { 'If-Modified-Since': older })).status, 200);
  });
});

test('downloads a file asset as an attachment and refuses bad names', async () => {
  const name = await writeFixture('.txt');
  await withServer(async (request) => {
    const response = await request(`/api/assets/files/${name}`);
    assert.equal(response.status, 200);
    assert.equal(response.headers['content-disposition'], `attachment; filename="${name}"; filename*=UTF-8''${name}`);
    assert.equal(response.headers['content-length'], String(BODY.length));

    assert.equal((await request('/api/assets/files/..%2Fauth.db')).status, 400);
    assert.equal((await request('/api/assets/files/naru-test-missing.txt')).status, 404);
  });
});

test('downloads a file with a Korean name instead of crashing the server', async () => {
  const assetsDir = await ensureImageAssetsDir();
  const name = `naru-test-${randomUUID()}-따라잡기-계획.md`;
  await fs.writeFile(path.join(assetsDir, name), BODY);
  written.push(path.join(assetsDir, name));
  await withServer(async (request) => {
    const response = await request(`/api/assets/files/${encodeURIComponent(name)}`);
    assert.equal(response.status, 200);
    assert.equal(response.headers['content-disposition'], `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`);
    assert.deepEqual(response.body, BODY);
    assert.equal((await request(`/api/assets/files/${encodeURIComponent(name)}`, {}, 'HEAD')).status, 200);
  });
});

test('forces SVG images to download even on the images route', async () => {
  const name = await writeFixture('.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'));
  await withServer(async (request) => {
    const response = await request(`/api/assets/images/${name}`);
    assert.equal(response.status, 200);
    assert.equal(response.headers['content-type'], 'image/svg+xml');
    assert.equal(response.headers['content-disposition'], 'attachment');
  });
});
