import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import WebSocket from 'ws';

// naru (M15, specs/deck.md §4, §9): the desktop app's deck link (electron/naru/deck.js),
// run without Electron: fake hub, fake DeckBridge, a real WebSocket client as the plugin.

const fetchJson = async (url: string, { timeoutMs = 2000, headers, method, body }: { timeoutMs?: number; headers?: Record<string, string>; method?: string; body?: string } = {}) => {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers, method, body });
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
};

async function serve(handler: http.RequestListener) {
  const server = http.createServer(handler).listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

test('the plugin gets every computer\'s rows with seals, opens on the right computer, and the side keys are pushed', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'naru-decklink-'));
  const pushes: Array<{ channel: string; body: any }> = [];
  const flowPuts: any[] = [];
  const settingsPuts: any[] = [];
  const deletes: string[] = [];
  let deckSeenHeader: string | undefined;
  let deckbridgeSettings: any = { devices: [{ deviceKey: 'usb:1', extraKeys: { 15: { widget: 'clock' } } }] };
  const hub = await serve((request, response) => {
    response.setHeader('content-type', 'application/json');
    if (request.url === '/api/deck/sessions') {
      response.end(JSON.stringify({ sessions: [
        { sessionId: 's-hub', state: 'new', title: '허브 일' },
        { sessionId: 's-d3', state: 'wait', title: 'd3 일', computerId: 'c-d3', computerName: 'DESKTOP-ABC1234' },
      ] }));
    } else if (request.url === '/api/deck/settings' && request.method === 'PUT') {
      let raw = '';
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => { settingsPuts.push(JSON.parse(raw)); response.end(JSON.stringify({ sideBottom: 'usage', finishSummary: false, ...JSON.parse(raw) })); });
    } else if (request.method === 'DELETE' && request.url?.startsWith('/api/providers/sessions/')) {
      deletes.push(request.url);
      response.end('{"success":true}');
    } else if (request.url === '/api/deck/settings') {
      deckSeenHeader = request.headers['x-naru-deck'] as string | undefined;
      response.end(JSON.stringify({ sideBottom: 'usage', finishSummary: false }));
    } else if (request.url === '/api/flow/settings' && request.method === 'PUT') {
      let raw = '';
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => { flowPuts.push(JSON.parse(raw)); response.end('{}'); });
    } else if (request.url === '/api/flow/settings') {
      response.end(JSON.stringify({ enabled: true, onFinish: true }));
    } else if (request.url === '/api/plan-usage/overview') {
      response.end(JSON.stringify({ providers: [
        { provider: 'claude', displayName: 'Claude', installed: true, authenticated: true, usage: { fiveHour: { usedPct: 38 }, weekly: { usedPct: 68 }, models: [], fetchedAt: '2026-11-15T11:00:00Z' } },
        { provider: 'gemini', displayName: 'Gemini', installed: true, authenticated: false, usage: null },
      ] }));
    } else {
      response.statusCode = 404; response.end('{}');
    }
  });
  const deckbridge = await serve((request, response) => {
    let raw = '';
    request.on('data', (chunk) => { raw += chunk; });
    request.on('end', () => {
      response.setHeader('content-type', 'application/json');
      if (request.url === '/api/push-tokens' && request.method === 'POST') { response.statusCode = 201; response.end(JSON.stringify({ id: 't1', token: 'dbp_test' })); return; }
      if (request.url === '/api/settings' && request.method === 'GET') { response.end(JSON.stringify(deckbridgeSettings)); return; }
      if (request.url === '/api/settings' && request.method === 'POST') { deckbridgeSettings = JSON.parse(raw); response.end('{"ok":true}'); return; }
      if (request.url?.startsWith('/api/push/')) {
        assert.equal(request.headers.authorization, 'Bearer dbp_test');
        pushes.push({ channel: request.url.slice('/api/push/'.length), body: JSON.parse(raw) });
        response.end('{"ok":true}');
        return;
      }
      response.statusCode = 404; response.end('{}');
    });
  });
  process.env.NARU_DECK_PORT = '0';
  process.env.NARU_DECKBRIDGE_URL = deckbridge.url;
  const { DeckLink } = await import('../../../../electron/naru/deck.js');
  const opened: Array<[string, string]> = [];
  const navs: Array<[string, number]> = [];
  const hubHost = { id: 'h-mac', computerId: 'c-mac', name: 'Alex-MacStudio', url: hub.url, localMode: true };
  const link = new DeckLink({
    userData: dir,
    hosts: () => [hubHost, { id: 'local', computerId: 'c-d3', name: 'DESKTOP-ABC1234', url: hub.url, localMode: true }],
    hubHost: () => hubHost,
    localHost: () => hubHost,
    getToken: async () => null,
    fetchJson,
    sealFor: (name: string) => ({ 'DESKTOP-ABC1234': '집', 'Alex-MacStudio': '맥' } as Record<string, string>)[name],
    onOpen: (hostId: string, sessionId: string) => opened.push([hostId, sessionId]),
    onNav: (mode: string, step: number) => navs.push([mode, step]),
  });
  try {
    await link.start();
    const { port, token } = JSON.parse(await readFile(path.join(dir, 'deck.json'), 'utf8'));
    assert.ok(port > 0 && token.length > 20, 'the handshake file names the port and a token');
    const refused = new WebSocket(`ws://127.0.0.1:${port}/deck?token=wrong`);
    await once(refused, 'error');

    const plugin = new WebSocket(`ws://127.0.0.1:${port}/deck?token=${token}`);
    const messages: any[] = [];
    plugin.on('message', (raw) => messages.push(JSON.parse(String(raw))));
    await once(plugin, 'open');
    const until = async (check: () => boolean) => { for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 30)); assert.ok(check()); };
    await until(() => messages.some((m) => m.type === 'state' && m.online));
    const state = messages.filter((m) => m.type === 'state' && m.online).pop();
    assert.deepEqual(state.usages.map((u: any) => u.provider), ['claude'], 'only AIs signed in with a reading (§20.2)');
    assert.equal(state.usage.weekly.usedPct, 68, 'Claude alone still goes out for an older plugin');
    assert.deepEqual(state.sessions.map((row: any) => [row.sessionId, row.computerId, row.seal]), [['s-hub', 'c-mac', '맥'], ['s-d3', 'c-d3', '집']], 'hub rows take the hub computer');

    plugin.send(JSON.stringify({ type: 'open', computerId: 'c-d3', sessionId: 's-d3' }));
    plugin.send(JSON.stringify({ type: 'open', computerId: null, sessionId: 's-hub' }));
    await until(() => opened.length === 2);
    assert.deepEqual(opened, [['local', 's-d3'], ['h-mac', 's-hub']]);

    plugin.send(JSON.stringify({ type: 'nav', mode: 'project', step: 3 }));
    plugin.send(JSON.stringify({ type: 'nav', mode: 'bogus', step: 1 }));
    await until(() => navs.length === 1);
    assert.deepEqual(navs, [['project', 1]], 'the right knob browses naru; unknown modes are ignored');
    await fetch(`http://127.0.0.1:${port}/next`, { method: 'POST' });
    await until(() => messages.some((m) => m.type === 'side' && m.key === 'top'));
    await fetch(`http://127.0.0.1:${port}/side/bottom`, { method: 'POST' });
    await until(() => messages.some((m) => m.type === 'side' && m.key === 'bottom'));

    await until(() => pushes.length >= 2);
    assert.deepEqual(pushes.find((p) => p.channel === 'naru-next')?.body.text, 'ASK 1\nNEW 1');
    assert.equal(pushes.find((p) => p.channel === 'naru-usage')?.body.text, 'LEFT\n5H 62%\nWK 32%');
    assert.ok(pushes.find((p) => p.channel === 'naru-next')?.body.background, 'the side keys carry the deck look\'s colours');
    assert.equal(deckbridgeSettings.devices[0].extraKeys[15].param, 'naru-next', 'the top side key is bound to naru');
    assert.match(deckbridgeSettings.devices[0].extraKeys[15].pressCommand, /\/next$/);
    // §7: the deck's "끝나면 바로 요약" is copied into every computer's summarizer (two hosts here).
    await until(() => flowPuts.length === 2);
    assert.deepEqual(flowPuts, [{ onFinish: false }, { onFinish: false }]);
    assert.equal(deckSeenHeader, '1', 'the settings read tells the server a deck is connected');

    // A picked key turns the side keys into HIDE / ARCHIVE; hide = deck settings, archive = naru's archive.
    await until(() => deckbridgeSettings.devices[0].extraKeys[10]?.pressCommand?.endsWith('/side/bottom'));
    plugin.send(JSON.stringify({ type: 'select', computerId: 'c-d3', sessionId: 's-d3', fromSide: false }));
    await until(() => pushes.some((p) => p.body.text === 'HIDE') && pushes.some((p) => p.body.text === 'ARCHIVE'));
    plugin.send(JSON.stringify({ type: 'hide', computerId: 'c-d3', sessionId: 's-d3' }));
    await until(() => settingsPuts.some((p) => p.hidden?.some((h: any) => h.key === 'c-d3/s-d3')));
    plugin.send(JSON.stringify({ type: 'archive', computerId: 'c-d3', sessionId: 's-d3' }));
    await until(() => deletes.includes('/api/providers/sessions/s-d3'));
    plugin.close();
  } finally {
    link.stop();
    hub.server.close();
    deckbridge.server.close();
    delete process.env.NARU_DECK_PORT;
    delete process.env.NARU_DECKBRIDGE_URL;
    await rm(dir, { recursive: true, force: true });
  }
});

test('plan usage: the newer reading, with the per-model windows (Fable) from whichever has them', async () => {
  const { pickUsage } = await import('../../../../electron/naru/deck.js');
  const hub = { weekly: { usedPct: 13 }, models: [], fetchedAt: '2026-11-15T11:05:00Z' };
  const local = { weekly: { usedPct: 12 }, models: [{ name: 'Fable', usedPct: 0 }], fetchedAt: '2026-11-15T10:30:00Z' };
  assert.deepEqual(pickUsage(hub, local), { ...hub, models: local.models });
  assert.equal(pickUsage(null, local), local);
  assert.equal(pickUsage(hub, null), hub);
});

test('plan usage per AI (§20.2): signed-in ones with a reading, Claude · Gemini · Codex, the newer reading of each', async () => {
  const { pickUsages } = await import('../../../../electron/naru/deck.js');
  const w = (pct: number, at: string) => ({ weekly: { usedPct: pct }, models: [], fetchedAt: at });
  const hub = { providers: [
    { provider: 'codex', displayName: 'Codex', installed: true, authenticated: true, planLabel: 'Free', usage: w(100, '2026-12-05T00:00:00Z') },
    { provider: 'claude', displayName: 'Claude', installed: true, authenticated: true, usage: w(21, '2026-12-07T04:00:00Z') },
    { provider: 'gemini', displayName: 'Gemini', installed: true, authenticated: false, usage: w(5, '2026-12-07T04:00:00Z') },
  ] };
  const local = { providers: [
    { provider: 'claude', displayName: 'Claude', installed: true, authenticated: true, usage: w(22, '2026-12-07T04:30:00Z') },
    { provider: 'gemini', displayName: 'Gemini', installed: true, authenticated: true, planLabel: 'AI Ultra', usage: w(20, '2026-12-07T04:10:00Z') },
  ] };
  const got = pickUsages(hub, local);
  assert.deepEqual(got.map((u: any) => u.provider), ['claude', 'gemini', 'codex']);
  assert.equal(got[0].usage.weekly.usedPct, 22, 'the newer Claude reading');
  assert.equal(got[1].plan, 'AI Ultra', 'Gemini signed in on this computer only');
  assert.equal(got[2].plan, 'Free');
  assert.deepEqual(pickUsages(null, undefined), []);
});

test('side keys follow the deck look: hanji by day, ink at night or on the ink ground, dark for plain', async () => {
  const { sideTheme } = await import('../../../../electron/naru/deck.js');
  assert.equal(sideTheme({ style: 'sumuk', ground: 'hanji' }, 12).name, 'hanji');
  assert.equal(sideTheme({ style: 'sumuk', ground: 'hanji' }, 23).name, 'ink', 'night');
  assert.equal(sideTheme({ style: 'sumuk', ground: 'hanji', nightInk: false }, 23).name, 'hanji');
  assert.equal(sideTheme({ style: 'sumuk', ground: 'ink' }, 12).name, 'ink');
  assert.equal(sideTheme({ style: 'plain' }, 12).name, 'plain');
  assert.deepEqual(sideTheme({ style: 'sumuk', ground: 'hanji' }, 12).archive, ['#a8392b', '#f6e7d8'], 'ARCHIVE is the red seal');
  const theme = { id: 'warm', sumuk: false, first: 'light', light: { bg: '#f7f3ec', fg: '#211d18', dim: '#6a6256', wait: '#7a4e00', new: '#1d6a46', stop: '#8a2f22' }, dark: { bg: '#181512', fg: '#efebe4', dim: '#a39b8f', wait: '#e0b354', new: '#78c9a4', stop: '#d6a497' } };
  assert.deepEqual(sideTheme({ style: 'theme' }, 12, theme).usage, ['#f7f3ec', '#211d18'], 'following a theme: its ground and ink');
  assert.deepEqual(sideTheme({ style: 'theme' }, 2, theme).usage, ['#181512', '#efebe4'], 'its dark side at night');
  assert.equal(sideTheme({ style: 'theme' }, 12, { id: 'sumuk', sumuk: true }).name, 'hanji', '수묵 theme: the hanji side keys');
});

test('two decks share one set of settings on the hub (hidden list, look); this computer\'s copy only when the hub is out of reach', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'naru-decklink-shared-'));
  const hubPuts: any[] = [];
  const localPuts: any[] = [];
  let hubUp = true;
  const settingsServer = (name: string, puts: any[], up: () => boolean) => serve((request, response) => {
    if (!up()) { request.socket.destroy(); return; }
    response.setHeader('content-type', 'application/json');
    if (request.url === '/api/deck/sessions') { response.end(JSON.stringify({ sessions: [{ sessionId: 's1', state: 'new', title: '일' }] })); return; }
    if (request.url === '/api/deck/settings' && request.method === 'PUT') {
      let raw = '';
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => { puts.push(JSON.parse(raw)); response.end(JSON.stringify({ from: name, ...JSON.parse(raw) })); });
      return;
    }
    if (request.url === '/api/deck/settings') { response.end(JSON.stringify({ from: name })); return; }
    response.statusCode = 404; response.end('{}');
  });
  const hub = await settingsServer('hub', hubPuts, () => hubUp);
  const local = await settingsServer('local', localPuts, () => true);
  process.env.NARU_DECK_PORT = '0';
  process.env.NARU_DECKBRIDGE_URL = 'http://127.0.0.1:9';
  const { DeckLink } = await import('../../../../electron/naru/deck.js');
  const hubHost = { id: 'h-mac', computerId: 'c-mac', name: 'mac', url: hub.url, localMode: true };
  const localHost = { id: 'local', computerId: 'c-rm', name: 'RM', url: local.url, localMode: true };
  const link = new DeckLink({ userData: dir, hosts: () => [hubHost, localHost], hubHost: () => hubHost, localHost: () => localHost, getToken: async () => null, fetchJson, sealFor: () => undefined, onOpen: () => undefined, onNav: () => undefined });
  try {
    await link.poll();
    assert.equal((link.last.settings as { from?: string } | null)?.from, 'hub', 'the deck draws with the hub\'s settings');
    await link.hide('c-mac', 's1');
    assert.equal(hubPuts.length, 1, 'hiding is saved on the hub, so the other deck hides it too');
    assert.equal(localPuts.length, 0);
    hubUp = false;
    await link.poll();
    assert.equal((link.last.settings as { from?: string } | null)?.from, 'local', 'hub out of reach: this computer\'s copy');
  } finally {
    link.stop();
    hub.server.close();
    local.server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
