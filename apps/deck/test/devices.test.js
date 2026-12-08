'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const {
  catalog,
  deviceById,
  resolveDeviceGeometry,
  profileForDevice,
  isOpenDeckHost,
  seatIndexMap,
} = require('../plugin/com.naru.deck.sdPlugin/bin/devices');
const { assignSeats, rank } = require('../plugin/com.naru.deck.sdPlugin/bin/seats');
const { DeckModel } = require('../plugin/com.naru.deck.sdPlugin/bin/model');
const { createDrawScheduler } = require('../plugin/com.naru.deck.sdPlugin/bin/scheduler');
const { T0, row } = require('./fixtures');

test('device catalog: covers Tier 1, Tier 2, Tier 3 models with valid geometry', () => {
  const list = catalog();
  assert.ok(list.length >= 12);
  assert.equal(deviceById('mirabox-n4pro').tier, 1);
  assert.equal(deviceById('elgato-mk2').tier, 2);
  assert.equal(deviceById('elgato-mini').density, 'compact');
  assert.equal(deviceById('elgato-neo').strip.kind, 'infobar');
  assert.equal(deviceById('ulanzi-d200').tier, 3);
  assert.equal(deviceById('ulanzi-d200').transport, 'page-batch');
});

test('resolveDeviceGeometry: matches Elgato DeviceType, Mirabox 5x2 vs Plus 4x2, and unknown fallback', () => {
  assert.equal(resolveDeviceGeometry({ type: 7, size: { columns: 5, rows: 2 } }).id, 'mirabox-n4pro');
  assert.equal(resolveDeviceGeometry({ type: 7, size: { columns: 4, rows: 2 } }).id, 'elgato-plus');
  assert.equal(resolveDeviceGeometry({ type: 0, size: { columns: 5, rows: 3 } }).id, 'elgato-mk2');
  assert.equal(resolveDeviceGeometry({ type: 1, size: { columns: 3, rows: 2 } }).id, 'elgato-mini');
  assert.equal(resolveDeviceGeometry({ type: 2, size: { columns: 8, rows: 4 } }).id, 'elgato-xl');
  assert.equal(resolveDeviceGeometry({ type: 9, size: { columns: 4, rows: 2 } }).id, 'elgato-neo');
  assert.equal(resolveDeviceGeometry({ name: 'Mirabox N4 Pro E', size: { columns: 5, rows: 2 } }).id, 'mirabox-n4pro');
  assert.equal(resolveDeviceGeometry({ name: 'Ulanzi D200X', size: { columns: 5, rows: 3 } }).id, 'ulanzi-d200x');

  const unknown = resolveDeviceGeometry({ name: 'Custom 6x3 Deck', size: { columns: 6, rows: 3 } });
  assert.equal(unknown.id, 'generic-6x3');
  assert.equal(unknown.grid.cols, 6);
  assert.equal(unknown.grid.rows, 3);
  assert.equal(unknown.defaultSummaryMode, 'virtual-strip');
});

test('profileForDevice and isOpenDeckHost: maps all 5 bundled profiles and detects OpenDeck', () => {
  assert.equal(profileForDevice(deviceById('mirabox-n4pro')), 'profiles/naru');
  assert.equal(profileForDevice(deviceById('elgato-plus')), 'profiles/naru');
  assert.equal(profileForDevice(deviceById('elgato-mk2')), 'profiles/naru-mk2');
  assert.equal(profileForDevice(deviceById('elgato-mini')), 'profiles/naru-mini');
  assert.equal(profileForDevice(deviceById('elgato-xl')), 'profiles/naru-xl');
  assert.equal(profileForDevice(deviceById('elgato-neo')), 'profiles/naru-neo');

  assert.equal(isOpenDeckHost('com.naru.deck.sdPlugin', {}), true);
  assert.equal(isOpenDeckHost('PUUID', { application: { name: 'OpenDeck' } }), true);
  assert.equal(isOpenDeckHost('PUUID', { application: { name: 'Stream Deck' } }), false);
});

test('seatIndexMap: row-major ordering without column-count collisions on 3x2, 4x2, 5x3, 8x4', () => {
  // 5x3 MK.2: (4,0) and (0,1) would both be index 4 under the old `row * 4 + col` formula.
  const coords = new Map();
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 5; c++) {
      if ((c === 4 && r === 0) || (c === 4 && r === 1)) continue; // back & usage keys
      coords.set(`k_${c}_${r}`, { col: c, row: r });
    }
  }
  const map = seatIndexMap(coords);
  assert.equal(map.size, 13);
  assert.equal(map.get('k_0_0'), 0);
  assert.equal(map.get('k_3_0'), 3);
  assert.equal(map.get('k_0_1'), 4);
  assert.equal(map.get('k_3_1'), 7);
  assert.equal(map.get('k_0_2'), 8);
  assert.equal(map.get('k_4_2'), 12);
  assert.equal(new Set(map.values()).size, 13, 'every coordinate gets a unique seat index');
});

test('variable-grid assignSeats & DeckModel: 5-key Mini, 13-key MK.2, 29-key XL, page-batch flow suppression', () => {
  const many = rank(Array.from({ length: 16 }, (_, i) => row(`s${i}`, 'run', i)));

  // 5-key Mini: 4 sessions + "+12" on slot 4
  const mini = assignSeats([], many, { keys: 5 });
  assert.equal(mini.seats.length, 5);
  assert.equal(mini.seats.filter(Boolean).length, 4);
  assert.equal(mini.more, 12);
  assert.equal(mini.pages, 4);

  // 13-key MK.2: 12 sessions + "+4" on slot 12
  const mk2 = assignSeats([], many, { keys: 13 });
  assert.equal(mk2.seats.length, 13);
  assert.equal(mk2.seats.filter(Boolean).length, 12);
  assert.equal(mk2.more, 4);

  // 29-key XL: all 16 fit with no overflow
  const xl = assignSeats([], many, { keys: 29 });
  assert.equal(xl.seats.length, 29);
  assert.equal(xl.more, 0);
  assert.equal(xl.pages, 1);

  // DeckModel dynamic seatCount + paging on 5 keys
  let now = T0;
  const m = new DeckModel({ now: () => now, seatCount: 5 });
  m.update({ sessions: many.slice(0, 6), settings: {}, online: true });
  assert.equal(m.view().keys.length, 5);
  assert.equal(m.view().keys[4].more, 2);
  m.keyDown(4); // press "+2"
  assert.equal(m.seatPage, 1);
  assert.equal(m.view().keys.filter((k) => k.row).length, 2);

  // Dynamic resize to 13 seats clears overflow immediately
  m.setSeatCount(13);
  assert.equal(m.view().keys.length, 13);
  assert.equal(m.more, 0);

  // page-batch device suppresses title scrolling animation
  const batchModel = new DeckModel({ now: () => now, allowFlow: false, linesOf: () => 5 });
  batchModel.update({ sessions: [row('long', 'run', 1)], settings: {}, online: true });
  now += 5000;
  batchModel.tick();
  assert.equal(batchModel.view().keys[0].titleOffset, 0, 'page-batch devices do not scroll titles');
});

test('draw scheduler: per-key flushes immediately; page-batch debounces rapid updates', () => {
  const timers = new Map();
  let nextId = 1;
  const sched = createDrawScheduler({
    batchMs: 60,
    setTimer: (fn) => { const id = nextId++; timers.set(id, fn); return id; },
    clearTimer: (id) => { timers.delete(id); },
  });

  let immediateCount = 0;
  sched.schedule('n4', 'per-key', () => { immediateCount++; });
  assert.equal(immediateCount, 1);
  assert.equal(sched.pendingCount(), 0);

  let batchCount = 0;
  sched.schedule('d200', 'page-batch', () => { batchCount++; });
  sched.schedule('d200', 'page-batch', () => { batchCount++; });
  sched.schedule('d200', 'page-batch', () => { batchCount++; });
  assert.equal(batchCount, 0, 'coalesced until debounce expires');
  assert.equal(sched.pendingCount(), 1);
  for (const fn of [...timers.values()]) fn();
  assert.equal(batchCount, 1, 'flushed exactly once after 3 rapid updates');
  assert.equal(sched.pendingCount(), 0);
});

test('bundled .streamDeckProfile zips: all 5 exist, valid JSON, unique UUIDs, expected actions', () => {
  const pluginDir = path.join(__dirname, '..', 'plugin', 'com.naru.deck.sdPlugin');
  const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'manifest.json'), 'utf8'));
  const expected = [
    { name: 'profiles/naru', deviceType: 7, seats: 8, backs: 0, encoders: 4, neo: 0 },
    { name: 'profiles/naru-mk2', deviceType: 0, seats: 13, backs: 1, encoders: 0, neo: 0 },
    { name: 'profiles/naru-mini', deviceType: 1, seats: 5, backs: 1, encoders: 0, neo: 0 },
    { name: 'profiles/naru-xl', deviceType: 2, seats: 29, backs: 1, encoders: 0, neo: 0 },
    { name: 'profiles/naru-neo', deviceType: 9, seats: 7, backs: 1, encoders: 0, neo: 1 },
  ];

  const outerUuids = new Set();
  for (const spec of expected) {
    assert.ok(
      manifest.Profiles.some((p) => p.Name === spec.name && p.DeviceType === spec.deviceType),
      `manifest registers ${spec.name} for DeviceType ${spec.deviceType}`
    );
    const zipPath = path.join(pluginDir, `${spec.name}.streamDeckProfile`);
    assert.ok(fs.existsSync(zipPath), `${zipPath} exists`);
    const inspect = JSON.parse(execFileSync('python3', ['-c', `
import json, sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
    names = z.namelist()
    top_name = [n for n in names if n.count('/') == 1 and n.endswith('manifest.json')][0]
    outer = top_name.split('/')[0]
    top = json.loads(z.read(top_name))
    page_id = top['Pages']['Current'].upper()
    page = json.loads(z.read(f"{outer}/Profiles/{page_id}/manifest.json"))
    print(json.dumps({'outer': outer, 'top': top, 'page': page}))
`, zipPath], { encoding: 'utf8' }));
    assert.ok(!outerUuids.has(inspect.outer), 'every profile has a unique outer UUID');
    outerUuids.add(inspect.outer);

    const controllers = inspect.page.Controllers || [];
    const keypad = controllers.find((c) => c.Type === 'Keypad')?.Actions || {};
    const encoder = controllers.find((c) => c.Type === 'Encoder')?.Actions || {};
    const neo = controllers.find((c) => c.Type === 'Neo')?.Actions || {};
    const actions = Object.values(keypad);
    assert.equal(actions.filter((a) => a.UUID === 'com.naru.deck.seat').length, spec.seats, `${spec.name} seat count`);
    assert.equal(actions.filter((a) => a.UUID === 'com.naru.deck.back').length, spec.backs, `${spec.name} back key count`);
    assert.equal(Object.keys(encoder).length, spec.encoders, `${spec.name} encoder count`);
    assert.equal(Object.keys(neo).length, spec.neo, `${spec.name} Neo controller count`);
  }
});
