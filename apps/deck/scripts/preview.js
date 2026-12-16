'use strict';
// Preview of the deck (docs/specs/deck.md §6): draws the 8 keys and the strip for every
// look and the main moments into one HTML page, cut the way the N4 Pro shows them
// with the patched DeckBridge: the four 200x100 slices side by side as one 800x100 picture.
// NARU_PREVIEW_ZONES=1 draws the old separate zones (stock DeckBridge: left 176 px of each).
// `npm run preview [-- out.html]`.
const fs = require('fs');
const path = require('path');
const { DeckModel } = require('../plugin/com.naru.deck.sdPlugin/bin/model');
const { lookOf, renderKey, renderStrip } = require('../plugin/com.naru.deck.sdPlugin/bin/render');

const now = Date.now();
const joined = process.env.NARU_PREVIEW_ZONES !== '1';
const iso = (m) => new Date(now - m * 60_000).toISOString();
const latest = (extra = {}) => ({ index: 3, startedAt: iso(48), endedAt: iso(2), ask: 'Mirabox N4 Pro 연동 오픈소스 조사해 줘', preview: '조사했습니다.', head: null, outcome: 'done', files: 3, commits: 1, lastCommit: 'docs: 덱 설계', ...extra });
const row = (id, state, m, extra = {}) => ({ sessionId: id, computerId: extra.computerId || 'mac', computerName: extra.computerName || 'Alex-MacStudio', seal: extra.seal || '맥', projectName: 'naru', state, since: iso(m), turnCount: 4, waiting: state === 'wait' ? 'question' : null, latest: latest(), ...extra });
const rows = [
  row('a', 'new', 2, { title: '덱 오픈소스 조사', deckHead: '덱 오픈소스 14개 조사', deckLine: 'N4 Pro 직접 지원은 없고 DeckBridge 방식이 가장 가깝다.', next: '설계 문서 쓰기', latest: latest({ files: 3, commits: 1 }) }),
  row('b', 'wait', 6, { title: '흐름 화면 손보기', deckHead: '흐름 화면 색 고르기', waitingFor: '세 시안 중 하나를 골라 주세요', waitingDetail: 'A 한지 / B 먹 / C 일반', seal: '창', computerId: 'win', computerName: 'Home-PC' }),
  row('c', 'run', 12, { title: '요약기 시험', statusLine: '요약기 테스트 돌리는 중', latest: latest({ endedAt: null, outcome: null }) }),
  row('d', 'stop', 25, { title: '빌드 고치기', deckHead: '빌드 오류 두 건', deckLine: 'typecheck 원본 오류 2건이 남아 멈췄습니다.', latest: latest({ outcome: 'error' }) }),
  row('e', 'seen', 70, { title: '안드로이드 알림', deckHead: '알림 소리 바꿈', deckLine: '먹 알림음으로 바꾸고 폰에서 확인했다.' }),
  row('f', 'limit', 40, { title: '긴 리팩터링', deckHead: '한도에 걸림', deckLine: '5시간 한도에 닿아 19:00에 이어서 합니다.', seal: '창', computerId: 'win', computerName: 'Home-PC' }),
];

function moment(kind) {
  let t = now;
  const m = new DeckModel({ now: () => t });
  m.update({ sessions: rows.map((r) => (kind === 'banner' && r.sessionId === 'a' ? { ...r, state: 'run' } : r)), settings: {}, online: true });
  if (kind === 'banner') { m.update({ sessions: rows, online: true }); m.tick(); }
  if (kind === 'detail' || kind === 'detail2') { m.keyDown(m.seats.findIndex((k) => k && k.endsWith('/a'))); if (kind === 'detail2') m.dial(1, 'rotate', 1); }
  if (kind === 'wait') m.keyDown(m.seats.findIndex((k) => k && k.endsWith('/b')));
  if (kind === 'offline') m.update({ online: false });
  return m;
}

const LOOKS = [
  ['일반', { style: 'plain' }],
  ['한지 기존', { style: 'sumuk', ground: 'hanji', titleFont: 'default', nightInk: false }],
  ['한지 궁서', { style: 'sumuk', ground: 'hanji', titleFont: 'gungseo', nightInk: false }],
  ['먹', { style: 'sumuk', ground: 'ink' }],
];
const MOMENTS = [['쉴 때', 'idle'], ['끝남 알림', 'banner'], ['한 번 누름 (끝남)', 'detail'], ['다이얼로 넘김', 'detail2'], ['한 번 누름 (정할 것)', 'wait'], ['나루 꺼짐', 'offline']];

let html = `<!doctype html><meta charset="utf-8"><title>naru deck preview</title><style>
body{margin:0;padding:24px;background:#888;font:14px sans-serif}h2{margin:28px 0 8px}h3{margin:14px 0 6px;font-weight:500}
.dev{display:inline-block;background:#111;padding:14px;border-radius:14px}.keys{display:grid;grid-template-columns:repeat(4,112px);gap:20px 24px;width:${joined ? 800 : 'auto'}px}
.keys img{width:112px;height:112px;border-radius:10px;display:block}.strip{display:flex;gap:${joined ? 0 : 28}px;margin-top:18px}.z{width:${joined ? 200 : 176}px;height:${joined ? 100 : 112}px;overflow:hidden}
.z img{width:200px;height:${joined ? 100 : 112}px;display:block;object-fit:fill}.row{display:flex;gap:24px;flex-wrap:wrap}</style>`;
for (const [lookName, settings] of LOOKS) {
  html += `<h2>${lookName}</h2><div class="row">`;
  for (const [momentName, kind] of MOMENTS) {
    const m = moment(kind);
    m.settings = settings;
    const look = lookOf(settings, 12);
    const view = m.view();
    const keys = view.keys.map((k) => `<img src="${renderKey(k.row || null, { look, now, index: k.index, selected: k.selected, dimmed: k.dimmed, fresh: k.fresh, more: k.more, offline: k.offline })}">`).join('');
    const strip = renderStrip(view.strip, { look, now, idleStrip: 'landscape', joined }).map((s) => `<div class="z"><img src="${s}"></div>`).join('');
    html += `<div><h3>${momentName}</h3><div class="dev"><div class="keys">${keys}</div><div class="strip">${strip}</div></div></div>`;
  }
  html += '</div>';
}
const out = process.argv[2] || path.join(__dirname, '..', 'preview.html');
fs.writeFileSync(out, html);
console.log(out);
