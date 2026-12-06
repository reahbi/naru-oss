import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { setEnvKeys, readEnvFile } from '@/modules/device-connect/env-file.js';
import {
  detectSupervisor,
  discoverNaruPeers,
  openThisComputer,
  readDeviceConnectStatus,
  readServeRoot,
  type DeviceConnectDependencies,
} from '@/modules/device-connect/device-connect.service.js';
import { createTailscaleCli, runCommand, tailscaleCandidates, type CommandRunner, type RunResult, type ServeStatusJson, type TailscaleStatusJson } from '@/modules/device-connect/tailscale-cli.js';

const DNS = 'studio.tail1234.ts.net';
const LOGIN = 'owner@example.com';
const PORT = 3001;

function statusJson(overrides: Partial<TailscaleStatusJson> = {}): TailscaleStatusJson {
  return {
    BackendState: 'Running',
    CertDomains: [DNS],
    Self: { DNSName: `${DNS}.`, HostName: 'Studio', OS: 'macOS', Online: true, UserID: 42 },
    User: { 42: { LoginName: LOGIN } },
    Peer: {},
    ...overrides,
  };
}

const SERVING: ServeStatusJson = { TCP: { 443: { HTTPS: true } }, Web: { [`${DNS}:443`]: { Handlers: { '/': { Proxy: `http://127.0.0.1:${PORT}` }, '/naru-voice': { Proxy: 'http://127.0.0.1:3011' } } } } };

/** A fake `tailscale` binary: answers status / serve status from the given state and records every call. */
function fakeTailscale(state: { installed?: boolean; status?: TailscaleStatusJson | null; statusError?: string; serve?: ServeStatusJson; serveOutput?: RunResult }) {
  const calls: string[][] = [];
  let serve: ServeStatusJson = state.serve ?? {};
  const run: CommandRunner = async (file, args) => {
    calls.push([file, ...args]);
    if (state.installed === false) return { code: null, stdout: '', stderr: '', error: Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }) };
    if (args[0] === 'status') {
      if (!state.status) return { code: 1, stdout: '', stderr: state.statusError ?? 'failed to connect to local Tailscale service; is Tailscale running?' };
      return { code: 0, stdout: JSON.stringify(state.status), stderr: '' };
    }
    if (args[0] === 'serve' && args[1] === 'status') return { code: 0, stdout: JSON.stringify(serve), stderr: '' };
    if (args[0] === 'serve' && args[1] === '--bg') {
      if (state.serveOutput) return state.serveOutput;
      serve = { Web: { [`${DNS}:443`]: { Handlers: { '/': { Proxy: `http://127.0.0.1:${args[2]}` } } } } };
      return { code: 0, stdout: `Available within your tailnet:\nhttps://${DNS}/\n|-- proxy http://127.0.0.1:${args[2]}`, stderr: '' };
    }
    return { code: 1, stdout: '', stderr: `unexpected ${args.join(' ')}` };
  };
  return { calls, cli: createTailscaleCli({ run, exists: () => true, platform: 'darwin', env: {} }) };
}

async function withEnvFile(content: string | null, body: (file: string) => Promise<void>) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'naru-device-connect-'));
  const file = path.join(dir, '.env');
  if (content !== null) fs.writeFileSync(file, content, { mode: 0o640 });
  try {
    await body(file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function dependencies(file: string, cli: ReturnType<typeof fakeTailscale>['cli'], overrides: Partial<DeviceConnectDependencies> = {}): DeviceConnectDependencies {
  return {
    tailscale: cli,
    port: PORT,
    envFilePath: file,
    env: { HOST: '127.0.0.1' },
    hasAccount: () => true,
    isPlatform: false,
    supervisor: async () => 'launchd',
    ...overrides,
  };
}

test('status: each next step, from no Tailscale to ready', async () => {
  await withEnvFile('HOST=127.0.0.1\n', async (file) => {
    const step = async (state: Parameters<typeof fakeTailscale>[0], overrides: Partial<DeviceConnectDependencies> = {}) => (await readDeviceConnectStatus(dependencies(file, fakeTailscale(state).cli, overrides)));

    assert.equal((await step({ installed: false })).nextStep, 'install-tailscale');
    const appClosed = await step({ status: null });
    assert.equal(appClosed.nextStep, 'login-tailscale');
    assert.equal(appClosed.tailscale.installed, true);
    assert.equal(appClosed.tailscale.backendState, null);
    assert.equal((await step({ status: statusJson({ BackendState: 'NeedsLogin', Self: { DNSName: '' } }) })).nextStep, 'login-tailscale');

    const closed = await step({ status: statusJson() });
    assert.equal(closed.nextStep, 'open-this-computer');
    assert.equal(closed.dnsName, DNS);
    assert.equal(closed.loginName, LOGIN);
    assert.equal(closed.httpsEnabled, true);
    assert.equal(closed.serving, false);
    assert.equal(closed.address, null);

    assert.equal((await step({ status: statusJson(), serve: { ...SERVING, AllowFunnel: { [`${DNS}:443`]: true } } })).nextStep, 'funnel-on');
    // serving, but the .env keys are missing: the button still has work to do
    assert.equal((await step({ status: statusJson(), serve: SERVING })).nextStep, 'open-this-computer');

    fs.writeFileSync(file, `HOST=127.0.0.1\nNARU_TS_HOST=${DNS}\nNARU_OWNER_LOGINS=${LOGIN}\n`);
    const restart = await step({ status: statusJson(), serve: SERVING });
    assert.equal(restart.nextStep, 'restart-needed');
    assert.equal(restart.canRestart, true);
    assert.deepEqual(restart.envFile, { tsHost: DNS, ownerLogins: [LOGIN] });

    const ready = await step({ status: statusJson(), serve: SERVING }, { env: { HOST: '127.0.0.1', NARU_TS_HOST: `${DNS}.`, NARU_OWNER_LOGINS: `other@example.com, ${LOGIN.toUpperCase()}` } });
    assert.equal(ready.nextStep, 'ready');
    assert.equal(ready.address, `https://${DNS}`);
    assert.deepEqual(ready.problems, []);
  });
});

test('status: problems the button cannot solve are named', async () => {
  await withEnvFile('NARU_TS_HOST=old-name.tail1234.ts.net\n', async (file) => {
    const elsewhere = { Web: { [`${DNS}:443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:8080' } } } } };
    const status = await readDeviceConnectStatus(dependencies(file, fakeTailscale({ status: statusJson(), serve: elsewhere }).cli, {
      env: { HOST: '0.0.0.0' },
      hasAccount: () => false,
      supervisor: async () => null,
    }));
    assert.equal(status.nextStep, 'open-this-computer');
    assert.equal(status.serveRootElsewhere, 'http://127.0.0.1:8080');
    assert.equal(status.canRestart, false);
    assert.deepEqual(status.problems.sort(), ['no-account', 'not-loopback', 'serve-root-taken', 'ts-host-mismatch']);
  });
});

test('serve status: only "/" on this computer\'s name to this port counts', () => {
  assert.deepEqual(readServeRoot(SERVING, DNS, PORT), { serving: true, elsewhere: null, funnel: false });
  assert.deepEqual(readServeRoot({ Web: { [`${DNS}:443`]: { Handlers: { '/': { Proxy: 'http://localhost:3001/' } } } } }, DNS, PORT).serving, true);
  assert.equal(readServeRoot(SERVING, DNS, 3098).elsewhere, `http://127.0.0.1:${PORT}`);
  assert.equal(readServeRoot({ Web: { 'other.tail1234.ts.net:443': SERVING.Web![`${DNS}:443`] } }, DNS, PORT).serving, false);
  assert.deepEqual(readServeRoot(null, DNS, PORT), { serving: false, elsewhere: null, funnel: false });
});

test('open this computer: serve --bg, the two .env keys once, a restart — and never funnel', async () => {
  const original = '# naru\r\nHOST=127.0.0.1\r\nNARU_TS_HOST=\r\nSERVER_PORT=3001\r\n';
  await withEnvFile(original, async (file) => {
    const fake = fakeTailscale({ status: statusJson() });
    let restarts = 0;
    const first = await openThisComputer(dependencies(file, fake.cli), () => { restarts += 1; });
    assert.equal(first.status, 200);
    assert.deepEqual(first.body, { state: 'restarting', wroteEnv: true, served: true });
    assert.equal(restarts, 1);
    assert.ok(fake.calls.some((call) => call.slice(1).join(' ') === `serve --bg ${PORT}`));

    const text = fs.readFileSync(file, 'utf8');
    assert.equal(text, `# naru\r\nHOST=127.0.0.1\r\nNARU_TS_HOST=${DNS}\r\nSERVER_PORT=3001\r\nNARU_OWNER_LOGINS=${LOGIN}\r\n`);
    assert.equal(fs.statSync(file).mode & 0o777, 0o640);

    // pressed again (the server has not restarted yet): no second serve, no duplicate keys
    const second = await openThisComputer(dependencies(file, fake.cli), () => { restarts += 1; });
    assert.deepEqual(second.body, { state: 'restarting', wroteEnv: false, served: false });
    assert.equal(fs.readFileSync(file, 'utf8'), text);
    assert.equal(fake.calls.filter((call) => call[2] === '--bg').length, 1);

    // after the restart the running server has the keys: ready, nothing restarts
    const third = await openThisComputer(dependencies(file, fake.cli, { env: { HOST: '127.0.0.1', ...readEnvFile(file) } }), () => { restarts += 1; });
    assert.deepEqual(third.body, { state: 'ready', wroteEnv: false, served: false });
    assert.equal(restarts, 2);

    assert.ok(fake.calls.every((call) => !call.includes('funnel')), 'never runs funnel');
  });
});

test('open this computer: keeps other owner logins, creates a missing .env owner-only, and asks to restart when nothing supervises', async () => {
  await withEnvFile('NARU_OWNER_LOGINS=friend@example.com\n', async (file) => {
    const result = await openThisComputer(dependencies(file, fakeTailscale({ status: statusJson(), serve: SERVING }).cli, { supervisor: async () => null }), () => assert.fail('no restart without a supervisor'));
    assert.deepEqual(result.body, { state: 'restart-needed', wroteEnv: true, served: false });
    assert.equal(fs.readFileSync(file, 'utf8'), `NARU_OWNER_LOGINS=friend@example.com,${LOGIN}\nNARU_TS_HOST=${DNS}\n`);
  });
  await withEnvFile(null, async (file) => {
    await openThisComputer(dependencies(file, fakeTailscale({ status: statusJson() }).cli), () => {});
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(readEnvFile(file), { NARU_TS_HOST: DNS, NARU_OWNER_LOGINS: LOGIN });
  });
});

test('open this computer: refused without an account, with funnel on, not logged in, or "/" taken — and nothing is written or served', async () => {
  const cases: Array<[string, Parameters<typeof fakeTailscale>[0], Partial<DeviceConnectDependencies>]> = [
    ['no-account', { status: statusJson() }, { hasAccount: () => false }],
    ['funnel-on', { status: statusJson(), serve: { ...SERVING, AllowFunnel: { [`${DNS}:443`]: true } } }, {}],
    ['login-tailscale', { status: statusJson({ BackendState: 'Stopped' }) }, {}],
    ['install-tailscale', { installed: false }, {}],
    ['serve-root-taken', { status: statusJson(), serve: { Web: { [`${DNS}:443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:8080' } } } } } }, {}],
    ['not-loopback', { status: statusJson() }, { env: { HOST: '0.0.0.0' } }],
    ['platform-mode', { status: statusJson() }, { isPlatform: true }],
  ];
  for (const [code, state, overrides] of cases) {
    await withEnvFile('HOST=127.0.0.1\n', async (file) => {
      const fake = fakeTailscale(state);
      const result = await openThisComputer(dependencies(file, fake.cli, overrides), () => assert.fail('no restart'));
      assert.equal(result.status, 409, code);
      assert.equal((result.body as { code: string }).code, code);
      assert.equal(fs.readFileSync(file, 'utf8'), 'HOST=127.0.0.1\n', `${code}: .env untouched`);
      assert.ok(!fake.calls.some((call) => call[2] === '--bg'), `${code}: no serve`);
    });
  }
});

test('open this computer: HTTPS not yet allowed on the tailnet hands the approval link to the screen', async () => {
  await withEnvFile('', async (file) => {
    const url = 'https://login.tailscale.com/f/serve?node=abc123';
    const fake = fakeTailscale({ status: statusJson({ CertDomains: [] }), serveOutput: { code: null, stdout: `Serve is not enabled on your tailnet.\nTo enable, visit:\n\n         ${url}\n`, stderr: '', early: true } });
    const result = await openThisComputer(dependencies(file, fake.cli), () => assert.fail('no restart before serve works'));
    assert.deepEqual(result.body, { state: 'approve', approveUrl: url, wroteEnv: true, served: false });
  });
});

test('the tailscale CLI refuses to build a funnel command and finds the app binary first', async () => {
  const seen: string[] = [];
  const run: CommandRunner = async (file) => {
    seen.push(file);
    return file.startsWith('/Applications') ? { code: 0, stdout: '{}', stderr: '' } : { code: null, stdout: '', stderr: '', error: Object.assign(new Error('x'), { code: 'ENOENT' }) };
  };
  const cli = createTailscaleCli({ run, exists: (file) => file.startsWith('/Applications'), platform: 'darwin', env: {} });
  assert.deepEqual(await cli.serveStatus(), {});
  assert.deepEqual(seen, ['/Applications/Tailscale.app/Contents/MacOS/Tailscale']);
  assert.deepEqual(tailscaleCandidates('win32', { ProgramFiles: 'D:\\Programs' }), ['D:\\Programs\\Tailscale\\tailscale.exe', 'tailscale']);
  // a missing app binary is skipped without being run; PATH's is tried
  const missing: string[] = [];
  const none = createTailscaleCli({ run: async (file) => { missing.push(file); return { code: null, stdout: '', stderr: '', error: Object.assign(new Error('x'), { code: 'ENOENT' }) }; }, exists: () => false, platform: 'win32', env: {} });
  assert.deepEqual(await none.status(), { installed: false });
  assert.deepEqual(missing, ['tailscale']);
});

test('discover: asks every online, untagged, non-phone peer at once; a failing one is just not naru', async () => {
  const peers: Record<string, NonNullable<TailscaleStatusJson['Peer']>[string]> = {
    a: { HostName: 'DESKTOP-1', DNSName: 'desktop-1.tail1234.ts.net.', OS: 'windows', Online: true, UserID: 42 },
    b: { HostName: 'laptop', DNSName: 'laptop.tail1234.ts.net.', OS: 'macOS', Online: true, UserID: 42 },
    c: { HostName: 'nas', DNSName: 'nas.tail1234.ts.net.', OS: 'linux', Online: true, UserID: 42 },
    d: { HostName: 'off', DNSName: 'off.tail1234.ts.net.', OS: 'windows', Online: false, UserID: 42 },
    e: { HostName: 'server', DNSName: 'server.tail1234.ts.net.', OS: 'linux', Online: true, Tags: ['tag:server'], UserID: 1 },
    f: { HostName: 'phone', DNSName: 'phone.tail1234.ts.net.', OS: 'android', Online: true, UserID: 42 },
    g: { HostName: 'half', DNSName: 'half.tail1234.ts.net.', OS: 'windows', Online: true, UserID: 42 },
    h: { HostName: 'html', DNSName: 'html.tail1234.ts.net.', OS: 'linux', Online: true, UserID: 42 },
  };
  const asked: string[] = [];
  const fetchImpl = (async (url: string) => {
    asked.push(url);
    if (url.startsWith('https://desktop-1.')) return Response.json({ id: 'win-1', name: '집 데스크톱', platform: 'win32' });
    if (url.startsWith('https://laptop.')) return Response.json({ id: 'mac-2', name: 'MacBook', platform: 'darwin' });
    if (url.startsWith('https://nas.')) throw new TypeError('fetch failed');
    if (url.startsWith('https://half.')) return Response.json({ error: 'Forbidden' }, { status: 403 });
    return new Response('<html>hello</html>', { status: 200 });
  }) as typeof fetch;
  const result = await discoverNaruPeers({
    tailscale: fakeTailscale({ status: statusJson({ Peer: peers }) }).cli,
    fetchImpl,
    added: () => [{ id: 'mac-2', name: 'MacBook', origin: 'https://laptop.tail1234.ts.net' }],
  });
  assert.equal(result.unavailable, null);
  assert.equal(result.checked, 5);
  assert.deepEqual(asked.sort(), ['desktop-1', 'half', 'html', 'laptop', 'nas'].map((host) => `https://${host}.tail1234.ts.net/api/computer`));
  assert.deepEqual(result.computers.map(({ id, name, origin, added }) => ({ id, name, origin, added })), [
    { id: 'win-1', name: '집 데스크톱', origin: 'https://desktop-1.tail1234.ts.net', added: false },
    { id: 'mac-2', name: 'MacBook', origin: 'https://laptop.tail1234.ts.net', added: true },
  ]);
  assert.deepEqual(result.unfinished, [{ origin: 'https://half.tail1234.ts.net', hostName: 'half' }]);

  const off = await discoverNaruPeers({ tailscale: fakeTailscale({ status: null }).cli, fetchImpl, added: () => [] });
  assert.equal(off.unavailable, 'login-tailscale');
});

test('restart only where a supervisor starts the server again, and only the configured server', async () => {
  const never = async () => { throw new Error('not asked'); };
  assert.equal(await detectSupervisor({ platform: 'darwin', env: { XPC_SERVICE_NAME: 'com.claude.naru' }, port: 3001, configuredPort: 3001, windowsTaskRunning: never }), 'launchd');
  assert.equal(await detectSupervisor({ platform: 'darwin', env: { NARU_SUPERVISOR: 'launchd' }, port: 3001, configuredPort: 3001, windowsTaskRunning: never }), 'launchd');
  // a test server started from a supervised session inherits the variables but runs on another port
  assert.equal(await detectSupervisor({ platform: 'darwin', env: { XPC_SERVICE_NAME: 'com.claude.naru', NARU_SUPERVISOR: 'launchd' }, port: 3098, configuredPort: 3001, windowsTaskRunning: never }), null);
  assert.equal(await detectSupervisor({ platform: 'darwin', env: {}, port: 3001, configuredPort: 3001, windowsTaskRunning: never }), null);
  assert.equal(await detectSupervisor({ platform: 'win32', env: { NARU_SUPERVISOR: 'windows-task' }, port: 3001, configuredPort: 3001, windowsTaskRunning: never }), 'windows-task');
  assert.equal(await detectSupervisor({ platform: 'win32', env: {}, port: 3001, configuredPort: 3001, windowsTaskRunning: async () => true }), 'windows-task');
  assert.equal(await detectSupervisor({ platform: 'win32', env: {}, port: 3001, configuredPort: 3001, windowsTaskRunning: async () => false }), null);
  assert.equal(await detectSupervisor({ platform: 'linux', env: { NARU_SUPERVISOR: 'systemd' }, port: 3002, configuredPort: 3002, windowsTaskRunning: never }), 'systemd');
  assert.equal(await detectSupervisor({ platform: 'linux', env: { INVOCATION_ID: '6f28b75b' }, port: 3002, configuredPort: 3002, windowsTaskRunning: never }), 'systemd');
  assert.equal(await detectSupervisor({ platform: 'linux', env: { INVOCATION_ID: '6f28b75b' }, port: 3098, configuredPort: 3002, windowsTaskRunning: never }), null);
  assert.equal(await detectSupervisor({ platform: 'linux', env: {}, port: 3002, configuredPort: 3002, windowsTaskRunning: never }), null);
});

test('.env edits keep everything else', () => {
  assert.equal(setEnvKeys('A=1\nB=2\n', { B: '3' }), 'A=1\nB=3\n');
  assert.equal(setEnvKeys('A=1\nB=2\nB=old\n', { B: '3' }), 'A=1\nB=3\n');
  assert.equal(setEnvKeys('A=1', { C: '3' }), 'A=1\nC=3\n');
  assert.equal(setEnvKeys('', { C: '3' }), 'C=3\n');
  assert.equal(setEnvKeys('# B=commented\nB=2\n', { B: '2' }), '# B=commented\nB=2\n');
});

test('the runner: hands back a waiting command\'s link early, and reports a missing binary', async () => {
  const waiting = await runCommand(process.execPath, ['-e', 'console.log("To enable, visit: https://login.tailscale.com/f/serve?node=x"); setTimeout(() => {}, 30000)'], {
    resolveWhen: (output) => /login\.tailscale\.com/.test(output),
    keepAliveMs: 200,
  });
  assert.equal(waiting.early, true);
  assert.match(waiting.stdout, /f\/serve\?node=x/);
  const done = await runCommand(process.execPath, ['-e', 'process.stdout.write("ok"); process.exit(3)']);
  assert.deepEqual([done.code, done.stdout], [3, 'ok']);
  const missing = await runCommand(path.join(os.tmpdir(), 'naru-no-such-tailscale'), ['status']);
  assert.equal(missing.error?.code, 'ENOENT');
});
