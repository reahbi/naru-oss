// node --test electron/naru/tests/*.test.js  (plain node: hosts.js does not import electron)
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { HostsStore, planHubMirror } from '../hosts.js';

const local = { id: 'local', name: 'Office', url: 'https://office.t.ts.net', computerId: 'office-id', order: 0 };
const hub = { id: 'mac-id', name: 'Mac', url: 'https://mac.t.ts.net', hub: true };
const answer = {
  computers: [
    { id: 'office-id', name: 'Office', origin: 'https://office.t.ts.net' },
    { id: 'win-id', name: 'Windows', origin: 'https://win.t.ts.net' },
    { id: 'linux-id', name: '리눅스', origin: 'https://linux.t.ts.net' },
  ],
  updateOnly: [{ id: 'air-id', name: 'Air', origin: 'https://air.t.ts.net' }],
};

test('mirror: adds the hub\'s working computers, drops access-only and unknown ones, keeps this computer and the hub', () => {
  const hosts = [
    local,
    hub,
    { id: 'win-id', name: 'DESKTOP-OLD', url: 'https://win.t.ts.net' },
    { id: 'air-id', name: 'Air', url: 'https://air.t.ts.net' },
    { id: 'gone-id', name: 'Gone', url: 'https://gone.t.ts.net' },
  ];
  const plan = planHubMirror(hosts, answer, { hubHostId: 'mac-id' });
  assert.deepEqual(plan.add, [{ id: 'linux-id', name: '리눅스', url: 'https://linux.t.ts.net' }]);
  assert.deepEqual(plan.rename, [{ id: 'win-id', name: 'Windows' }]);
  assert.deepEqual(plan.remove.sort(), ['air-id', 'gone-id']);
});

test('mirror: this computer listed on the hub is never added a second time', () => {
  const plan = planHubMirror([local, hub], answer, { hubHostId: 'mac-id' });
  assert.equal(plan.add.some((host) => host.id === 'office-id'), false);
});

test('mirror: the app on the hub itself (local is the hub) keeps local and lists the others', () => {
  const onHub = { id: 'local', name: 'Mac', url: 'http://localhost:3001', computerId: 'mac-id', hub: true };
  const plan = planHubMirror([onHub], answer, { hubHostId: 'local' });
  assert.deepEqual(plan.add.map((host) => host.id), ['office-id', 'win-id', 'linux-id']);
  assert.deepEqual(plan.remove, []);
});

test('mirror: no decision without a hub answer or without knowing this computer', () => {
  assert.equal(planHubMirror([local, hub], null, { hubHostId: 'mac-id' }), null);
  assert.equal(planHubMirror([{ ...local, computerId: null }, hub], answer, { hubHostId: 'mac-id' }), null);
});

test('mirror: applyMirror changes the saved list in one go and never drops local', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'naru-hosts-'));
  const store = new HostsStore(path.join(dir, 'hosts.json'));
  await store.load();
  await store.update('local', { computerId: 'office-id', name: 'Office' });
  await store.add({ id: 'mac-id', name: 'Mac', url: 'https://mac.t.ts.net' });
  await store.update('mac-id', { hub: true });
  await store.add({ id: 'air-id', name: 'Air', url: 'https://air.t.ts.net' });
  const plan = planHubMirror(store.list(), answer, { hubHostId: 'mac-id' });
  assert.equal(await store.applyMirror(plan), true);
  assert.deepEqual(store.list().map((host) => host.id).sort(), ['linux-id', 'local', 'mac-id', 'win-id']);
  assert.equal(await store.applyMirror(planHubMirror(store.list(), answer, { hubHostId: 'mac-id' })), false);
  const saved = JSON.parse(await fs.readFile(path.join(dir, 'hosts.json'), 'utf8'));
  assert.equal(saved.hosts.length, 4);
});
