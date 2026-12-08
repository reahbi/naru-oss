'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { eligible, rank, assignSeats, keyOf } = require('../plugin/com.naru.deck.sdPlugin/bin/seats');
const { T0, row } = require('./fixtures');

test('rank: 정할 것 (longest wait first) → 끝남 안 봄 → 멈춤·예약 → 하는 중 → 봄', () => {
  const rows = [row('a', 'seen', 5), row('b', 'run', 3), row('c', 'new', 20), row('d', 'wait', 2), row('e', 'wait', 9), row('f', 'stop', 1), row('g', 'new', 4)];
  assert.deepEqual(rank(rows).map((r) => r.sessionId), ['e', 'd', 'g', 'c', 'f', 'b', 'a']);
});

test('eligible: seen ones only for seenHours; scope local keeps this computer', () => {
  const rows = [row('old', 'seen', 4 * 60), row('recent', 'seen', 60), row('pc', 'new', 1, { computerId: 'c-d3' })];
  assert.deepEqual(eligible(rows, { seenHours: 3 }, T0).map((r) => r.sessionId), ['recent', 'pc']);
  assert.deepEqual(eligible(rows, { seenHours: 3, scope: 'local' }, T0, 'c-d3').map((r) => r.sessionId), ['pc']);
});

test('keepSeats: a seated session keeps its key; a newcomer takes the freed one', () => {
  const r = (id, st, m) => row(id, st, m);
  const first = assignSeats(new Array(8).fill(null), rank([r('a', 'run', 1), r('b', 'run', 2), r('c', 'new', 3)]));
  assert.deepEqual(first.seats.slice(0, 3).map((k) => k && k.split('/')[1]), ['c', 'a', 'b']);
  // c is gone, d arrives with a higher priority: a and b stay where they were, d takes c's key.
  const second = assignSeats(first.seats, rank([r('a', 'run', 1), r('b', 'run', 2), r('d', 'wait', 1)]));
  assert.deepEqual(second.seats.slice(0, 3).map((k) => k && k.split('/')[1]), ['d', 'a', 'b']);
  // keepSeats off: plain ranked order.
  const loose = assignSeats(first.seats, rank([r('a', 'run', 1), r('d', 'wait', 1)]), { keepSeats: false });
  assert.deepEqual(loose.seats.slice(0, 2).map((k) => k && k.split('/')[1]), ['d', 'a']);
});

test('more than 8: 7 seats + "+N", and pages through the rest', () => {
  const rows = rank(Array.from({ length: 10 }, (_, i) => row('s' + i, 'run', i)));
  const page0 = assignSeats(new Array(8).fill(null), rows);
  assert.equal(page0.seats.filter(Boolean).length, 7);
  assert.equal(page0.more, 3);
  assert.equal(page0.pages, 2);
  const page1 = assignSeats(page0.seats, rows, { page: 1 });
  assert.deepEqual(page1.seats.filter(Boolean), rows.slice(7).map(keyOf));
});

test('rank recent (§20.1): latest finished first whatever the state, working ones after', () => {
  const rows = [row('a', 'seen', 5), row('b', 'run', 3), row('c', 'new', 20), row('d', 'wait', 2), row('e', 'wait', 9), row('f', 'stop', 1), row('g', 'run', 1)];
  assert.deepEqual(rank(rows, 'recent').map((r) => r.sessionId), ['f', 'd', 'a', 'e', 'c', 'g', 'b']);
});
