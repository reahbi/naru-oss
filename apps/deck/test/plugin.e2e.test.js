'use strict';
// The real bin/plugin.js between a fake Elgato app and a fake naru deck link: it registers,
// draws 8 keys and 4 strip slices, and two presses on one key ask naru to open that session.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { WebSocketServer } = require('ws');
const { row } = require('./fixtures');

const listen = (wss) => new Promise((resolve) => wss.on('listening', () => resolve(wss.address().port)));
const until = async (check, ms = 5000) => {
  const end = Date.now() + ms;
  while (!check()) { if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 25)); }
};

test('plugin: registers, draws keys and strip from naru rows, opens on the second press', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-deck-e2e-'));
  const elgato = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  const naru = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  const [elgatoPort, naruPort] = await Promise.all([listen(elgato), listen(naru)]);
  fs.writeFileSync(path.join(dir, 'deck.json'), JSON.stringify({ port: naruPort, token: 'tok' }));

  const fromPlugin = [];
  let pluginSocket;
  elgato.on('connection', (ws) => { pluginSocket = ws; ws.on('message', (raw) => fromPlugin.push(JSON.parse(String(raw)))); });
  const toNaru = [];
  let naruSocket;
  let naruUrl;
  naru.on('connection', (ws, request) => { naruSocket = ws; naruUrl = request.url; ws.on('message', (raw) => toNaru.push(JSON.parse(String(raw)))); });

  const child = spawn(process.execPath, [path.join(__dirname, '..', 'plugin', 'com.naru.deck.sdPlugin', 'bin', 'plugin.js'), '-port', String(elgatoPort), '-pluginUUID', 'PUUID', '-registerEvent', 'registerPlugin', '-info', '{}'], {
    env: { ...process.env, NARU_DECK_FILE: path.join(dir, 'deck.json') }, stdio: 'ignore',
  });
  try {
    await until(() => fromPlugin.some((m) => m.event === 'registerPlugin' && m.uuid === 'PUUID'));
    const send = (m) => pluginSocket.send(JSON.stringify(m));
    for (let i = 0; i < 8; i++) send({ event: 'willAppear', action: 'com.naru.deck.seat', context: `k${i}`, payload: { controller: 'Keypad', coordinates: { column: i % 4, row: Math.floor(i / 4) } } });
    for (let c = 0; c < 4; c++) send({ event: 'willAppear', action: 'com.naru.deck.strip', context: `d${c}`, payload: { controller: 'Encoder', coordinates: { column: c, row: 0 } } });

    await until(() => naruSocket);
    assert.equal(naruUrl, '/deck?token=tok', 'connects with the token from deck.json');
    const now = Date.now();
    const fresh = (id, state, m, extra) => ({ ...row(id, state, 0, extra), since: new Date(now - m * 60_000).toISOString() });
    naruSocket.send(JSON.stringify({ type: 'state', online: true, settings: { style: 'sumuk', ground: 'hanji', nightInk: false }, sessions: [fresh('a', 'wait', 3, { waitingFor: '어느 쪽으로 할까요?' }), fresh('b', 'run', 1)] }));

    await until(() => new Set(fromPlugin.filter((m) => m.event === 'setImage').map((m) => m.context)).size === 8);
    await until(() => new Set(fromPlugin.filter((m) => m.event === 'setFeedback').map((m) => m.context)).size === 4);
    const key0 = fromPlugin.filter((m) => m.event === 'setImage' && m.context === 'k0').pop();
    assert.match(decodeURIComponent(key0.payload.image), /세션 a/, 'the most urgent session (asking) sits on the first key');

    send({ event: 'keyDown', context: 'k0', payload: { coordinates: { column: 0, row: 0 } } });
    await until(() => fromPlugin.some((m) => m.event === 'setFeedback' && /어느 쪽으로/.test(decodeURIComponent(m.payload.canvas))));
    send({ event: 'keyDown', context: 'k0', payload: { coordinates: { column: 0, row: 0 } } });
    await until(() => toNaru.some((m) => m.type === 'open'));
    assert.deepEqual(toNaru.find((m) => m.type === 'open'), { type: 'open', computerId: 'c-mac', sessionId: 'a' });

    // An "open or bring forward" key keeps the user's own image: the plugin never draws on it.
    send({ event: 'willAppear', action: 'com.naru.deck.app', context: 'edge', payload: { controller: 'Keypad', coordinates: { column: 0, row: 0 }, settings: { path: '"C:\\x\\msedge.exe"' } } });
    // Window keys: black while the program is not running, the icon and name while it is (this test's own node runs).
    send({ event: 'willAppear', action: 'com.naru.deck.window', context: 'w-off', payload: { controller: 'Keypad', coordinates: { column: 0, row: 1 }, settings: { process: 'naru-no-such-program', label: '없음' } } });
    send({ event: 'willAppear', action: 'com.naru.deck.window', context: 'w-on', payload: { controller: 'Keypad', coordinates: { column: 1, row: 1 }, settings: { process: path.basename(process.execPath), label: '업무창' } } });
    await until(() => fromPlugin.some((m) => m.event === 'setImage' && m.context === 'w-on' && /업무창/.test(decodeURIComponent(m.payload.image))));
    assert.ok(fromPlugin.filter((m) => m.context === 'w-off').every((m) => !/없음/.test(decodeURIComponent(m.payload.image))), 'a program that does not run leaves the key black');
    assert.ok(fromPlugin.some((m) => m.context === 'w-off'), 'the black key is drawn (it covers what Elgato showed)');

    // The "naru" key on the user's own screen goes to the plugin's naru profile; the left knob goes back.
    send({ event: 'willAppear', action: 'com.naru.deck.home', context: 'home', device: 'DEV1', payload: { controller: 'Keypad', coordinates: { column: 3, row: 0 } } });
    await until(() => fromPlugin.some((m) => m.event === 'setImage' && m.context === 'home'));
    assert.match(decodeURIComponent(fromPlugin.filter((m) => m.context === 'home').pop().payload.image), /나루<\/text>.*#a8392b.*>1<\/text>/s, 'the name, and a seal with the one waiting');
    send({ event: 'keyDown', action: 'com.naru.deck.home', context: 'home', device: 'DEV1', payload: { coordinates: { column: 3, row: 0 } } });
    await until(() => fromPlugin.some((m) => m.event === 'switchToProfile'));
    assert.deepEqual(fromPlugin.find((m) => m.event === 'switchToProfile'), { event: 'switchToProfile', context: 'PUUID', device: 'DEV1', payload: { profile: 'profiles/naru', page: 0 } });
    // Ten-key deck: the right column's top key shows what waits, and a press shows the most urgent session.
    send({ event: 'willAppear', action: 'com.naru.deck.sidetop', context: 'st', device: 'DEV1', payload: { controller: 'Keypad', coordinates: { column: 4, row: 0 } } });
    await until(() => fromPlugin.some((m) => m.event === 'setImage' && m.context === 'st' && /작업 중<\/text>.*>1<\/text>.*볼 것<\/text>.*>1<\/text>/s.test(decodeURIComponent(m.payload.image))));
    send({ event: 'keyDown', action: 'com.naru.deck.sidetop', context: 'st', device: 'DEV1', payload: { coordinates: { column: 4, row: 0 } } });
    await until(() => fromPlugin.some((m) => m.event === 'setImage' && m.context === 'st' && /열기/.test(decodeURIComponent(m.payload.image))));
    // The same knobs on both screens. Knob 3 turn picks a session (the strip shows it); a strip tap opens it.
    send({ event: 'dialRotate', action: 'com.naru.deck.strip', context: 'd2', device: 'DEV1', payload: { coordinates: { column: 2, row: 0 }, ticks: 1 } });
    send({ event: 'touchTap', action: 'com.naru.deck.strip', context: 'd1', device: 'DEV1', payload: { coordinates: { column: 1, row: 0 } } });
    await until(() => toNaru.filter((m) => m.type === 'open').length === 2);
    // Knob 4 browses naru: turn = projects (Ctrl + wheel), press = the next latest work (Alt + wheel down).
    send({ event: 'dialRotate', action: 'com.naru.deck.strip', context: 'd3', device: 'DEV1', payload: { coordinates: { column: 3, row: 0 }, ticks: -2 } });
    send({ event: 'dialDown', action: 'com.naru.deck.strip', context: 'd3', device: 'DEV1', payload: { coordinates: { column: 3, row: 0 } } });
    await until(() => toNaru.filter((m) => m.type === 'nav').length === 2);
    assert.deepEqual(toNaru.filter((m) => m.type === 'nav'), [{ type: 'nav', mode: 'project', step: -1 }, { type: 'nav', mode: 'finished', step: 1 }]);
    // Knob 1 press: on the naru screen back to the user's own screen; on the user's own screen to naru.
    send({ event: 'dialDown', action: 'com.naru.deck.strip', context: 'd0', device: 'DEV1', payload: { coordinates: { column: 0, row: 0 } } });
    await until(() => fromPlugin.filter((m) => m.event === 'switchToProfile').length === 2);
    assert.deepEqual(fromPlugin.filter((m) => m.event === 'switchToProfile')[1].payload, {}, 'no profile = back to the previous one');
    send({ event: 'willAppear', action: 'com.naru.deck.strip', context: 'm0', device: 'DEV1', payload: { controller: 'Encoder', coordinates: { column: 0, row: 0 }, settings: { screen: 'main' } } });
    send({ event: 'dialDown', action: 'com.naru.deck.strip', context: 'm0', device: 'DEV1', payload: { coordinates: { column: 0, row: 0 } } });
    await until(() => fromPlugin.filter((m) => m.event === 'switchToProfile').length === 3);
    assert.deepEqual(fromPlugin.filter((m) => m.event === 'switchToProfile')[2].payload, { profile: 'profiles/naru', page: 0 }, 'from the user\'s own screen to naru');
    send({ event: 'willAppear', action: 'com.naru.deck.desktop', context: 'desk', payload: { controller: 'Keypad', coordinates: { column: 2, row: 0 } } });
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(!fromPlugin.some((m) => m.context === 'edge'), 'nothing drawn on the open-or-front key');
    assert.ok(!fromPlugin.some((m) => m.context === 'desk'), 'nothing drawn on the desktop key (not a session key)');
  } finally {
    child.kill();
    elgato.close();
    naru.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
