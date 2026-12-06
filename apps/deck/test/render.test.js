'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { lookOf, renderKey, renderStrip, renderWindowKey, wrap, measure, pagesOf } = require('../plugin/com.naru.deck.sdPlugin/bin/render');
const { T0, row } = require('./fixtures');

const decode = (uri) => decodeURIComponent(uri.replace(/^data:image\/svg\+xml;charset=utf8,/, ''));
const looks = [{ style: 'plain' }, { style: 'sumuk', ground: 'hanji' }, { style: 'sumuk', ground: 'hanji', titleFont: 'gungseo' }, { style: 'sumuk', ground: 'ink' }];

test('every state draws a key in every look; titles never pass the key', () => {
  for (const settings of looks) {
    const look = lookOf({ ...settings, nightInk: false }, 12);
    for (const state of ['wait', 'run', 'new', 'seen', 'stop', 'limit']) {
      const svg = decode(renderKey(row('a', state, 3, { deckHead: '덱 오픈소스 14개 조사' }), { look, now: T0, index: 0 }));
      assert.match(svg, /^<svg/);
      assert.match(svg, /덱 오픈소스/);
    }
    assert.match(decode(renderKey(null, { look, now: T0, index: 2 })), /<svg/);
    assert.match(decode(renderKey(null, { look, now: T0, index: 7, more: 3 })), /\+3/);
  }
  assert.equal(lookOf({ style: 'sumuk', ground: 'hanji' }, 23).ink, true, 'night turns hanji to ink');
  assert.doesNotMatch(decode(renderKey(row('a', 'new', 3), { look: lookOf({ style: 'plain' }), now: T0, index: 0 })), /끝<\/text>/, 'plain draws no stamp');
});

test('wrap keeps lines inside the width and ends a cut line with …', () => {
  const lines = wrap('N4 Pro 직접 지원은 없고, DeckBridge 방식이 가장 가깝다고 정리했습니다. 그리고 더 긴 문장입니다.', 17, 152, 4);
  assert.ok(lines.length <= 4);
  for (const line of lines) assert.ok(measure(line, 17) <= 152 + 1, line);
  assert.match(lines[lines.length - 1], /…$/);
});

test('strip: idle, banner, detail pages and offline give four 200x100 slices', () => {
  const look = lookOf({ style: 'sumuk', ground: 'hanji', nightInk: false }, 12);
  const r = row('a', 'new', 1, { deckHead: '덱 오픈소스 14개 조사', deckLine: 'N4 Pro 직접 지원은 없고, DeckBridge 방식이 가장 가깝다.', next: '설계 문서' });
  const models = [{ kind: 'idle', counts: { wait: 1, run: 3, stop: 0, new: 1, today: 9 } }, { kind: 'banner', row: r, remaining: 0.5 }, { kind: 'detail', row: r, page: 1 }, { kind: 'offline' }];
  for (const model of models) {
    const slices = renderStrip(model, { look, now: T0, idleStrip: 'landscape' });
    assert.equal(slices.length, 4);
    for (const s of slices) assert.match(decode(s), /width="200" height="100"/);
  }
  assert.match(decode(renderStrip(models[2], { look, now: T0, joined: false })[1]), /내가 보낸 말/, 'separate zones: page 2 = 요청 (다음 is on the first page now)');
  assert.deepEqual(pagesOf(r).map((p) => p.tab), ['요약', '요청']);
  // Joined (patched DeckBridge): one 800-wide picture, each slice a window onto it.
  const joined = renderStrip({ kind: 'detail', row: r, page: 0 }, { look, now: T0 }).map(decode);
  joined.forEach((slice, i) => assert.match(slice, new RegExp(`viewBox="${i * 200} 0 200 100"`)));
  assert.doesNotMatch(joined[0], /한눈에|다음 ›/, 'one picture: no tabs, no next line');
  const long = renderStrip({ kind: 'detail', row: { ...r, deckHead: '', title: 'Mirabox N4 Pro 스트림덱 Naru 연동 — 띠를 한 장으로 잇고 메인 화면과 오가기까지' }, page: 0 }, { look, now: T0 }).map(decode).join('');
  assert.match(long, /오가기까지/, 'a long title goes on to a second line instead of being cut');
  assert.match(joined[0], /DeckBridge 방식이/);
  assert.deepEqual(pagesOf(row('w', 'wait', 2)).map((p) => p.tab), ['질문', '한 일', '요청']);
  assert.deepEqual(pagesOf(row('r', 'run', 2)).map((p) => p.tab), ['지금', '요청', '파일']);
});

test('window key: paper, icon and name while open; plain black while closed', () => {
  const open = decodeURIComponent(renderWindowKey({ process: '업무프로그램', label: '업무창', icon: 'stethoscope' }, true));
  assert.match(open, /#ecdcb0/);
  assert.match(open, /data:image\/png;base64,/, 'the icon');
  assert.match(open, />업무창<\/text>/);
  const closed = decodeURIComponent(renderWindowKey({ process: '업무프로그램', label: '업무창' }, false));
  assert.match(closed, /fill="#000"/);
  assert.doesNotMatch(closed, /업무창/);
  assert.match(decodeURIComponent(renderWindowKey({ process: 'C:\\x\\업무프로그램.exe' }, true)), />업무프로그램<\/text>/, 'no label: the program name alone');
});

test('idle strip: one painting with no words, turning every two hours; count and clock keep their words', () => {
  const { stripPainting } = require('../plugin/com.naru.deck.sdPlugin/bin/render');
  const at = (h) => new Date(2026, 10, 16, h, 30).getTime();
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 22, 23].map((h) => stripPainting(at(h), 4)), [0, 0, 1, 1, 2, 2, 3, 3, 0, 3, 3]);
  const look = lookOf({ style: 'sumuk', ground: 'hanji', nightInk: false }, 12);
  const idle = { kind: 'idle', counts: { wait: 1, run: 2, stop: 0, new: 1, today: 5 }, top: row('w', 'wait', 2, { waitingFor: '세 시안 중 하나' }) };
  const pic = (h) => renderStrip(idle, { look, now: at(h), idleStrip: 'landscape' }).map(decode).join('');
  assert.match(pic(10), /<image x="0" y="0" width="800" height="100"/);
  assert.doesNotMatch(pic(10), /다음 볼 것|정할 것 1|<text/, 'no words at rest');
  assert.notEqual(pic(10), pic(12), 'the next two hours show the next painting');
  assert.equal(pic(10), pic(11), 'same painting within the two hours');
  assert.match(renderStrip(idle, { look, now: at(10), idleStrip: 'count' }).map(decode).join(''), /정할 것/);
  assert.match(renderStrip(idle, { look: lookOf({ style: 'plain' }), now: at(10), idleStrip: 'landscape' }).map(decode).join(''), /정할 것/, 'plain look draws no painting');
});

test('sheet: the note on the left, the painting on the right; marks and the volume read-out sit on the painting', () => {
  const look = lookOf({ style: 'sumuk', ground: 'hanji', nightInk: false }, 12);
  const r = row('a', 'new', 1, { deckHead: '덱 오픈소스 14개 조사', deckLine: 'DeckBridge 방식이 가장 가깝다.' });
  const sheet = renderStrip({ kind: 'sheet', row: r, more: 2 }, { look, now: T0, idleStrip: 'landscape' }).map(decode).join('');
  assert.match(sheet, /<image x="0" y="0" width="800"/, 'the painting underneath');
  assert.match(sheet, /덱 오픈소스/);
  assert.match(sheet, /\+2/, 'other notes waiting');
  const idle = renderStrip({ kind: 'idle', counts: { wait: 1, run: 0, stop: 0, new: 0, today: 1 }, marks: { wait: 1, new: 0 } }, { look, now: T0, idleStrip: 'landscape', overlay: { kind: 'volume', value: 42, muted: false, column: 1 } }).map(decode).join('');
  assert.match(idle, /정할 것 1/, 'the small mark');
  assert.match(idle, /볼륨 42/);
  const detail = renderStrip({ kind: 'detail', row: r, page: 0 }, { look, now: T0 }).map(decode).join('');
  assert.match(detail, /다시 누르면 열기/);
});

test('예약: a scheduled session says when and what on the strip, not "한도로 멈춤"', () => {
  const look = lookOf({ style: 'sumuk', ground: 'hanji', nightInk: false }, 12);
  const r = row('s', 'limit', 1, { deckHead: '주간 리포트', schedule: '내일 09:00 · 리포트 보내기' });
  const strip = renderStrip({ kind: 'detail', row: r, page: 0 }, { look, now: T0, joined: true }).map(decode).join('');
  assert.match(strip, /예약 내일 09:00 · 리포트 보내기/);
  assert.doesNotMatch(strip, /한도로 멈춤/);
  const limit = renderStrip({ kind: 'detail', row: row('l', 'limit', 1, { statusLine: '한도가 풀리면 이어서' }), page: 0 }, { look, now: T0, joined: false }).map(decode).join('');
  assert.match(limit, /한도로 멈춤/);
});

test('top side key: 작업 중 and 볼 것 (asking + finished unseen); calm when both are zero', () => {
  const { renderSideKey } = require('../plugin/com.naru.deck.sdPlugin/bin/render');
  const look = lookOf({ style: 'sumuk', ground: 'hanji', nightInk: false }, 12);
  const key = decode(renderSideKey('top', { look, counts: { wait: 1, new: 2, run: 3 } }));
  assert.match(key, /작업 중<\/text>.*>3<\/text>/s);
  assert.match(key, /볼 것<\/text>.*>3<\/text>/s, 'one asking + two finished');
  assert.doesNotMatch(key, /정할 것|끝남/);
  assert.match(decode(renderSideKey('top', { look, counts: { wait: 0, new: 0, run: 0 } })), /잔잔함/);
});

test('english locale renders English labels, tabs, stamps, and overlays', () => {
  const { renderSideKey } = require('../plugin/com.naru.deck.sdPlugin/bin/render');
  const look = lookOf({ style: 'sumuk', ground: 'hanji', nightInk: false, lang: 'en' }, 12);
  const r = row('a', 'new', 1, { deckHead: 'i18n deck audit', deckLine: 'English copy works end to end.', next: 'Ship it' });
  const key = decode(renderKey(r, { look, now: T0, index: 0 }));
  assert.match(key, />OK<\/text>/);
  assert.doesNotMatch(key, /끝남|끝<\/text>/);
  const plainKey = decode(renderKey(r, { look: lookOf({ style: 'plain', lang: 'en' }, 12), now: T0, index: 0 }));
  assert.match(plainKey, />Done<\/text>/);
  assert.deepEqual(pagesOf(r, look.s).map((p) => p.tab), ['Summary', 'Asked']);
  const detail = renderStrip({ kind: 'detail', row: r, page: 0 }, { look, now: T0 }).map(decode).join('');
  assert.match(detail, /Press again to open/);
  const offline = renderStrip({ kind: 'offline' }, { look, now: T0 }).map(decode).join('');
  assert.match(offline, /naru app is not responding/);
  const idle = renderStrip({ kind: 'idle', counts: { wait: 1, run: 0, stop: 0, new: 0, today: 1 }, marks: { wait: 1, new: 0 } }, { look, now: T0, idleStrip: 'landscape', overlay: { kind: 'volume', value: 42, muted: false, column: 1 } }).map(decode).join('');
  assert.match(idle, /Needs input 1/);
  assert.match(idle, /Volume 42/);
  const sideKey = decode(renderSideKey('top', { look, counts: { wait: 0, new: 0, run: 0 } }));
  assert.match(sideKey, /Calm/);
});

test('deck strings: en and ko have identical key sets', () => {
  const { STRINGS } = require('../plugin/com.naru.deck.sdPlugin/bin/strings');
  assert.deepEqual(Object.keys(STRINGS.ko).sort(), Object.keys(STRINGS.en).sort());
  assert.deepEqual(Object.keys(STRINGS.ko.words).sort(), Object.keys(STRINGS.en.words).sort());
  assert.deepEqual(Object.keys(STRINGS.ko.wordsPlain).sort(), Object.keys(STRINGS.en.wordsPlain).sort());
});
