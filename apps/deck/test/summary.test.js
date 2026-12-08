'use strict';
// D2 tests (docs/specs/deck-universal.md §4):
// 4 summary modes (physical-strip, virtual-strip, infobar-overlay, full-overlay),
// bezel-safe virtual strip rendering, Neo 232x50 infobar, non-destructive auto-overlay,
// and 400 ms misclick guard on open and close transitions.

const test = require('node:test');
const assert = require('node:assert/strict');
const { deviceById } = require('../plugin/com.naru.deck.sdPlugin/bin/devices');
const {
  OVERLAY_GUARD_MS,
  resolveSummaryMode,
  splitVirtualStripCoords,
  overlayPlan,
} = require('../plugin/com.naru.deck.sdPlugin/bin/summary');
const { DeckModel } = require('../plugin/com.naru.deck.sdPlugin/bin/model');
const {
  lookOf,
  renderVirtualStripKey,
  renderInfobar,
  renderOverlayKey,
} = require('../plugin/com.naru.deck.sdPlugin/bin/render');
const { T0, row } = require('./fixtures');

const decode = (uri) => {
  assert.ok(uri.startsWith('data:image/svg+xml;charset=utf8,'));
  const xml = decodeURIComponent(uri.slice('data:image/svg+xml;charset=utf8,'.length));
  assert.ok(!/\bNaN\b|\bundefined\b/.test(xml), 'no NaN or undefined in SVG');
  return xml;
};

test('resolveSummaryMode: picks device default and refuses incompatible hardware overrides', () => {
  assert.equal(resolveSummaryMode(deviceById('mirabox-n4pro'), {}), 'physical-strip');
  assert.equal(resolveSummaryMode(deviceById('elgato-mk2'), {}), 'virtual-strip');
  assert.equal(resolveSummaryMode(deviceById('elgato-neo'), {}), 'infobar-overlay');
  assert.equal(resolveSummaryMode(deviceById('elgato-mini'), {}), 'full-overlay');

  // MK.2 has no physical wide strip -> falls back to virtual-strip
  assert.equal(resolveSummaryMode(deviceById('elgato-mk2'), { summaryMode: 'physical-strip' }), 'virtual-strip');
  // MK.2 CAN switch to full-overlay if the user wants all 13 keys for sessions
  assert.equal(resolveSummaryMode(deviceById('elgato-mk2'), { summaryMode: 'full-overlay' }), 'full-overlay');
  // Mini only has 2 rows -> cannot enable virtual-strip
  assert.equal(resolveSummaryMode(deviceById('elgato-mini'), { summaryMode: 'virtual-strip' }), 'full-overlay');
});

test('splitVirtualStripCoords: splits bottom 5 keys on MK.2 & XL, bottom 3 on Ulanzi, none on 2-row decks', () => {
  // MK.2 (5x3): 13 seats total -> 8 upper seats + 5 bottom virtual strip keys
  const mk2Seats = new Map();
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 5; c++) {
      if (c === 4 && (r === 0 || r === 1)) continue;
      mk2Seats.set(`k_${c}_${r}`, { col: c, row: r });
    }
  }
  const mk2Split = splitVirtualStripCoords(mk2Seats, deviceById('elgato-mk2'), 'virtual-strip');
  assert.equal(mk2Split.seatCoords.size, 8);
  assert.equal(mk2Split.virtualStrip.length, 5);
  assert.deepEqual(mk2Split.virtualStrip.map((v) => v.context), ['k_0_2', 'k_1_2', 'k_2_2', 'k_3_2', 'k_4_2']);

  // XL (8x4): 29 seats -> 24 upper/right seats + 5 bottom-left virtual strip keys
  const xlSeats = new Map();
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 8; c++) {
      if (c === 7 && r <= 2) continue;
      xlSeats.set(`x_${c}_${r}`, { col: c, row: r });
    }
  }
  const xlSplit = splitVirtualStripCoords(xlSeats, deviceById('elgato-xl'), 'virtual-strip');
  assert.equal(xlSplit.seatCoords.size, 24);
  assert.equal(xlSplit.virtualStrip.length, 5);
  assert.deepEqual(xlSplit.virtualStrip.map((v) => v.col), [0, 1, 2, 3, 4]);

  // Ulanzi D200 (5x3 with bottom-right 2 disabled): bottom 3 keys become 3-col virtual strip
  const ulanziSeats = new Map();
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 5; c++) {
      if (r === 2 && c >= 3) continue;
      ulanziSeats.set(`u_${c}_${r}`, { col: c, row: r });
    }
  }
  const uSplit = splitVirtualStripCoords(ulanziSeats, deviceById('ulanzi-d200'), 'virtual-strip');
  assert.equal(uSplit.seatCoords.size, 10);
  assert.equal(uSplit.virtualStrip.length, 3);
});

test('Mode D (6-key full-overlay) safety: auto-overlay has NO hide/archive and enforces 400 ms misclick guard', () => {
  let now = T0;
  const events = [];
  const m = new DeckModel({
    now: () => now,
    seatCount: 5,
    summaryMode: 'full-overlay',
    onOpen: (r) => events.push(['open', r.sessionId]),
    onHide: (r) => events.push(['hide', r.sessionId]),
    onArchive: (r) => events.push(['archive', r.sessionId]),
  });

  // Seed with running session
  m.update({ sessions: [row('a', 'run', 2), row('b', 'run', 1)], settings: {}, online: true });
  assert.equal(m.isFullOverlayActive(), false);

  // Session 'a' finishes -> triggers auto-overlay banner + 400 ms misclick guard
  now += 1000;
  m.update({ sessions: [row('a', 'new', 0), row('b', 'run', 1)], settings: {}, online: true });
  m.tick();
  assert.equal(m.isFullOverlayActive(), true);

  const autoPlan = overlayPlan(m.view().strip, { summaryMode: 'full-overlay', slotCount: 6, userPicked: false });
  assert.equal(autoPlan.active, true);
  assert.equal(autoPlan.kind, 'auto');
  const autoRoles = autoPlan.slots.map((s) => s.role);
  assert.ok(!autoRoles.includes('hide'), 'auto-overlay NEVER exposes hide');
  assert.ok(!autoRoles.includes('archive'), 'auto-overlay NEVER exposes archive');
  assert.ok(autoRoles.includes('open') && autoRoles.includes('close'));

  // Within 400 ms of auto-overlay opening, ALL presses are ignored
  now += 200;
  assert.equal(m.overlayKeyDown('open'), false, 'open blocked during 400 ms guard');
  assert.equal(m.overlayKeyDown('close'), false, 'close blocked during 400 ms guard');
  assert.deepEqual(events, []);

  // After 400 ms guard expires, destructive actions are STILL refused on auto-overlay
  now += OVERLAY_GUARD_MS;
  assert.equal(m.overlayKeyDown('hide'), false, 'hide refused during auto-overlay');
  assert.equal(m.overlayKeyDown('archive'), false, 'archive refused during auto-overlay');
  assert.deepEqual(events, []);

  // Close dismisses the auto-overlay and re-arms the 400 ms guard for normal keys
  assert.equal(m.overlayKeyDown('close'), true);
  assert.equal(m.isFullOverlayActive(), false);
  now += 150;
  m.keyDown(0); // accidental tap right as overlay closed -> must be ignored!
  assert.equal(m.selected, null, 'normal keyDown blocked for 400 ms after overlay closes');

  // After 400 ms, user explicitly picks key 0 -> detail overlay opens WITH hide/archive
  now += OVERLAY_GUARD_MS;
  m.keyDown(0);
  assert.ok(m.selected, 'explicit user press selects session');
  const detailPlan = overlayPlan(m.view().strip, { summaryMode: 'full-overlay', slotCount: 6, userPicked: true });
  assert.equal(detailPlan.active, true);
  assert.equal(detailPlan.kind, 'detail');
  const detailRoles = detailPlan.slots.map((s) => s.role);
  assert.ok(detailRoles.includes('hide') && detailRoles.includes('archive'), 'detail overlay exposes hide & archive');

  // Guard protects newly opened detail overlay too
  assert.equal(m.overlayKeyDown('hide'), false, 'hide blocked during initial 400 ms of detail overlay');
  now += OVERLAY_GUARD_MS + 1;
  assert.equal(m.overlayKeyDown('hide'), true, 'explicit user hide succeeds after 400 ms guard');
  assert.deepEqual(events, [['hide', 'a']]);
});

test('Mode C (Neo infobar-overlay): auto-banner updates 232x50 infobar without covering keys; user pick opens detail overlay', () => {
  const look = lookOf({ style: 'sumuk', ground: 'hanji', nightInk: false }, 12);
  const sample = row('neo', 'new', 0, { deckHead: '빌드 완료', deckLine: '테스트 60건 모두 통과했습니다.' });

  const autoOnNeo = overlayPlan({ kind: 'banner', row: sample }, { summaryMode: 'infobar-overlay', slotCount: 8, userPicked: false });
  assert.equal(autoOnNeo.active, false, 'Neo shows auto banner on the infobar, not covering keys');

  const detailOnNeo = overlayPlan({ kind: 'detail', row: sample }, { summaryMode: 'infobar-overlay', slotCount: 8, userPicked: true });
  assert.equal(detailOnNeo.active, true);
  assert.equal(detailOnNeo.kind, 'detail');

  const barXml = decode(renderInfobar({ kind: 'banner', row: sample }, { look }));
  assert.match(barXml, /width="232" height="50" viewBox="0 0 232 50"/);
  assert.match(barXml, /빌드 완료/);
  assert.match(barXml, /테스트 60건/);

  const idleXml = decode(renderInfobar({ kind: 'idle', counts: { wait: 1, run: 2, stop: 0, new: 0 } }, { look }));
  assert.match(idleXml, /정할 것 1/);
});

test('Mode B (virtual-strip) & Mode D (overlay) renderers: bezel mosaic, 5-col & 3-col summaries, compact 72px', () => {
  const look = lookOf({ style: 'sumuk', ground: 'hanji', nightInk: false }, 12);
  const sample = row('v1', 'wait', 2, {
    deckHead: '배포 확인',
    waitingFor: '운영 서버에 지금 반영할까요?',
    deckLine: '변경 사항 4개 파일 검증 완료.',
  });

  // 5-col MK.2 virtual strip (compact 72px)
  const v5 = [0, 1, 2, 3, 4].map((i) =>
    decode(renderVirtualStripKey(i, 5, { kind: 'detail', row: sample }, { look, now: T0, density: 'compact', keyPx: 72, bezelGapRatio: 0.2 }))
  );
  assert.match(v5[0], /정할 것/);
  assert.match(v5[1], /운영.*서버에/s);
  assert.match(v5[4], /열기/);

  // 3-col Ulanzi virtual strip (196px)
  const v3 = [0, 1, 2].map((i) =>
    decode(renderVirtualStripKey(i, 3, { kind: 'banner', row: sample }, { look, now: T0, density: 'high', keyPx: 196, bezelGapRatio: 0.12 }))
  );
  assert.match(v3[0], /width="196" height="196"/);
  assert.match(v3[2], /확인/);

  // Idle virtual strip renders bezel-compensated panorama slices (or count bar)
  const idle0 = decode(renderVirtualStripKey(0, 5, { kind: 'idle', counts: { wait: 1, run: 0, new: 0 }, marks: { wait: 1, new: 0 } }, { look, now: T0, density: 'compact', keyPx: 72, bezelGapRatio: 0.2 }));
  assert.match(idle0, /width="72" height="72"/);

  // Mode D overlay keys across all roles
  for (const role of ['status', 'title', 'statusTitle', 'summary1', 'summary2', 'open', 'close', 'hide', 'archive', 'blank']) {
    const xml = decode(renderOverlayKey({ role, row: sample }, { look, density: 'compact', keyPx: 72 }));
    assert.match(xml, /width="72" height="72"/);
  }
});
