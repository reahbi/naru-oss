'use strict';
// Knob 4 (system volume) and knob 1's turn (deck brightness through DeckBridge), with fakes.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createVolume, STEP, SEND_MS } = require('../plugin/com.naru.deck.sdPlugin/bin/volume');
const { createBrightness } = require('../plugin/com.naru.deck.sdPlugin/bin/bright');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('volume (Windows): one long-lived helper; a fast spin is one write; answers update the level', async () => {
  const spawned = [];
  const run = (cmd, args) => {
    const child = new EventEmitter();
    child.exitCode = null;
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    child.stdin = { write: (line) => { child.lines.push(line.trim()); const m = /^set (\d+)/.exec(line); child.stdout.emit('data', `vol ${m ? m[1] : 40} 0\n`); }, end() {} };
    child.lines = [];
    child.kill = () => {};
    spawned.push({ cmd, args, child });
    return child;
  };
  const changes = [];
  const v = createVolume({ platform: 'win32', run, onChange: (s) => changes.push(s) });
  v.refresh();
  assert.deepEqual(v.state, { level: 40, muted: false });
  assert.match(spawned[0].args.join(' '), /volume\.ps1/);
  assert.equal(v.turn(1), 40 + STEP);
  assert.equal(v.turn(3), 40 + STEP * 4, 'ticks add up before the write');
  await wait(SEND_MS + 30);
  assert.equal(spawned.length, 1, 'the same helper process');
  assert.deepEqual(spawned[0].child.lines, ['get', `set ${40 + STEP * 4}`]);
  assert.equal(v.state.level, 48);
  assert.equal(v.turn(-100), 0, 'clamped at 0');
});

test('volume (macOS): osascript sets and reads back', async () => {
  const calls = [];
  const exec = (cmd, args, cb) => { calls.push(args[1]); cb(null, '30 false\n'); };
  const v = createVolume({ platform: 'darwin', exec });
  v.refresh();
  assert.deepEqual(v.state, { level: 30, muted: false });
  v.toggleMute();
  assert.match(calls[1], /output muted not/);
});

test('brightness: found on DeckBridge, turned in steps of 5, sent once per spin', async () => {
  const sent = [];
  const request = async (port, method, path, body) => {
    if (port !== 39861) throw new Error('refused');
    if (method === 'GET') return { status: 200, json: { brightness: 60 } };
    sent.push(body.level);
    return { status: 200, json: { ok: true } };
  };
  const b = createBrightness({ request });
  await b.refresh();
  assert.equal(b.level, 60);
  assert.equal(b.turn(1), 65);
  assert.equal(b.turn(-3), 50);
  await wait(150);
  assert.deepEqual(sent, [50]);
  assert.equal(b.level, 50);
});
