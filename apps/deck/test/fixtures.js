'use strict';
// Shared example rows (the shape the desktop app sends: hub rows + computer and seal).
const T0 = Date.parse('2026-11-15T12:00:00.000Z');
const iso = (minutesAgo) => new Date(T0 - minutesAgo * 60_000).toISOString();
const turn = (extra = {}) => ({ index: 3, startedAt: iso(50), endedAt: iso(10), ask: '조사해줘', preview: '조사했습니다.', head: null, outcome: 'done', files: 2, commits: 1, lastCommit: 'docs: 덱', ...extra });
const row = (id, state, minutesAgo, extra = {}) => ({
  sessionId: id, computerId: 'c-mac', computerName: 'Alex-MacStudio', seal: '맥', title: `세션 ${id}`, projectName: 'naru',
  state, waiting: state === 'wait' ? 'question' : null, waitingDetail: null, since: iso(minutesAgo), turnCount: 4,
  deckHead: null, deckLine: null, statusLine: null, next: null, waitingFor: null, latest: turn(), ...extra,
});
module.exports = { T0, iso, row, turn };
