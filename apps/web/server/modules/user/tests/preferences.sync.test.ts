import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { appConfigDb, closeConnection, initializeDatabase, userDb } from '@/modules/database/index.js';
import { saveRemoteComputers } from '@/modules/hub/hub.registry.js';
import { forgetRemoteToken, hubIntroductionHeaders } from '@/modules/hub/hub.tokens.js';
import {
  createHubPreferenceStore,
  createLocalPreferenceStore,
  hubOrigin,
  learnHubOrigin,
  readPreferenceApp,
} from '@/modules/user/preferences.sync.js';

async function withDb(run: (userId: number) => Promise<void> | void) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'naru-prefs-'));
  const previous = process.env.DATABASE_PATH;
  closeConnection();
  process.env.DATABASE_PATH = path.join(dir, 'auth.db');
  await initializeDatabase();
  try {
    const created = userDb.createUser('alex', 'x') as { id: number | bigint };
    await run(Number(created.id));
  } finally {
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = previous;
    await rm(dir, { recursive: true, force: true });
  }
}

const OFFICE_APP = { id: 'naru-desktop-11111111-2222-4333-8444-555555555555', name: 'Office' };
const MAC_APP = { id: 'naru-desktop-66666666-7777-4888-9999-aaaaaaaaaaaa', name: 'Alex-MacStudio' };
const HUB = 'https://alex-macstudio.tail1.ts.net';

test('only a well-formed app id counts as a desktop app', () => {
  assert.deepEqual(readPreferenceApp(OFFICE_APP.id, 'Office'), OFFICE_APP);
  assert.deepEqual(readPreferenceApp(OFFICE_APP.id, encodeURIComponent('사무실 PC')), { id: OFFICE_APP.id, name: '사무실 PC' });
  assert.deepEqual(readPreferenceApp(OFFICE_APP.id, undefined), { id: OFFICE_APP.id, name: 'naru' });
  assert.equal(readPreferenceApp('short', 'Office'), null);
  assert.equal(readPreferenceApp('../../etc', 'Office'), null);
  assert.equal(readPreferenceApp(undefined, 'Office'), null);
});

test('every app and browser shares one copy until an app splits off', async () => {
  await withDb((userId) => {
    const store = createLocalPreferenceStore();
    store.save(userId, MAC_APP, { composerSendMode: 'steer', theme: 'dark' });

    // The office app and a plain browser see what the Mac app set.
    assert.equal(store.get(userId, OFFICE_APP).preferences.composerSendMode, 'steer');
    assert.equal(store.get(userId, null).preferences.composerSendMode, 'steer');
    assert.deepEqual(store.get(userId, OFFICE_APP).sync, { mode: 'shared', app: { ...OFFICE_APP, separate: false }, where: 'this' });
    assert.equal(store.get(userId, null).sync.app, null);

    // Office splits off: it starts from the shared values, and its changes stay its own.
    const split = store.setSeparate(userId, OFFICE_APP, true);
    assert.equal(split.sync.mode, 'app');
    assert.equal(split.preferences.composerSendMode, 'steer');
    store.save(userId, OFFICE_APP, { composerSendMode: 'queue' });
    assert.equal(store.get(userId, OFFICE_APP).preferences.composerSendMode, 'queue');
    assert.equal(store.get(userId, MAC_APP).preferences.composerSendMode, 'steer');

    // The Mac app's changes no longer reach Office.
    store.save(userId, MAC_APP, { theme: 'light' });
    assert.equal(store.get(userId, OFFICE_APP).preferences.theme, 'dark');

    // Back on the shared copy: Office sees the shared values again.
    const joined = store.setSeparate(userId, OFFICE_APP, false);
    assert.equal(joined.sync.mode, 'shared');
    assert.equal(joined.preferences.composerSendMode, 'steer');
    assert.equal(joined.preferences.theme, 'light');
  });
});

test('a plain browser cannot split off', async () => {
  await withDb((userId) => {
    assert.throws(() => createLocalPreferenceStore().setSeparate(userId, null, true), /desktop app/);
  });
});

test('another computer learns the hub from its sign-in, never itself', async () => {
  await withDb(() => {
    const env = { NARU_TS_HOST: 'office.tail1.ts.net' } as NodeJS.ProcessEnv;
    assert.equal(hubOrigin(env), null);
    learnHubOrigin('https://office.tail1.ts.net', env);
    assert.equal(hubOrigin(env), null);
    learnHubOrigin('https://evil.example.com', env);
    assert.equal(hubOrigin(env), null);
    learnHubOrigin(`${HUB}/`, env);
    assert.equal(hubOrigin(env), HUB);
    assert.equal(hubOrigin({ ...env, NARU_HUB_ORIGIN: 'https://other.tail1.ts.net' }), 'https://other.tail1.ts.net');
  });
});

test('the hub introduces itself only while it relays others', async () => {
  await withDb(() => {
    const env = { NARU_TS_HOST: 'alex-macstudio.tail1.ts.net' } as NodeJS.ProcessEnv;
    assert.deepEqual(hubIntroductionHeaders(env), {});
    saveRemoteComputers([{ id: 'office', name: 'Office', origin: 'https://office.tail1.ts.net' }]);
    assert.deepEqual(hubIntroductionHeaders(env), { 'X-Naru-Hub-Origin': 'https://alex-macstudio.tail1.ts.net' });
    // A hub does not take another hub's introduction.
    learnHubOrigin('https://other.tail1.ts.net', env);
    assert.equal(appConfigDb.get('naru_hub_origin'), null);
    assert.equal(hubOrigin(env), null);
  });
});

/** A fake hub: the Tailscale sign-in and the preferences routes over one in-memory store. */
function fakeHub(userId: number) {
  const store = createLocalPreferenceStore();
  const seen: Array<{ method: string; url: string; appId: string | null }> = [];
  let down = false;
  const fetchImpl = async (url: string, init: RequestInit = {}) => {
    if (down) throw new Error('connect ECONNREFUSED');
    const headers = (init.headers ?? {}) as Record<string, string>;
    const method = init.method ?? 'GET';
    seen.push({ method, url, appId: headers['X-Naru-App-Id'] ?? null });
    if (url.endsWith('/api/auth/tailscale')) return Response.json({ token: 'hub-token' });
    if (headers.Authorization !== 'Bearer hub-token') return new Response('{}', { status: 401 });
    const app = readPreferenceApp(headers['X-Naru-App-Id'], headers['X-Naru-App-Name']);
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    if (url.endsWith('/api/user/preferences') && method === 'GET') return Response.json(store.get(userId, app));
    if (url.endsWith('/api/user/preferences') && method === 'PATCH') return Response.json(store.save(userId, app, body));
    if (url.endsWith('/api/user/preferences/separate')) return Response.json(store.setSeparate(userId, app, body.separate));
    return new Response('{}', { status: 404 });
  };
  return { store, seen, fetchImpl, setDown: (value: boolean) => { down = value; } };
}

test('another computer reads and writes the hub copy, with the app stamp', async () => {
  await withDb(async (userId) => {
    forgetRemoteToken(`naru-hub:${HUB}`);
    const hub = fakeHub(userId);
    hub.store.save(userId, null, { composerSendMode: 'steer' });
    const remote = createHubPreferenceStore({ origin: HUB, fetchImpl: hub.fetchImpl as never, local: createLocalPreferenceStore() });

    const read = await remote.get(userId, OFFICE_APP);
    assert.equal(read.preferences.composerSendMode, 'steer');
    assert.equal(read.sync.where, 'hub');
    assert.equal(read.sync.offline, undefined);
    assert.ok(hub.seen.some((call) => call.url === `${HUB}/api/user/preferences` && call.appId === OFFICE_APP.id));

    await remote.save(userId, OFFICE_APP, { theme: 'dark' });
    assert.equal(hub.store.get(userId, null).preferences.theme, 'dark');

    const split = await remote.setSeparate(userId, OFFICE_APP, true);
    assert.equal(split.sync.mode, 'app');
  });
});

test('with the hub off another computer shows the last copy and sends its changes later', async () => {
  await withDb(async (userId) => {
    forgetRemoteToken(`naru-hub:${HUB}`);
    const hub = fakeHub(userId);
    hub.store.save(userId, null, { composerSendMode: 'steer', theme: 'light' });
    const remote = createHubPreferenceStore({ origin: HUB, fetchImpl: hub.fetchImpl as never, local: createLocalPreferenceStore() });
    await remote.get(userId, OFFICE_APP);

    hub.setDown(true);
    const offline = await remote.get(userId, OFFICE_APP);
    assert.equal(offline.sync.offline, true);
    assert.equal(offline.preferences.composerSendMode, 'steer');

    const saved = await remote.save(userId, OFFICE_APP, { theme: 'dark' });
    assert.equal(saved.sync.offline, true);
    assert.equal(saved.preferences.theme, 'dark');
    await assert.rejects(remote.setSeparate(userId, OFFICE_APP, true), /not answering/);

    hub.setDown(false);
    const back = await remote.get(userId, OFFICE_APP);
    assert.equal(back.sync.offline, undefined);
    assert.equal(back.preferences.theme, 'dark');
    assert.equal(hub.store.get(userId, null).preferences.theme, 'dark');
  });
});
