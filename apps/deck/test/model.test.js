'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { DeckModel, SELECT_MS, BANNER_MS, STAY_MS, USAGE_BACK_MS } = require('../plugin/com.naru.deck.sdPlugin/bin/model');
const { T0, row } = require('./fixtures');

function deck(rows) {
  let now = T0;
  const opened = [];
  const model = new DeckModel({ now: () => now, onOpen: (r) => opened.push(r.sessionId) });
  model.update({ sessions: rows, settings: {}, online: true });
  return { model, opened, advance: (ms) => { now += ms; } };
}

test('press once shows the session on the strip; the same key again opens it', () => {
  const { model, opened } = deck([row('a', 'new', 3), row('b', 'run', 1)]);
  const index = model.seats.findIndex((k) => k && k.endsWith('/a'));
  model.keyDown(index);
  assert.equal(model.view().strip.kind, 'detail');
  assert.equal(model.view().strip.row.sessionId, 'a');
  assert.ok(model.view().keys.some((k) => k.dimmed), 'the other keys dim');
  model.keyDown(index);
  assert.deepEqual(opened, ['a']);
  assert.equal(model.view().strip.kind, 'idle');
});

test('a selection holds the seats still and lets go after 15 s', () => {
  const { model, advance } = deck([row('a', 'run', 3)]);
  model.keyDown(0);
  const seats = [...model.seats];
  model.update({ sessions: [row('z', 'wait', 1), row('a', 'run', 3)], online: true });
  assert.deepEqual(model.seats, seats, 'no reseating while selected');
  advance(SELECT_MS + 1);
  assert.equal(model.tick(), true);
  assert.equal(model.view().strip.kind, 'idle');
  assert.ok(model.seats.some((k) => k && k.endsWith('/z')), 'reseated after letting go');
});

test('a finished session: loud for 8 s, then a sheet until seen; rows seen at start are not announced', () => {
  const { model, advance } = deck([row('a', 'run', 3), row('b', 'new', 30)]);
  assert.equal(model.view().strip.kind, 'idle', 'b was already finished when the deck started');
  model.update({ sessions: [row('a', 'new', 0), row('b', 'new', 30)], online: true });
  model.tick();
  assert.equal(model.view().strip.kind, 'banner');
  assert.equal(model.view().strip.row.sessionId, 'a');
  assert.ok(model.view().keys.find((k) => k.row?.sessionId === 'a').fresh, 'the stamp is fresh');
  advance(BANNER_MS + 1);
  model.tick();
  assert.equal(model.view().strip.kind, 'sheet', 'stays as a sheet over the painting');
  advance(10 * 60_000);
  model.tick();
  assert.equal(model.view().strip.kind, 'sheet', 'still there ten minutes later');
  model.dial(2, 'press');
  assert.equal(model.view().strip.kind, 'idle', 'knob 3 press: seen');
});

test('an untouched finished sheet folds into the mark after 30 min; a question keeps its sheet', () => {
  const { model, advance } = deck([row('a', 'run', 3), row('q', 'run', 3)]);
  model.update({ sessions: [row('a', 'new', 0), row('q', 'wait', 0)], online: true });
  model.tick(); advance(BANNER_MS + 1); model.tick(); // a: loud → sheet
  model.tick(); advance(BANNER_MS + 1); model.tick(); // q: loud → sheet
  advance(STAY_MS + 1);
  model.tick();
  const strip = model.view().strip;
  assert.equal(strip.kind, 'sheet');
  assert.equal(strip.row.sessionId, 'q', 'the question stays');
  model.dial(2, 'press');
  assert.deepEqual(model.view().strip.marks, { wait: 1, new: 1 }, 'painting with the mark: one asks, one finished unseen');
  model.dial(2, 'press');
  assert.deepEqual(model.view().strip.marks, { wait: 1, new: 0 }, 'knob 3 again clears the finished mark; the question shows until answered');
  model.update({ sessions: [row('a', 'new', 0), row('q', 'seen', 0)], online: true });
  assert.deepEqual(model.view().strip.marks, { wait: 0, new: 0 });
});

test('strip tap anywhere: a note is picked (its key lights), the next tap opens; plain painting picks the most urgent', () => {
  const { model, opened } = deck([row('a', 'run', 3), row('w', 'wait', 9)]);
  model.update({ sessions: [row('a', 'new', 0), row('w', 'wait', 9)], online: true });
  model.tick();
  assert.equal(model.view().strip.kind, 'banner');
  model.tap(2);
  assert.equal(model.view().strip.kind, 'detail');
  assert.equal(model.view().strip.row.sessionId, 'a');
  assert.ok(model.view().keys.find((k) => k.row?.sessionId === 'a').selected, 'its key is the one lit');
  model.tap(0);
  assert.deepEqual(opened, ['a'], 'second tap, any zone, opens it in naru');
  model.tap(1);
  assert.equal(model.view().strip.row.sessionId, 'w', 'painting: a tap picks what waits');
});

test('knob 3 steps through the sessions and puts the pick away; the strip tap opens; picks let go after 15 s', () => {
  const { model, opened, advance } = deck([row('w', 'wait', 5), row('r', 'run', 1), row('n', 'new', 2)]);
  model.dial(2, 'rotate', 1);
  const first = model.view().strip.row.sessionId;
  model.dial(2, 'rotate', 1);
  const second = model.view().strip.row.sessionId;
  assert.notEqual(first, second);
  model.dial(2, 'rotate', -1);
  assert.equal(model.view().strip.row.sessionId, first, 'turning back returns');
  model.dial(2, 'press');
  assert.equal(model.view().strip.kind, 'idle', 'press: seen, back to the painting');
  model.dial(2, 'rotate', 1);
  model.tap(0);
  assert.deepEqual(opened, [first], 'a strip tap opens the picked one');
  model.dial(1, 'rotate', 1);
  model.dial(3, 'press');
  assert.equal(model.view().strip.kind, 'idle', 'knobs 2 and 4 are the plugin\'s (volume, naru browsing), not the model\'s');
  model.dial(2, 'rotate', 1);
  advance(SELECT_MS + 1);
  model.tick();
  assert.equal(model.view().strip.kind, 'idle');
});

test('the side key shows the most urgent session, then opens it', () => {
  const { model, opened } = deck([row('r', 'run', 1), row('w', 'wait', 5)]);
  model.next();
  assert.equal(model.view().strip.row.sessionId, 'w');
  model.next();
  assert.deepEqual(opened, ['w']);
});

test('offline: keys and strip say naru is off; presses do nothing', () => {
  const { model, opened } = deck([row('a', 'new', 3)]);
  model.update({ online: false });
  assert.equal(model.view().strip.kind, 'offline');
  assert.ok(model.view().keys.every((k) => k.offline));
  model.keyDown(0); model.keyDown(0);
  assert.deepEqual(opened, []);
});

test('picked key + top side key hides it from the deck; it comes back when it does something new', () => {
  const calls = [];
  let now = T0;
  const m = new DeckModel({ now: () => now, onHide: (r) => calls.push(['hide', r.sessionId]), onSelect: (r) => calls.push(['select', r?.sessionId ?? null]) });
  m.update({ sessions: [row('a', 'wait', 30), row('b', 'run', 1)], settings: {}, online: true });
  m.keyDown(m.seats.findIndex((k) => k?.endsWith('/a')));
  m.side('top');
  assert.deepEqual(calls, [['select', 'a'], ['hide', 'a'], ['select', null]]);
  assert.ok(!m.seats.some((k) => k?.endsWith('/a')), 'off the keys at once');
  // naru saved it: still hidden after the local 30 s.
  now += 60_000;
  m.update({ sessions: [row('a', 'wait', 31), row('b', 'run', 1)], settings: { hidden: [{ key: 'c-mac/a', at: new Date(T0).toISOString() }] }, online: true });
  assert.ok(!m.seats.some((k) => k?.endsWith('/a')));
  // A new turn after the hide brings it back.
  m.update({ sessions: [{ ...row('a', 'new', 0), since: new Date(now).toISOString() }, row('b', 'run', 1)], online: true });
  assert.ok(m.seats.some((k) => k?.endsWith('/a')));
});

test('picked key + bottom side key archives it; nothing picked: top = next, bottom = nothing', () => {
  const calls = [];
  const m = new DeckModel({ now: () => T0, onArchive: (r) => calls.push(['archive', r.sessionId]), onOpen: (r) => calls.push(['open', r.sessionId]) });
  m.update({ sessions: [row('a', 'new', 3), row('w', 'wait', 5)], settings: {}, online: true });
  m.side('bottom');
  assert.deepEqual(calls, []);
  m.side('top');
  assert.equal(m.view().strip.row.sessionId, 'w', 'top with nothing picked shows the most urgent');
  m.side('top');
  assert.deepEqual(calls, [['open', 'w']]);
  m.keyDown(m.seats.findIndex((k) => k?.endsWith('/a')));
  m.side('bottom');
  assert.deepEqual(calls.at(-1), ['archive', 'a']);
  assert.ok(!m.seats.some((k) => k?.endsWith('/a')));
});

test('a title longer than three lines moves a line at a time; pauses while a key is picked', () => {
  let now = T0;
  const m = new DeckModel({ now: () => now, linesOf: (r) => (r.sessionId === 'long' ? 5 : 2) });
  m.update({ sessions: [row('long', 'run', 1), row('short', 'run', 2)], settings: {}, online: true });
  const offset = () => m.view().keys.find((k) => k.row?.sessionId === 'long').titleOffset;
  const step = (ms) => { now += ms; m.tick(); };
  step(2_100); assert.equal(offset(), 1);
  step(2_100); assert.equal(offset(), 1, 'the same key waits 4 s');
  step(2_100); assert.equal(offset(), 2);
  step(4_100); assert.equal(offset(), 0, 'after the last line, back to the start');
  m.keyDown(m.seats.findIndex((k) => k?.endsWith('/short')));
  step(4_100); assert.equal(offset(), 0, 'paused while picked');
});

test('order (§20.1): recent by default, a newly finished one takes the first key; urgent keeps seats', () => {
  const { model, advance } = deck([row('a', 'new', 30), row('b', 'wait', 20), row('c', 'run', 5)]);
  assert.deepEqual(model.seats.slice(0, 3).map((k) => k && k.split('/')[1]), ['b', 'a', 'c']);
  advance(1000);
  model.update({ sessions: [row('a', 'new', 30), row('b', 'wait', 20), { ...row('c', 'new', 0) }], online: true });
  assert.deepEqual(model.seats.slice(0, 3).map((k) => k && k.split('/')[1]), ['c', 'b', 'a'], 'c just finished: first key, the rest move along');
  // The top side key still shows the most urgent one (the question), not the latest.
  model.side('top');
  assert.equal(model.selected.key.split('/')[1], 'b');
  const urgent = new DeckModel({ now: () => T0 });
  urgent.update({ sessions: [row('a', 'new', 30), row('b', 'wait', 20), row('c', 'run', 5)], settings: { order: 'urgent' }, online: true });
  assert.deepEqual(urgent.seats.slice(0, 3).map((k) => k && k.split('/')[1]), ['b', 'a', 'c']);
});

test('usage key (§20.2): every AI → each AI in turn → every AI; back after 30 s; archive wins while a key is picked', () => {
  const { model, advance } = deck([row('a', 'new', 3)]);
  const usages = [{ provider: 'claude', name: 'Claude', usage: { weekly: { usedPct: 21 }, models: [] } }, { provider: 'gemini', name: 'Gemini', usage: { fiveHour: { usedPct: 3 }, models: [] } }];
  model.update({ usages, online: true });
  assert.equal(model.usagePage, -1);
  model.side('bottom');
  assert.equal(model.usagePage, 0);
  model.usageNext();
  assert.equal(model.usagePage, 1);
  model.usageNext();
  assert.equal(model.usagePage, -1, 'after the last AI: every AI again');
  model.usageNext();
  advance(USAGE_BACK_MS + 1);
  assert.equal(model.tick(), true);
  assert.equal(model.usagePage, -1, 'back to every AI');
  // An older desktop app sends Claude alone.
  const old = new DeckModel({ now: () => T0 });
  old.update({ usage: { weekly: { usedPct: 10 }, models: [] }, online: true, sessions: [] });
  assert.deepEqual(old.usageList().map((u) => u.provider), ['claude']);
  // A picked session: the bottom key archives it and does not step.
  const archived = [];
  const picked = new DeckModel({ now: () => T0, onArchive: (r) => archived.push(r.sessionId) });
  picked.update({ sessions: [row('a', 'new', 3)], settings: {}, usages, online: true });
  picked.keyDown(0);
  picked.side('bottom');
  assert.deepEqual(archived, ['a']);
  assert.equal(picked.usagePage, -1);
});

test('visibleLinesOf scrolls a 3-line title when the bottom project nameplate leaves 2 title lines', () => {
  let now = T0;
  const m = new DeckModel({
    now: () => now,
    linesOf: () => 3,
    visibleLinesOf: (r) => (r.projectName ? 2 : 3),
  });
  m.update({ sessions: [row('withProj', 'run', 1, { projectName: 'naru' }), row('noProj', 'run', 2, { projectName: null })], settings: {}, online: true });
  const off = (id) => m.view().keys.find((k) => k.row?.sessionId === id).titleOffset;
  now += 2_100; m.tick();
  assert.equal(off('withProj'), 1, '3-line title scrolls with 2 visible lines when projectName is shown');
  assert.equal(off('noProj'), 0, '3-line title stays static with 3 visible lines when no projectName');
  now += 4_100; m.tick();
  assert.equal(off('withProj'), 0, 'wraps back to line 0');
});
