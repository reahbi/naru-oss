'use strict';
// Tier 2 device snapshot tests (docs/specs/deck-universal.md D1b-2):
// Verifies 72px compact, 96/112/120px standard, 144px retina, and 196px high outputs
// across Sumuk and generic custom OSS themes, plus strict 2-zone boundary isolation.

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  lookOf,
  renderKey,
  renderBackKey,
  renderHomeKey,
  renderUsageKey,
  renderSideKey,
  renderWindowKey,
  titleLines,
} = require('../plugin/com.naru.deck.sdPlugin/bin/render');
const { T0, row } = require('./fixtures');

const decode = (uri) => {
  assert.ok(uri.startsWith('data:image/svg+xml;charset=utf8,'), 'valid SVG data URI');
  const xml = decodeURIComponent(uri.slice('data:image/svg+xml;charset=utf8,'.length));
  assert.ok(xml.startsWith('<svg ') && xml.endsWith('</svg>'), 'well-formed SVG root');
  assert.ok(!/\bNaN\b|\bundefined\b/.test(xml), 'no NaN or undefined coordinates');
  return xml;
};

const CUSTOM_THEME = {
  id: 'forest-study',
  sumuk: false,
  first: 'light',
  corners: 'soft',
  fonts: { heading: 'jua', body: 'gowun-dodum', brush: 'dongle' },
  words: { ko: { run: '정리 중', seen: '쉬는 중' }, en: { run: 'Sorting', seen: 'Resting' } },
  light: { bg: '#EEF4EC', card: '#F5F9F4', fg: '#203025', dim: '#576C5D', wait: '#B86E08', run: '#2D6B4F', new: '#3A7D5C', seen: '#6B7D70', stop: '#B64444', limit: '#6E5A9E', zone: '#E4EDE1', rule: '#C8D8C4', sel: '#2D6B4F', chip: '#F5F9F4', primary: '#2D6B4F', accent: '#D67B3A' },
  dark: { bg: '#152019', card: '#1E2C23', fg: '#EBF3EC', dim: '#9CB0A1', wait: '#F0B95B', run: '#74C69D', new: '#8DD4AE', seen: '#889B8D', stop: '#F08080', limit: '#B8A4EA', zone: '#101813', rule: '#2C3F33', sel: '#74C69D', chip: '#1E2C23', primary: '#74C69D', accent: '#F09B5A' },
};

test('compact 72px density: enlarges title to 22px (2 lines), boosts +N to 36px, preserves viewBox 0 0 112 112', () => {
  const look = lookOf({ style: 'sumuk', ground: 'hanji', nightInk: false }, 12);
  const sample = row('mk2', 'wait', 2, { title: '스트림덱 소형 화면 가독성 검증 테스트' });

  const compactLines = titleLines(sample, look, { density: 'compact' });
  const standardLines = titleLines(sample, look, { density: 'standard' });
  assert.ok(compactLines.length >= standardLines.length, 'larger 22px font wraps into at least as many lines');

  const compactSvg = decode(renderKey(sample, { look, now: T0, index: 0, density: 'compact', keyPx: 72 }));
  assert.match(compactSvg, /width="72" height="72" viewBox="0 0 112 112"/);
  assert.match(compactSvg, /font-size="22"/, 'compact key draws 22px title (14.1px at 72px physical)');
  assert.match(compactSvg, /답하기/);

  const moreSvg = decode(renderKey(null, { look, now: T0, index: 4, more: 5, density: 'compact', keyPx: 72 }));
  assert.match(moreSvg, /font-size="36"/, 'compact +N key uses 36px count');
  assert.match(moreSvg, /\+5/);
});

test('multi-resolution snapshots across 72px, 96px, 112px, 144px, 196px on custom OSS theme', () => {
  const look = lookOf({ style: 'theme', theme: CUSTOM_THEME, nightInk: false }, 12);
  const sample = row('xl', 'new', 1, { title: '커스텀 테마 다기종 검증' });

  for (const [px, density] of [[72, 'compact'], [96, 'standard'], [112, 'standard'], [144, 'standard'], [196, 'high']]) {
    const keyXml = decode(renderKey(sample, { look, now: T0, index: 0, density, keyPx: px }));
    assert.match(keyXml, new RegExp(`width="${px}" height="${px}" viewBox="0 0 112 112"`));
    assert.match(keyXml, /#EEF4EC/, `uses custom theme background at ${px}px`);
    assert.match(keyXml, /#D67B3A/, `uses custom accent done badge at ${px}px`);

    const homeXml = decode(renderHomeKey({ wait: 2, run: 1, new: 0 }, { look, density, keyPx: px }));
    assert.match(homeXml, new RegExp(`width="${px}" height="${px}"`));
    assert.match(homeXml, /#2D6B4F/, `home key follows custom theme primary at ${px}px`);

    const backXml = decode(renderBackKey({ look, density, keyPx: px }));
    assert.match(backXml, new RegExp(`width="${px}" height="${px}"`));
    assert.match(backXml, /M68 38 H38/, 'back key draws crisp return arrow');
    assert.match(backXml, /#2D6B4F/, 'back key follows active naru theme');

    const usageXml = decode(renderUsageKey([{ provider: 'claude', name: 'Claude', usage: { weekly: { usedPct: 35 } } }], { look, density, keyPx: px }));
    assert.match(usageXml, new RegExp(`width="${px}" height="${px}"`));

    const sideXml = decode(renderSideKey('top', { look, density, keyPx: px, counts: { wait: 1, run: 2, new: 0 } }));
    assert.match(sideXml, new RegExp(`width="${px}" height="${px}"`));
  }
});

test('renderBackKey: localized in English and Korean, omits sub-hint in compact mode', () => {
  const koLook = lookOf({ style: 'sumuk', ground: 'hanji', nightInk: false, lang: 'ko' }, 12);
  const enLook = lookOf({ style: 'sumuk', ground: 'hanji', nightInk: false, lang: 'en' }, 12);

  const koStd = decode(renderBackKey({ look: koLook, density: 'standard', keyPx: 144 }));
  assert.match(koStd, /돌아가기/);
  assert.match(koStd, /메인 화면/);

  const enCompact = decode(renderBackKey({ look: enLook, density: 'compact', keyPx: 72 }));
  assert.match(enCompact, /Back/);
  assert.doesNotMatch(enCompact, /Main screen/, 'compact back key omits small sub-hint for legibility');
});

test('2-zone boundary preserved across resolutions: window key ignores naru theme at 72px and 196px', () => {
  const win72 = decode(renderWindowKey({ label: '업무창' }, true, { keyPx: 72 }));
  const win196 = decode(renderWindowKey({ label: '업무창', bg: '#203040' }, true, { keyPx: 196 }));
  assert.match(win72, /width="72" height="72"/);
  assert.match(win72, /#ecdcb0/, 'default neutral paper preserved');
  assert.doesNotMatch(win72, /#EEF4EC/, 'never leaks custom naru theme');
  assert.match(win196, /width="196" height="196"/);
  assert.match(win196, /#203040/, 'honors explicit settings.bg override');
});
