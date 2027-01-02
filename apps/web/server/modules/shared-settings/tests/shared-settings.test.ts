import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { appConfigDb, closeConnection, initializeDatabase } from '@/modules/database/index.js';
import { forgetRemoteToken } from '@/modules/hub/hub.tokens.js';
import { createSharedSettingsSync, decideSync, hubApply, hubGroupsFor, hubSetOverride, type HubGroups, type Values } from '@/modules/shared-settings/shared-settings.js';

async function withDb(run: () => Promise<void> | void) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'naru-shared-'));
  const previous = process.env.DATABASE_PATH;
  closeConnection();
  process.env.DATABASE_PATH = path.join(dir, 'auth.db');
  await initializeDatabase();
  try {
    await run();
  } finally {
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = previous;
    await rm(dir, { recursive: true, force: true });
  }
}

const RM = 'rm-computer-1';

test('decide: first sync takes the hub; later, a change here goes up and a change on the hub comes down', () => {
  assert.deepEqual(decideSync({ a: '1', b: '2' }, null, { a: '9' }), { push: {}, pull: { a: '9', b: null } });
  const last = { a: '1', b: '2' };
  assert.deepEqual(decideSync({ a: '5', b: '2' }, last, { a: '1', b: '2' }), { push: { a: '5' }, pull: {} });
  assert.deepEqual(decideSync({ a: '1', b: '2' }, last, { a: '1', b: '7', c: '3' }), { push: {}, pull: { b: '7', c: '3' } });
  // Removed on the hub (back to the default) is removed here.
  assert.deepEqual(decideSync({ a: '1', b: '2' }, last, { a: '1' }), { push: {}, pull: { b: null } });
  // Both changed: this computer's change goes up (the hub then takes it).
  assert.deepEqual(decideSync({ a: '5', b: '2' }, last, { a: '6', b: '2' }), { push: { a: '5' }, pull: {} });
});

test('hub: shared values are the hub\'s own; an exception starts from them and keeps that computer\'s changes', async () => {
  await withDb(() => {
    appConfigDb.set('provider_default_model:claude', 'opus');
    appConfigDb.set('naru_auto_archive_idle_days', '7');
    assert.deepEqual(hubGroupsFor(RM)['default-model'], { override: false, values: { 'provider_default_model:claude': 'opus' } });

    hubApply(RM, { 'provider_default_model:codex': 'gpt', naru_auto_archive_idle_days: '3', unrelated_key: 'x' });
    assert.equal(appConfigDb.get('provider_default_model:codex'), 'gpt');
    assert.equal(appConfigDb.get('naru_auto_archive_idle_days'), '3');
    assert.equal(appConfigDb.get('unrelated_key'), null);

    hubSetOverride(RM, 'default-model', true);
    hubApply(RM, { 'provider_default_model:claude': 'sonnet' });
    assert.equal(appConfigDb.get('provider_default_model:claude'), 'opus');
    assert.equal(hubGroupsFor(RM)['default-model'].values['provider_default_model:claude'], 'sonnet');
    assert.equal(hubGroupsFor('other-computer-1')['default-model'].values['provider_default_model:claude'], 'opus');

    hubSetOverride(RM, 'default-model', false);
    assert.deepEqual(hubGroupsFor(RM)['default-model'], { override: false, values: { 'provider_default_model:claude': 'opus', 'provider_default_model:codex': 'gpt' } });
    assert.throws(() => hubSetOverride(RM, 'nope', true), /Unknown setting/);
  });
});

test('hub: default-model group also syncs default effort and response speed across computers', async () => {
  await withDb(() => {
    appConfigDb.set('provider_default_model:claude', 'opus');
    appConfigDb.set('provider_default_effort:claude:opus', 'high');
    appConfigDb.set('provider_default_speed:claude:opus', 'fast');
    appConfigDb.set('provider_default_speed:codex:gpt-6.2-sol', 'ultrafast');

    assert.deepEqual(hubGroupsFor(RM)['default-model'], {
      override: false,
      values: {
        'provider_default_model:claude': 'opus',
        'provider_default_effort:claude:opus': 'high',
        'provider_default_speed:claude:opus': 'fast',
        'provider_default_speed:codex:gpt-6.2-sol': 'ultrafast',
      },
    });

    hubApply(RM, {
      'provider_default_effort:codex:gpt-6.2-sol': 'medium',
      'provider_default_speed:claude:opus': 'default',
    });
    assert.equal(appConfigDb.get('provider_default_effort:codex:gpt-6.2-sol'), 'medium');
    assert.equal(appConfigDb.get('provider_default_speed:claude:opus'), 'default');

    // A computer with its own default-model exception keeps its own speed/effort without changing the hub.
    hubSetOverride(RM, 'default-model', true);
    hubApply(RM, { 'provider_default_speed:codex:gpt-6.2-sol': 'priority' });
    assert.equal(appConfigDb.get('provider_default_speed:codex:gpt-6.2-sol'), 'ultrafast');
    assert.equal(hubGroupsFor(RM)['default-model'].values['provider_default_speed:codex:gpt-6.2-sol'], 'priority');
    assert.equal(hubGroupsFor('other-computer-1')['default-model'].values['provider_default_speed:codex:gpt-6.2-sol'], 'ultrafast');
  });
});

/** A hub in memory, answering like /api/shared-settings/hub. */
function fakeHub(initial: Values) {
  const shared: Values = { ...initial };
  const overrides: Record<string, Values> = {};
  const group = (key: string) => (key.startsWith('provider_default_model:') ? 'default-model' : key === 'naru_auto_archive_idle_days' ? 'auto-archive' : 'other');
  const answer = (): HubGroups => {
    const groups: HubGroups = {};
    for (const gid of ['default-model', 'auto-archive']) {
      const values = overrides[gid] ?? Object.fromEntries(Object.entries(shared).filter(([key, value]) => group(key) === gid && value !== null));
      groups[gid] = { override: Boolean(overrides[gid]), values: { ...values } };
    }
    return groups;
  };
  let up = true;
  const fetchImpl = (async (url: string, init: RequestInit = {}) => {
    if (!up) throw new TypeError('fetch failed');
    if (url.endsWith('/api/auth/tailscale')) return Response.json({ token: 'hub-token' });
    const body = init.body ? JSON.parse(String(init.body)) : {};
    if (url.includes('/api/shared-settings/hub/override')) {
      if (body.on) overrides[body.group] = { ...answer()[body.group].values };
      else delete overrides[body.group];
    } else if (init.method === 'PUT') {
      for (const [key, value] of Object.entries(body.changes as Values)) {
        const own = overrides[group(key)];
        if (own) { if (value === null) delete own[key]; else own[key] = value; } else shared[key] = value;
      }
    }
    return Response.json({ groups: answer() });
  }) as typeof fetch;
  return { shared, overrides, fetchImpl, setUp: (value: boolean) => { up = value; } };
}

test('follow: a computer takes the hub\'s values, sends its own changes up, keeps them while the hub is off, and keeps an exception', async () => {
  await withDb(async () => {
    forgetRemoteToken('naru-hub:https://mac.tail1.ts.net');
    appConfigDb.set('naru_hub_origin', 'https://mac.tail1.ts.net');
    appConfigDb.set('naru_computer_id', RM);
    appConfigDb.set('provider_default_model:claude', 'haiku');
    const hub = fakeHub({ 'provider_default_model:claude': 'opus', naru_auto_archive_idle_days: '7' });
    const sync = createSharedSettingsSync({ fetchImpl: hub.fetchImpl });

    // First sync: the model this computer set on purpose stays its own (an exception, nothing breaks);
    // the idle window it never set follows the hub.
    const first = await sync.sync();
    assert.equal(first.where, 'hub');
    assert.equal(first.overrides['default-model'], true);
    assert.equal(appConfigDb.get('provider_default_model:claude'), 'haiku');
    assert.equal(hub.overrides['default-model']['provider_default_model:claude'], 'haiku');
    assert.equal(hub.shared['provider_default_model:claude'], 'opus');
    assert.equal(appConfigDb.get('naru_auto_archive_idle_days'), '7');
    // Follow the hub for the model too.
    await sync.setOverride('default-model', false);
    assert.equal(appConfigDb.get('provider_default_model:claude'), 'opus');

    // Changed in this computer's settings → the hub's shared value.
    appConfigDb.set('naru_auto_archive_idle_days', '14');
    await sync.sync();
    assert.equal(hub.shared.naru_auto_archive_idle_days, '14');

    // Changed on the hub → here.
    hub.shared['provider_default_model:claude'] = 'sonnet';
    await sync.sync();
    assert.equal(appConfigDb.get('provider_default_model:claude'), 'sonnet');

    // Hub off: the change stays here and goes up when it answers again.
    hub.setUp(false);
    appConfigDb.set('naru_auto_archive_idle_days', '30');
    assert.equal((await sync.sync()).offline, true);
    assert.equal(sync.status().offline, true);
    hub.setUp(true);
    await sync.sync();
    assert.equal(hub.shared.naru_auto_archive_idle_days, '30');

    // "이 컴퓨터만 다르게": this computer's model changes stay its own.
    const status = await sync.setOverride('default-model', true);
    assert.equal(status.overrides['default-model'], true);
    appConfigDb.set('provider_default_model:claude', 'haiku');
    await sync.sync();
    assert.equal(hub.shared['provider_default_model:claude'], 'sonnet');
    assert.equal(hub.overrides['default-model']['provider_default_model:claude'], 'haiku');
    // Back to following: the shared value returns.
    await sync.setOverride('default-model', false);
    assert.equal(appConfigDb.get('provider_default_model:claude'), 'sonnet');
  });
});

test('follow: the hub itself and a computer without a hub do nothing', async () => {
  await withDb(async () => {
    const sync = createSharedSettingsSync({ fetchImpl: (async () => { throw new Error('not asked'); }) as typeof fetch });
    assert.deepEqual(await sync.sync(), { where: 'none', overrides: {} });
    await assert.rejects(sync.setOverride('default-model', true), /no hub/);
  });
});
