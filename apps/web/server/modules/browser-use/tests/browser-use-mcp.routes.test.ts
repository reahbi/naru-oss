import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';

import { closeConnection, initializeDatabase } from '@/modules/database/index.js';
import browserUseMcpRoutes, { sameMcpToken } from '@/modules/browser-use/browser-use-mcp.routes.js';
import { browserUseService } from '@/modules/browser-use/browser-use.service.js';

/**
 * naru (security-hardening C6): the browser tool bridge answers this computer only —
 * a request that came through a proxy (tailscale serve) or names another host is
 * refused before the token is read — and the stored token keeps working as it is.
 */
type Reply = { status: number; body: { success?: boolean; error?: string } };

function post(port: number, toolName: string, headers: Record<string, string>): Promise<Reply> {
  return new Promise((resolve, reject) => {
    // node:http so the test can set Host (fetch does not allow it).
    const request = http.request({ host: '127.0.0.1', port, method: 'POST', path: `/api/browser-use-mcp/tools/${toolName}`, headers: { 'content-type': 'application/json', ...headers } }, (response) => {
      let text = '';
      response.on('data', (chunk) => { text += chunk; });
      response.on('end', () => resolve({ status: response.statusCode ?? 0, body: JSON.parse(text || '{}') }));
    });
    request.on('error', reject);
    request.end('{}');
  });
}

test('C6: /api/browser-use-mcp takes the stored token from this computer only', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'naru-browser-mcp-'));
  const previous = process.env.DATABASE_PATH;
  closeConnection();
  process.env.DATABASE_PATH = path.join(dir, 'auth.db');
  await initializeDatabase();
  const app = express();
  app.use(express.json());
  app.use('/api/browser-use-mcp', browserUseMcpRoutes);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const { port } = server.address() as AddressInfo;
  try {
    const token = browserUseService.getMcpToken();
    assert.equal(browserUseService.getMcpToken(), token, 'the token is stored, not made anew');
    const bearer = { authorization: `Bearer ${token}` };

    // The stdio MCP server's own call (http://127.0.0.1:<port>, Bearer) passes the gate:
    // an unknown tool name is answered by the route itself (404), not by the gate.
    for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]) {
      const reply = await post(port, 'no_such_tool', { ...bearer, host });
      assert.equal(reply.status, 404, host);
    }
    // The other header the route has always taken.
    assert.equal((await post(port, 'no_such_tool', { 'x-browser-use-mcp-token': token })).status, 404);

    // Wrong, missing, longer and shorter tokens: 401 as before.
    for (const headers of [{}, { authorization: 'Bearer nope' }, { authorization: `Bearer ${token}x` }, { authorization: `Bearer ${token.slice(1)}` }, { 'x-browser-use-mcp-token': 'nope' }] as Array<Record<string, string>>) {
      const reply = await post(port, 'browser_list_sessions', headers);
      assert.equal(reply.status, 401);
      assert.equal(reply.body.error, 'Invalid Browser MCP token.');
    }

    // Through a proxy or under another host name: refused even with the right token.
    for (const extra of [
      { 'x-forwarded-for': '100.64.0.7' },
      { forwarded: 'for=100.64.0.7' },
      { 'tailscale-user-login': 'owner@example.com' },
      { host: 'mac.tail1.ts.net' },
      { host: '100.64.0.1:3001' },
      { host: 'evil.example' },
    ] as Array<Record<string, string>>) {
      const reply = await post(port, 'browser_list_sessions', { ...bearer, ...extra });
      assert.equal(reply.status, 403, JSON.stringify(extra));
      assert.equal(reply.body.success, false);
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = previous;
    await rm(dir, { recursive: true, force: true });
  }
});

test('C6: the token comparison is exact and does not throw on other lengths', () => {
  assert.equal(sameMcpToken('abc', 'abc'), true);
  assert.equal(sameMcpToken('abc', 'abd'), false);
  assert.equal(sameMcpToken('abc', 'abcd'), false);
  assert.equal(sameMcpToken('', 'abc'), false);
  assert.equal(sameMcpToken('abc', ''), false);
  assert.equal(sameMcpToken('', ''), false);
  assert.equal(sameMcpToken('토큰', '토큰'), true);
});
