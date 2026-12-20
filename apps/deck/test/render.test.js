'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { lookOf, renderKey, renderHomeKey, renderStrip, renderWindowKey, renderUsageKey, usageHeadline, usageWindows, wrap, measure, pagesOf } = require('../plugin/com.naru.deck.sdPlugin/bin/render');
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

test('usage key (§20.5): only the windows an AI has; a model window leads only past 70%', () => {
  const s = lookOf({ nightInk: false }, 12).s;
  const claude = { fiveHour: null, weekly: { usedPct: 21, resetsAt: '2026-12-13T00:00:00Z' }, models: [{ name: 'Fable', usedPct: 1 }] };
  const gemini = { fiveHour: { usedPct: 3 }, weekly: { usedPct: 21 }, models: [{ name: 'Claude & GPT', usedPct: 50 }] };
  const codex = { fiveHour: null, weekly: null, models: [{ name: '30d', usedPct: 100, resetsAt: '2026-12-30T07:44:19Z' }] };
  assert.equal(usageHeadline(claude, s)[0], '주간');
  assert.equal(usageHeadline({ ...claude, models: [{ name: 'Fable', usedPct: 86 }] }, s)[0], 'Fable');
  assert.equal(usageHeadline(gemini, s)[0], '주간', 'C·GPT at 50% stays out of the row');
  assert.equal(usageHeadline(codex, s)[0], '30일');
  assert.deepEqual(usageWindows(claude, s).map(([n]) => n), ['주간', 'Fable'], 'no 5-hour row when the plan has none');
  assert.deepEqual(usageWindows(gemini, s).map(([n]) => n), ['5시간', '주간', 'C·GPT']);
  const list = [{ provider: 'claude', name: 'Claude', usage: claude }, { provider: 'gemini', name: 'Gemini', usage: gemini }, { provider: 'codex', name: 'Codex', plan: 'Free', usage: codex }];
  for (const settings of looks) {
    const look = lookOf({ ...settings, nightInk: false }, 12);
    const all = decode(renderUsageKey(list, { look }));
    assert.match(all, /#D77655/, 'Claude mark');
    assert.match(all, /naru-gemini/, 'Gemini mark');
    assert.match(all, /다 씀/);
    const one = decode(renderUsageKey(list, { look, usagePage: 2 }));
    assert.doesNotMatch(one, /무료 요금제|Free/, 'no free-plan line');
    assert.match(decode(renderUsageKey([{ ...list[2], plan: 'Plus' }], { look, usagePage: 0 })), /Plus 요금제/, 'a paid plan still shows');
    assert.match(one, /12\/30 \d\d시 다시/);
    assert.match(decode(renderUsageKey(list, { look, usagePage: 0 })), /Fable/);
  }
  // Claude alone from an older desktop app, and nothing at all.
  assert.match(decode(renderUsageKey(claude, { look: lookOf({}, 12) })), /#D77655/);
  assert.match(decode(renderUsageKey(null, { look: lookOf({}, 12) })), /사용량 —/);
});

test('kitty-coding theme: renders rounded pastel keys, paw badge, kitty home key, and 800x100 kitty strip', () => {
  const { detectThemeFromLook } = require('../plugin/com.naru.deck.sdPlugin/bin/theme-state');
  assert.deepEqual(detectThemeFromLook({ dark: false, colors: { background: '223 54% 97%', primary: '230 73% 66%' } }), { id: 'kitty-coding', dark: false });
  assert.equal(detectThemeFromLook({ dark: false, colors: { background: '43 37% 93%', primary: '204 49% 28%' } }), null);

  const lookLight = lookOf({ style: 'sumuk', ground: 'hanji', nightInk: false, lang: 'ko' }, 14, { id: 'kitty-coding', dark: false });
  assert.equal(lookLight.themed, true);
  assert.equal(lookLight.themeId, 'kitty-coding');
  assert.equal(lookLight.palette.bg, '#F5F7FC');
  assert.equal(lookLight.words.run, '꾹꾹이 중');
  assert.equal(lookLight.words.seen, '낮잠 중');

  const keyDone = decode(renderKey(row('k1', 'new', 1), { look: lookLight, now: T0, index: 0 }));
  assert.match(keyDone, /#F5F7FC/);
  assert.match(keyDone, /rx="14"/);
  assert.match(keyDone, /#EB7D9B/);

  const moreKey = decode(renderKey(null, { look: lookLight, now: T0, index: 7, more: 12 }));
  assert.match(moreKey, /rx="14"/, '+N key uses unified themed card frame');
  assert.match(moreKey, /#6B7FE8/);

  const homeKey = decode(renderHomeKey({ wait: 2, new: 0, run: 1 }, { look: lookLight }));
  assert.match(homeKey, /#F5F7FC/);
  assert.match(homeKey, /#EB7D9B/);

  const winKey = decode(renderWindowKey({ process: 'app.exe', label: '테스트' }, true));
  assert.match(winKey, /#ecdcb0/, 'PC shortcut window key stays independent of active naru theme');
  assert.doesNotMatch(winKey, /#F5F7FC/, 'window key never adopts naru theme background');
  const darkWinKey = decode(renderWindowKey({ process: 'app.exe', label: '테스트', bg: '#1e1e1e' }, true));
  assert.match(darkWinKey, /#1e1e1e/);
  assert.match(darkWinKey, /#f1efe9/, 'dark shortcut bg picks light label automatically');

  const stripIdle = renderStrip({ kind: 'idle', counts: { wait: 1, run: 1, stop: 0, new: 1, today: 3 }, marks: { wait: 1, new: 1 } }, { look: lookLight, now: T0, idleStrip: 'landscape', joined: true }).map(decode).join('');
  assert.match(stripIdle, /data:image\/jpeg;base64,/);

  const lookDark = lookOf({ style: 'sumuk', ground: 'hanji', nightInk: false, lang: 'ko' }, 14, { id: 'kitty-coding', dark: true });
  assert.equal(lookDark.palette.bg, '#1B1926');
  assert.equal(lookDark.ink, true);
});

test('generic custom theme (OSS): any theme pack drives home key, strip, cards, badge, and copy without hardcoding', () => {
  const light = { bg: '#f2f8f5', card: '#fafdfb', fg: '#163026', dim: '#4d6b5e', wait: '#9e6200', run: '#1f6f58', new: '#22805f', seen: '#4d6b5e', stop: '#a13333', limit: '#6a4685', waitBg: '#f2f8f5', newBg: '#f2f8f5', stopBg: '#f2f8f5', zone: '#e3f0ea', rule: '#c5dcd1', sel: '#1f6f58', chip: '#fafdfb', primary: '#1f6f58', accent: '#d96b43' };
  const dark = { ...light, bg: '#101d18', card: '#182a23', fg: '#e6f5ee', dim: '#8eb0a1', zone: '#0c1612', rule: '#243c32', sel: '#5cc9a3', chip: '#182a23', primary: '#5cc9a3', accent: '#f08b65' };
  const fakeJpg = 'data:image/jpeg;base64,/9j/4AAQ';
  const fakePng = 'data:image/png;base64,iVBORw0KGgo=';
  const customTheme = {
    id: 'moss-studio',
    sumuk: false,
    first: 'light',
    light,
    dark,
    corners: 'soft',
    words: { ko: { run: '자라는 중', seen: '쉬는 중', calmStrip: '숲이 고요해요', today: '숲 일지' }, en: { run: 'Growing', seen: 'Resting', calmStrip: 'The forest is quiet', today: 'Forest log' } },
    art: { home: fakeJpg, homeDark: fakeJpg, strip: [fakeJpg], stripDark: [fakeJpg], badge: fakePng },
  };
  const look = lookOf({ style: 'theme', theme: customTheme, nightInk: false, lang: 'ko' }, 12);
  assert.equal(look.themed, true);
  assert.equal(look.cardRx, 8);
  assert.equal(look.words.run, '자라는 중');
  const homeSvg = decode(renderHomeKey({ wait: 3, new: 0, run: 1 }, { look }));
  assert.match(homeSvg, /data:image\/jpeg;base64,/);
  assert.match(homeSvg, /#d96b43/, 'home badge uses theme accent');
  assert.match(homeSvg, />나루<\/text>/);
  const doneSvg = decode(renderKey(row('m1', 'new', 1), { look, now: T0, index: 0 }));
  assert.match(doneSvg, /rx="8"/);
  assert.match(doneSvg, /data:image\/png;base64,/, 'uses custom derived badge');
  const stripSvg = renderStrip({ kind: 'idle', counts: { wait: 0, run: 1, stop: 0, new: 0, today: 2 } }, { look, now: T0, idleStrip: 'landscape', joined: true }).map(decode).join('');
  assert.match(stripSvg, /data:image\/jpeg;base64,/, 'idle strip draws custom theme panorama');

  // Color-only custom theme (no art) draws themed home card & themed count strip without Sumuk leak.
  const colorOnly = lookOf({ style: 'theme', theme: { ...customTheme, art: undefined }, nightInk: false, lang: 'en' }, 12);
  assert.equal(colorOnly.plain, true);
  const homeNoArt = decode(renderHomeKey({ wait: 1, new: 0, run: 0 }, { look: colorOnly }));
  assert.match(homeNoArt, /#1f6f58/);
  assert.match(homeNoArt, />Naru<\/text>/);
  const stripNoArt = renderStrip({ kind: 'idle', counts: { wait: 0, run: 0, stop: 0, new: 0, today: 0 } }, { look: colorOnly, now: T0, idleStrip: 'landscape', joined: true }).map(decode).join('');
  assert.match(stripNoArt, /The forest is quiet/);
  assert.doesNotMatch(stripNoArt, /<image /, 'never leaks Sumuk paintings into non-Sumuk theme');
});

test('theme look (§21): another theme draws in its colours; 수묵 keeps the boards; odd colours fall back', () => {
  const light = { bg: '#fbf6ee', fg: '#1d1a16', dim: '#5f574b', wait: '#7a4e00', run: '#1f4f78', new: '#1d6a46', seen: '#5f574b', stop: '#8a2f22', limit: '#5b3d6b', waitBg: '#fbf6ee', newBg: '#fbf6ee', stopBg: '#fbf6ee', zone: '#efe7d8', rule: '#ddd2bf', sel: '#1d1a16', chip: '#efe7d8' };
  const dark = { ...light, bg: '#101420', fg: '#eef0f7', dim: '#a0a6b8', zone: '#1a2030', rule: '#2a3145', sel: '#eef0f7', chip: '#1a2030' };
  const theme = { id: 'neon', sumuk: false, first: 'light', light, dark };
  const day = lookOf({ style: 'theme', theme }, 12);
  assert.equal(day.palette.bg, '#fbf6ee');
  assert.equal(day.plain, true, 'no paintings or seals on a theme that is not 수묵');
  assert.equal(lookOf({ style: 'theme', theme }, 2).palette.bg, '#101420', 'its dark side at night');
  assert.equal(lookOf({ style: 'theme', theme: { ...theme, first: 'dark' } }, 12).palette.bg, '#101420', 'a dark theme stays dark by day');
  assert.equal(lookOf({ style: 'theme', theme: { ...theme, light: { ...light, bg: 'red"/><script>' } } }, 12).palette.bg, '#ecdcb0', 'a bad colour falls back');
  assert.equal(lookOf({ style: 'theme', theme: { id: 'sumuk', sumuk: true } }, 12).palette.name, 'hanji');
  assert.equal(lookOf({ style: 'theme' }, 12).palette.name, 'hanji', 'no theme yet: the 수묵 boards');
  const key = decode(renderKey(row('a', 'new', 3), { look: day, now: T0, index: 0 }));
  assert.match(key, /#fbf6ee/);
});

test('Option A project display: shown on small keys (112px & 72px) and large strip (detail, banner, sheet, 4-zone, virtual, infobar, overlay) across all themes', () => {
  const { renderVirtualStripKey, renderInfobar, renderOverlayKey, projectAccent, contrastRatio } = require('../plugin/com.naru.deck.sdPlugin/bin/render');
  const customTheme = {
    id: 'moss-studio',
    sumuk: false,
    first: 'light',
    corners: 'soft',
    light: { bg: '#f2f8f5', card: '#fafdfb', fg: '#163026', dim: '#4d6b5e', wait: '#9e6200', run: '#1f6f58', new: '#22805f', seen: '#4d6b5e', stop: '#a13333', limit: '#6a4685', zone: '#e3f0ea', rule: '#c5dcd1', sel: '#1f6f58', chip: '#fafdfb', primary: '#1f6f58', accent: '#d96b43' },
    dark: { bg: '#101d18', card: '#182a23', fg: '#e6f5ee', dim: '#8eb0a1', wait: '#e0b354', run: '#5cc9a3', new: '#6dd1ac', seen: '#8eb0a1', stop: '#e08080', limit: '#b59ce0', zone: '#0c1612', rule: '#243c32', sel: '#5cc9a3', chip: '#182a23', primary: '#5cc9a3', accent: '#f08b65' },
  };
  const allLooks = [
    lookOf({ style: 'plain' }, 12),
    lookOf({ style: 'sumuk', ground: 'hanji', nightInk: false }, 12),
    lookOf({ style: 'sumuk', ground: 'ink', nightInk: false }, 12),
    lookOf({ style: 'sumuk', ground: 'hanji', nightInk: false }, 12, { id: 'kitty-coding', dark: false }),
    lookOf({ style: 'sumuk', ground: 'hanji', nightInk: false }, 12, { id: 'kitty-coding', dark: true }),
    lookOf({ style: 'theme', theme: customTheme, nightInk: false }, 12),
    lookOf({ style: 'theme', theme: customTheme, nightInk: true }, 2),
  ];

  const sample = row('p1', 'wait', 4, {
    projectName: 'naru-android',
    deckHead: '알림음 고르기',
    waitingFor: '알림음 세 가지 중 골라 주세요',
    waitingDetail: '먹물 방울 / 대나무 / 기본 알림음 중 어느 걸로 할까요?',
    deckLine: '알림음 세 가지를 비교했습니다.',
  });

  for (const look of allLooks) {
    // WCAG contrast on project pills across light & dark themes
    for (const proj of ['mainbridge', 'naru-android', '의원-진료도우미', 'stock-watch', 'alpha', 'beta', 'gamma', 'delta']) {
      const a = projectAccent(proj, look);
      assert.ok(contrastRatio(a.pillBg, a.pillFg) >= 4.7, `readable pill contrast for ${proj} on ${look.palette.name}`);
    }

    const accent = projectAccent('naru-android', look);
    const usesText = !look.bodyFontId;

    // Small button (112px standard & 72px compact): project nameplate rendered
    const stdKey = decode(renderKey(sample, { look, now: T0, index: 0 }));
    assert.match(stdKey, new RegExp(accent.barAccent, 'i'), 'standard key draws project accent bar');
    if (look.themed) assert.match(stdKey, /clipPath id="naru-pbar"/, 'themed key clips bottom nameplate inside card corners');
    if (usesText) assert.match(stdKey, /naru-android/, 'standard key shows project name');

    const cmpKey = decode(renderKey(sample, { look, now: T0, index: 0, density: 'compact', keyPx: 72 }));
    assert.match(cmpKey, new RegExp(accent.barAccent, 'i'), 'compact 72px key draws project accent bar');
    if (usesText) assert.match(cmpKey, /naru-andro/, 'compact 72px key shows project name');

    // Large joined strip: project pill shown in detail (even alongside 다시 누르면 열기!), banner, and sheet
    const detail = renderStrip({ kind: 'detail', row: sample, page: 0 }, { look, now: T0, joined: true }).map(decode).join('');
    assert.match(detail, new RegExp(accent.pillBg, 'i'), 'detail strip draws project pill');
    if (usesText) {
      assert.match(detail, /naru-android/, 'detail strip keeps project pill alongside open hint');
      assert.match(detail, /다시 누르면 열기/);
    }

    const banner = renderStrip({ kind: 'banner', row: sample, remaining: 0.6 }, { look, now: T0, joined: true }).map(decode).join('');
    assert.match(banner, new RegExp(accent.pillBg, 'i'), 'banner strip draws project pill');
    if (usesText) assert.match(banner, /naru-android/, 'banner strip shows project pill');

    const sheet = renderStrip({ kind: 'sheet', row: sample, more: 1 }, { look, now: T0, idleStrip: 'landscape', joined: true }).map(decode).join('');
    assert.match(sheet, new RegExp(accent.pillBg, 'i'), 'sheet strip draws project pill');
    if (usesText) assert.match(sheet, /naru-android/, 'sheet strip shows project pill');

    // 4-zone separate strip: both banner and detail show project pill
    const zBanner = renderStrip({ kind: 'banner', row: sample, remaining: 0.5 }, { look, now: T0, joined: false }).map(decode)[0];
    assert.match(zBanner, new RegExp(accent.pillBg, 'i'), '4-zone banner draws project pill');
    const zDetail = renderStrip({ kind: 'detail', row: sample, page: 0 }, { look, now: T0, joined: false }).map(decode)[0];
    assert.match(zDetail, new RegExp(accent.pillBg, 'i'), '4-zone detail draws project pill');
  }

  // Multi-device modes (MK.2 virtual strip, Neo infobar, Mini overlay)
  const hanji = allLooks[1];
  const v5Title = decode(renderVirtualStripKey(1, 5, { kind: 'detail', row: sample }, { look: hanji, now: T0, density: 'compact', keyPx: 72 }));
  assert.match(v5Title, /naru-android/, '5-col virtual strip shows project nameplate');
  const v3First = decode(renderVirtualStripKey(0, 3, { kind: 'banner', row: sample }, { look: hanji, now: T0, density: 'high', keyPx: 196 }));
  assert.match(v3First, /naru-android/, '3-col virtual strip shows project nameplate');
  const neoBar = decode(renderInfobar({ kind: 'banner', row: sample }, { look: hanji, now: T0 }));
  assert.match(neoBar, /naru-android/, 'Neo infobar shows project pill');
  const ovTitle = decode(renderOverlayKey({ role: 'title', row: sample }, { look: hanji, now: T0, density: 'compact', keyPx: 72 }));
  assert.match(ovTitle, /naru-android/, 'overlay title key shows project nameplate');
  const ovStatusTitle = decode(renderOverlayKey({ role: 'statusTitle', row: sample }, { look: hanji, now: T0, density: 'compact', keyPx: 72 }));
  assert.match(ovStatusTitle, /naru-android/, 'overlay statusTitle key shows project nameplate');
});
