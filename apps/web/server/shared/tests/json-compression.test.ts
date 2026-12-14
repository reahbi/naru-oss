import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';

import { createJsonCompressionMiddleware } from '@/shared/json-compression.js';

function invoke(options: {
  method?: string;
  acceptEncoding?: string;
  range?: string;
  body: unknown;
  statusCode?: number;
}) {
  return new Promise<{ headers: Record<string, string>; body: Buffer | string | unknown }>((resolve, reject) => {
    const middleware = createJsonCompressionMiddleware();
    const headers: Record<string, string> = {};
    const accept = (options.acceptEncoding ?? '').toLowerCase();
    const req = {
      method: options.method ?? 'GET',
      headers: options.range ? { range: options.range } : {},
      acceptsEncodings: (enc: string) => (accept.includes(enc.toLowerCase()) ? enc : false),
    };
    const res = {
      statusCode: options.statusCode ?? 200,
      headersSent: false,
      app: { get: () => undefined },
      setHeader(name: string, value: string) {
        headers[name.toLowerCase()] = value;
      },
      getHeader(name: string) {
        return headers[name.toLowerCase()];
      },
      vary(field: string) {
        headers.vary = headers.vary ? `${headers.vary}, ${field}` : field;
      },
      send(payload: unknown) {
        this.headersSent = true;
        resolve({ headers, body: payload });
        return this;
      },
      json(payload: unknown) {
        this.headersSent = true;
        resolve({ headers, body: payload });
        return this;
      },
    };
    try {
      middleware(req as never, res as never, () => {
        res.json(options.body);
      });
    } catch (error) {
      reject(error);
    }
  });
}

test('createJsonCompressionMiddleware gzips large GET JSON responses and skips small/non-GET/identity requests', async () => {
  const largePayload = { items: Array.from({ length: 100 }, (_, i) => ({ id: i, title: `Item number ${i} with repeated text` })) };

  const gz = await invoke({ method: 'GET', acceptEncoding: 'gzip, br', body: largePayload });
  assert.equal(gz.headers['content-encoding'], 'gzip');
  assert.match(gz.headers.vary ?? '', /Accept-Encoding/i);
  assert.ok(Buffer.isBuffer(gz.body));
  const decoded = JSON.parse(gunzipSync(gz.body).toString('utf8'));
  assert.equal(decoded.items.length, 100);
  assert.ok(gz.body.length < 1500);

  const small = await invoke({ method: 'GET', acceptEncoding: 'gzip', body: { ok: true } });
  assert.equal(small.headers['content-encoding'], undefined);
  assert.deepEqual(JSON.parse(Buffer.isBuffer(small.body) ? small.body.toString('utf8') : JSON.stringify(small.body)), { ok: true });

  const plain = await invoke({ method: 'GET', acceptEncoding: 'identity', body: largePayload });
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.deepEqual(plain.body, largePayload);

  const post = await invoke({ method: 'POST', acceptEncoding: 'gzip', body: largePayload });
  assert.equal(post.headers['content-encoding'], undefined);
  assert.deepEqual(post.body, largePayload);

  const range = await invoke({ method: 'GET', acceptEncoding: 'gzip', range: 'bytes=0-100', body: largePayload });
  assert.equal(range.headers['content-encoding'], undefined);
});
