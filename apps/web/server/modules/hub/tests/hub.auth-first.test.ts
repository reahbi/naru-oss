import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';

import { closeConnection, initializeDatabase } from '@/modules/database/index.js';
import { createHubAggregateMiddleware } from '@/modules/hub/hub.aggregate.js';
import { resetHubHealth } from '@/modules/hub/hub.health.js';
import { indexRemoteProjects } from '@/modules/hub/hub.index.js';
import { saveRemoteComputers } from '@/modules/hub/hub.registry.js';
import { callerIsSignedIn, createHubRoutingMiddleware } from '@/modules/hub/hub.routing.js';

/**
 * naru (security-hardening N5): the hub asks nothing of another computer — a list to
 * merge, "is this session yours?", a health probe — until the caller's login is checked.
 * Open paths (login, pairing, signed links, the tool bridges) answer as they did.
 */
const WIN = { id: 'win-n5', name: 'DESKTOP', origin: 'https://desktop-n5.tail1.ts.net' };
const KNOWN_SESSION = '66666666-7777-4888-9999-aaaaaaaaaaaa';
const KNOWN_PROJECT = '11111111-2222-4333-8444-555555555555';
const NEW_SESSION = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const OTHER_SESSION = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';

/** The routes' login check, as auth.middleware answers: 401 + code without a valid token. */
const authenticate: express.RequestHandler = (request, response, next) => {
  const header = String(request.headers.authorization ?? '');
  const token = header.split(' ')[1] || (typeof request.query.token === 'string' ? request.query.token : '');
  if (token !== 'GOOD') {
    response.setHeader('X-Auth-Error', 'invalid-token');
    response.status(401).json({ error: 'Access denied. No token provided.', code: 'AUTH_TOKEN_INVALID' });
    return;
  }
  (request as unknown as { user: unknown }).user = { id: 1 };
  next();
};

async function withHub(run: (hub: { url: string; remoteCalls: string[] }) => Promise<void>) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'naru-hub-n5-'));
  const previous = process.env.DATABASE_PATH;
  closeConnection();
  process.env.DATABASE_PATH = path.join(dir, 'auth.db');
  await initializeDatabase();
  resetHubHealth();
  saveRemoteComputers([WIN]);
  indexRemoteProjects(WIN as never, [{ projectId: KNOWN_PROJECT, fullPath: 'C:\\Users\\alex\\naru-scratch', sessions: [{ id: KNOWN_SESSION }] }]);

  // Every request that leaves this computer is recorded; the hub's own port passes through.
  const remoteCalls: string[] = [];
  const realFetch = globalThis.fetch;
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith('http://127.0.0.1:')) return realFetch(input as never, init);
    const { pathname } = new URL(url);
    remoteCalls.push(pathname);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (pathname === '/api/auth/tailscale') return json({ token: 'WIN-JWT' });
    if (pathname === '/api/projects') return json([{ projectId: 'remote', sessions: [] }]);
    if (pathname === `/api/providers/sessions/${OTHER_SESSION}`) return json({ error: 'not found' }, 404);
    return json({ from: 'remote', path: pathname });
  }) as typeof fetch;
  globalThis.fetch = fakeFetch;

  const app = express();
  app.use(express.json());
  app.use('/api', createHubAggregateMiddleware({ authenticate, log: () => undefined }));
  app.use('/api', createHubRoutingMiddleware(authenticate));
  // Open paths, as the server mounts them: no login.
  app.post('/api/auth/login', (_request, response) => { response.json({ open: 'login' }); });
  app.post('/api/devices/pair/claim', (_request, response) => { response.json({ open: 'pair' }); });
  app.get('/api/assets/d/:id', (_request, response) => { response.json({ open: 'asset' }); });
  app.post('/api/notification-snooze/:id', (_request, response) => { response.json({ open: 'snooze' }); });
  app.post('/api/naru-mcp/tools/call', (_request, response) => { response.json({ open: 'naru-mcp' }); });
  app.post('/api/browser-use-mcp/tools/:name', (_request, response) => { response.json({ open: 'browser-mcp' }); });
  app.get('/api/computer', (_request, response) => { response.json({ open: 'computer' }); });
  // Signed-in paths.
  app.get('/api/projects', authenticate, (_request, response) => { response.json([{ projectId: 'local', sessions: [] }]); });
  app.get('/api/computer/status', authenticate, (_request, response) => { response.json({ sessionsRunning: [] }); });
  app.get('/api/providers/sessions/:id', authenticate, (_request, response) => { response.status(404).json({ from: 'local' }); });
  app.get('/api/providers/sessions/:id/messages', authenticate, (_request, response) => { response.json({ from: 'local' }); });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  try {
    await run({ url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, remoteCalls });
  } finally {
    globalThis.fetch = realFetch;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    resetHubHealth();
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = previous;
    await rm(dir, { recursive: true, force: true });
  }
}

const signedIn = { headers: { Authorization: 'Bearer GOOD' } };
/** The hub's own sign-in on the other computer is cached between tests; only what was asked is compared. */
const asked = (calls: string[]) => calls.filter((pathname) => pathname !== '/api/auth/tailscale');

test('N5: a list is not asked of the other computers without a valid login; the local route answers 401', async () => {
  await withHub(async ({ url, remoteCalls }) => {
    for (const headers of [{}, { Authorization: 'Bearer WRONG' }] as Array<Record<string, string>>) {
      for (const listPath of ['/api/projects', '/api/computer/status', '/api/computer/status?scope=local']) {
        const reply = await fetch(`${url}${listPath}`, { headers });
        assert.equal(reply.status, 401, listPath);
        assert.equal(reply.headers.get('x-auth-error'), 'invalid-token');
        assert.equal(((await reply.json()) as { code: string }).code, 'AUTH_TOKEN_INVALID');
      }
    }
    assert.deepEqual(remoteCalls, [], 'nothing left this computer');
  });
});

test('N5: with a login the list merges every computer as before', async () => {
  await withHub(async ({ url, remoteCalls }) => {
    const reply = await fetch(`${url}/api/projects`, signedIn);
    assert.equal(reply.status, 200);
    const body = await reply.json() as Array<{ projectId: string; computerId?: string; computerName?: string }>;
    assert.deepEqual(body.map((project) => project.projectId), ['local', 'remote']);
    assert.equal(body[1].computerId, WIN.id);
    assert.equal(body[1].computerName, WIN.name);
    assert.deepEqual(asked(remoteCalls), ['/api/projects']);

    // EventSource-style login (?token=) counts too, and never travels on.
    remoteCalls.length = 0;
    const byQuery = await fetch(`${url}/api/projects?token=GOOD`);
    assert.deepEqual(((await byQuery.json()) as Array<{ projectId: string }>).map((project) => project.projectId), ['local', 'remote']);
  });
});

test('N5: an unknown session id is not asked of the other computers without a login', async () => {
  await withHub(async ({ url, remoteCalls }) => {
    const reply = await fetch(`${url}/api/providers/sessions/${NEW_SESSION}/messages`);
    assert.equal(reply.status, 401);
    assert.equal(((await reply.json()) as { code: string }).code, 'AUTH_TOKEN_INVALID');
    // A known remote id: refused before the relay, as it was.
    const known = await fetch(`${url}/api/providers/sessions/${KNOWN_SESSION}/messages`, { headers: { Authorization: 'Bearer WRONG' } });
    assert.equal(known.status, 401);
    assert.deepEqual(remoteCalls, [], 'nothing left this computer');
  });
});

test('N5: with a login an unknown session is found on its computer and relayed; a known one relays without asking', async () => {
  await withHub(async ({ url, remoteCalls }) => {
    const found = await fetch(`${url}/api/providers/sessions/${NEW_SESSION}/messages`, signedIn);
    assert.equal(found.status, 200);
    assert.equal(found.headers.get('x-naru-computer'), WIN.id);
    assert.deepEqual(await found.json(), { from: 'remote', path: `/api/providers/sessions/${NEW_SESSION}/messages` });
    assert.deepEqual(asked(remoteCalls), [`/api/providers/sessions/${NEW_SESSION}`, `/api/providers/sessions/${NEW_SESSION}/messages`]);

    remoteCalls.length = 0;
    const known = await fetch(`${url}/api/providers/sessions/${KNOWN_SESSION}/messages`, signedIn);
    assert.equal(known.headers.get('x-naru-computer'), WIN.id);
    assert.deepEqual(asked(remoteCalls), [`/api/providers/sessions/${KNOWN_SESSION}/messages`]);

    // Nobody has it: the local route answers.
    remoteCalls.length = 0;
    const nowhere = await fetch(`${url}/api/providers/sessions/${OTHER_SESSION}/messages`, signedIn);
    assert.deepEqual(await nowhere.json(), { from: 'local' });
    assert.deepEqual(asked(remoteCalls), [`/api/providers/sessions/${OTHER_SESSION}`]);
  });
});

test('N5: open paths answer without a login and without the login check standing in front', async () => {
  await withHub(async ({ url, remoteCalls }) => {
    const post = (target: string, body: unknown = {}) => fetch(`${url}${target}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.deepEqual(await (await post('/api/auth/login', { username: 'a', password: 'b' })).json(), { open: 'login' });
    assert.deepEqual(await (await post('/api/devices/pair/claim', { code: '123456' })).json(), { open: 'pair' });
    assert.deepEqual(await (await fetch(`${url}/api/assets/d/${NEW_SESSION}?sig=x`)).json(), { open: 'asset' });
    assert.deepEqual(await (await post(`/api/notification-snooze/${NEW_SESSION}`)).json(), { open: 'snooze' });
    assert.deepEqual(await (await fetch(`${url}/api/computer`)).json(), { open: 'computer' });
    assert.deepEqual(await (await post('/api/naru-mcp/tools/call', { name: 'list_scheduled', arguments: {} })).json(), { open: 'naru-mcp' });
    assert.deepEqual(await (await post('/api/browser-use-mcp/tools/browser_list_sessions')).json(), { open: 'browser-mcp' });
    assert.deepEqual(remoteCalls, []);
  });
});

test('N5: the tool bridges of this computer stay here even when a call names a session of another computer', async () => {
  await withHub(async ({ url, remoteCalls }) => {
    // The bridge's own token is not a hub login: relayed, this call was refused with 401.
    const reply = await fetch(`${url}/api/naru-mcp/tools/call`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: 'Bearer per-run-bridge-token' },
      body: JSON.stringify({ name: 'schedule_message', arguments: { sessionId: KNOWN_SESSION, text: 'hi' } }),
    });
    assert.equal(reply.status, 200);
    assert.deepEqual(await reply.json(), { open: 'naru-mcp' });
    assert.deepEqual(remoteCalls, []);
  });
});

test('callerIsSignedIn asks the login check without answering the request', async () => {
  const request = (authorization?: string) => ({ headers: authorization ? { authorization } : {}, query: {} }) as unknown as express.Request;
  assert.equal(await callerIsSignedIn(authenticate, request('Bearer GOOD')), true);
  assert.equal(await callerIsSignedIn(authenticate, request('Bearer WRONG')), false);
  assert.equal(await callerIsSignedIn(authenticate, request()), false);
  assert.equal(await callerIsSignedIn(() => { throw new Error('boom'); }, request('Bearer GOOD')), false);
  assert.equal(await callerIsSignedIn(async () => { throw new Error('boom'); }, request('Bearer GOOD')), false);
});
