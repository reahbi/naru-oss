import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createDeviceTools, DEVICE_INSTRUCTIONS, DEVICE_PLUGIN_DIR, DEVICE_SKILL_FILE, setDeviceToolDependencies, type DeviceToolDependencies } from '@/modules/device-connect/device-connect.tool.js';
import { createTailscaleCli, type CommandRunner, type ServeStatusJson, type TailscaleStatusJson } from '@/modules/device-connect/tailscale-cli.js';
import { HubJoinError } from '@/modules/hub/hub.join.js';

/**
 * naru (2026-11-28): "집 컴퓨터랑 연결해 줘" — the devices_* tools walk the same steps as
 * Settings › Computer, with its refusals, and never run funnel.
 */

const DNS = 'studio.tail1234.ts.net';
const LOGIN = 'owner@example.com';

const statusJson = (overrides: Partial<TailscaleStatusJson> = {}): TailscaleStatusJson => ({
  BackendState: 'Running',
  CertDomains: [DNS],
  Self: { DNSName: `${DNS}.`, HostName: 'Studio', OS: 'macOS', Online: true, UserID: 42 },
  User: { 42: { LoginName: LOGIN } },
  Peer: {},
  ...overrides,
});

function fakeTailscale(state: { installed?: boolean; status?: TailscaleStatusJson | null }) {
  const calls: string[][] = [];
  let serve: ServeStatusJson = {};
  const run: CommandRunner = async (file, args) => {
    calls.push([file, ...args]);
    if (state.installed === false) return { code: null, stdout: '', stderr: '', error: Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }) };
    if (args[0] === 'status') return state.status ? { code: 0, stdout: JSON.stringify(state.status), stderr: '' } : { code: 1, stdout: '', stderr: 'is Tailscale running?' };
    if (args[0] === 'serve' && args[1] === 'status') return { code: 0, stdout: JSON.stringify(serve), stderr: '' };
    if (args[0] === 'serve' && args[1] === '--bg') {
      serve = { Web: { [`${DNS}:443`]: { Handlers: { '/': { Proxy: `http://127.0.0.1:${args[2]}` } } } } };
      return { code: 0, stdout: `https://${DNS}/`, stderr: '' };
    }
    return { code: 1, stdout: '', stderr: 'unexpected' };
  };
  return { calls, cli: createTailscaleCli({ run, exists: () => true, platform: 'darwin', env: {} }) };
}

async function withTools(
  tailscale: ReturnType<typeof fakeTailscale>,
  overrides: Partial<DeviceToolDependencies>,
  body: (tools: Record<string, { handler: (args: Record<string, unknown>, extra: unknown) => Promise<{ content: Array<{ text: string }>; isError?: boolean }> }>, envFile: string) => Promise<void>,
) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'naru-device-tools-'));
  const envFile = path.join(dir, '.env');
  fs.writeFileSync(envFile, 'HOST=127.0.0.1\n');
  setDeviceToolDependencies({
    tailscale: tailscale.cli,
    port: 3001,
    envFilePath: envFile,
    env: { HOST: '127.0.0.1' },
    hasAccount: () => true,
    supervisor: async () => 'launchd',
    added: () => [],
    add: async () => { throw new Error('not expected'); },
    restart: () => {},
    restartDelayMs: 0,
    ...overrides,
  });
  try {
    const tools = Object.fromEntries(createDeviceTools().map((entry) => [entry.name, entry])) as never;
    await body(tools, envFile);
  } finally {
    setDeviceToolDependencies(null);
    await rm(dir, { recursive: true, force: true });
  }
}

const json = (result: { content: Array<{ text: string }> }) => JSON.parse(result.content[0].text);

test('no tools until the server hands over its device-connect pieces; the skill and instructions forbid SSH and funnel', () => {
  setDeviceToolDependencies(null);
  assert.deepEqual(createDeviceTools(), []);
  assert.match(DEVICE_INSTRUCTIONS, /never with SSH/);
  assert.match(DEVICE_INSTRUCTIONS, /Never use tailscale funnel/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(DEVICE_PLUGIN_DIR, '.claude-plugin', 'plugin.json'), 'utf8')).name, 'naru-devices');
  const skill = fs.readFileSync(DEVICE_SKILL_FILE, 'utf8');
  assert.match(skill, /^---\nname: device-connect\n/);
  assert.match(skill, /never\*\* use SSH|never use SSH/i);
  assert.match(skill, /Never\*\* use `tailscale funnel`|Never use `tailscale funnel`/);
});

test('devices_status: says what to do next and which computers are already shown', async () => {
  await withTools(fakeTailscale({ installed: false }), {}, async (tools) => {
    const status = json(await tools.devices_status.handler({}, {}));
    assert.equal(status.next_step, 'install-tailscale');
    assert.equal(status.tailscale.installed, false);
    assert.equal(status.os, process.platform);
  });
  await withTools(fakeTailscale({ status: statusJson() }), { added: () => [{ id: 'w', name: '집 데스크톱', origin: 'https://desktop-1.tail1234.ts.net' }] }, async (tools) => {
    const status = json(await tools.devices_status.handler({}, {}));
    assert.equal(status.next_step, 'open-this-computer');
    assert.equal(status.signed_in_as, LOGIN);
    assert.equal(status.this_computer, 'studio');
    assert.deepEqual(status.computers_shown_here, ['집 데스크톱']);
  });
});

test('devices_open_this_computer: serves on the tailnet, records the owner, restarts after answering — never funnel', async () => {
  const tailscale = fakeTailscale({ status: statusJson() });
  let restarts = 0;
  await withTools(tailscale, { restart: () => { restarts += 1; } }, async (tools, envFile) => {
    const result = await tools.devices_open_this_computer.handler({}, {});
    assert.equal(result.isError, undefined);
    assert.equal(json(result).state, 'restarting');
    assert.equal(restarts, 0, 'the restart waits until the answer is out');
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(restarts, 1);
    assert.match(fs.readFileSync(envFile, 'utf8'), new RegExp(`NARU_TS_HOST=${DNS}[\\s\\S]*NARU_OWNER_LOGINS=${LOGIN}`));
    assert.ok(tailscale.calls.some((call) => call.slice(1).join(' ') === 'serve --bg 3001'));
    assert.ok(tailscale.calls.every((call) => !call.includes('funnel')));
  });
});

test('devices_open_this_computer: refuses with a plain reason, and nothing is served', async () => {
  const tailscale = fakeTailscale({ status: statusJson() });
  await withTools(tailscale, { hasAccount: () => false }, async (tools) => {
    const result = await tools.devices_open_this_computer.handler({}, {});
    assert.equal(result.isError, true);
    const body = json(result);
    assert.equal(body.refused, 'no-account');
    assert.match(body.reason, /account/i);
    assert.match(body.what_to_do, /create the account/);
    assert.ok(tailscale.calls.every((call) => call[2] !== '--bg'));
    const koTools = Object.fromEntries(createDeviceTools({ language: 'ko' }).map((t) => [t.name, t])) as Record<string, { handler: (args: Record<string, unknown>, extra: unknown) => Promise<{ content: Array<{ text: string }> }> }>;
    const koBody = json(await koTools.devices_open_this_computer.handler({}, {}));
    assert.match(koBody.reason, /계정/);
  });
});

test('devices_find: naru on the tailnet, already-shown ones marked; unavailable until Tailscale is up', async () => {
  const peers = { a: { HostName: 'DESKTOP-1', DNSName: 'desktop-1.tail1234.ts.net.', OS: 'windows', Online: true, UserID: 42 } };
  const fetchImpl = (async (url: string) => (url.startsWith('https://desktop-1.') ? Response.json({ id: 'win-1', name: '집 데스크톱', platform: 'win32' }) : new Response('', { status: 404 }))) as typeof fetch;
  await withTools(fakeTailscale({ status: statusJson({ Peer: peers }) }), { fetchImpl }, async (tools) => {
    const found = json(await tools.devices_find.handler({}, {}));
    assert.deepEqual(found.computers, [{ name: '집 데스크톱', address: 'https://desktop-1.tail1234.ts.net', os: 'windows', already_shown_here: false }]);
  });
  await withTools(fakeTailscale({ status: null }), { fetchImpl }, async (tools) => {
    const result = await tools.devices_find.handler({}, {});
    assert.equal(result.isError, true);
    assert.equal(json(result).unavailable, 'login-tailscale');
  });
});

test('devices_add: adds through the hub; a failure comes back as the hub\'s plain Korean cause', async () => {
  const added: string[] = [];
  await withTools(fakeTailscale({ status: statusJson() }), {
    add: async (address) => {
      added.push(address);
      if (address.includes('half')) throw new HubJoinError('not-opened', 'HTTP 403');
      return { id: 'win-1', name: '집 데스크톱', origin: 'https://desktop-1.tail1234.ts.net' };
    },
  }, async (tools) => {
    assert.deepEqual(json(await tools.devices_add.handler({ address: 'https://desktop-1.tail1234.ts.net' }, {})), { added: '집 데스크톱', address: 'https://desktop-1.tail1234.ts.net' });
    const refused = await tools.devices_add.handler({ address: 'https://half.tail1234.ts.net' }, {});
    assert.equal(refused.isError, true);
    assert.equal(json(refused).code, 'not-opened');
    assert.match(json(refused).reason, /이 컴퓨터를 내 기기에 열기/);
  });
  assert.deepEqual(added, ['https://desktop-1.tail1234.ts.net', 'https://half.tail1234.ts.net']);
});
