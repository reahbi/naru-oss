import assert from 'node:assert/strict';
import test from 'node:test';

import { checklistFromTodoWrite, compactTitle, createBoardService, createTaskChecklist, renderCardContext } from '@/modules/board/board.service.js';
import type { Card, CardStore } from '@/modules/board/board.service.js';

// Ported from claude-slack test/board.test.ts and purposeBoard.test.ts (`d2b2572`),
// with the Slack conversation key replaced by the app session id.
function memoryStore() {
  const cards = new Map<string, Card>();
  const transitions: Array<{ sessionId: string; from: string | null; to: string; cause: string }> = [];
  const store: CardStore = {
    getCard: (id) => (cards.has(id) ? structuredClone(cards.get(id)!) : null),
    saveCard: (card) => { cards.set(card.sessionId, structuredClone(card)); return structuredClone(card); },
    listCards: (projectPath) => [...cards.values()].filter((card) => !projectPath || card.projectPath === projectPath).map((card) => structuredClone(card)),
    dropCard: (id) => { cards.delete(id); },
    recordTransition: (sessionId, from, to, cause) => { transitions.push({ sessionId, from, to, cause }); },
  };
  return { store, transitions };
}

function makeBoard(options: { autoComplete?: boolean } = {}) {
  const { store, transitions } = memoryStore();
  let clock = Date.parse('2026-10-27T00:00:00Z');
  const changes: string[] = [];
  const board = createBoardService({
    store,
    autoCompleteFor: () => Boolean(options.autoComplete),
    onChanged: (card, change) => changes.push(`${card.sessionId}:${card.state}${change ? `<-${change.cause}` : ''}`),
    now: () => (clock += 1000),
  });
  return { board, transitions, changes };
}

test('turn lifecycle drives the card and records transitions', () => {
  const { board, transitions } = makeBoard();
  board.onTurnStarted('s1', { projectPath: '/p', firstLine: 'Fix the login bug\nmore detail' });
  assert.equal(board.getCard('s1')?.state, 'running');
  assert.equal(board.getCard('s1')?.purpose, 'Fix the login bug');
  board.onApprovalPending('s1', 'Bash: npm publish');
  assert.equal(board.getCard('s1')?.state, 'approval_wait');
  assert.equal(board.getCard('s1')?.waitingFor?.kind, 'approval');
  board.onWaitResolved('s1');
  assert.equal(board.getCard('s1')?.state, 'running');
  board.applyClaudeUpdate('s1', { summary: 'fixed', proposeDone: true, evidence: ['npm test passed'] });
  board.onTurnSettled('s1', 'done');
  const card = board.getCard('s1')!;
  assert.equal(card.state, 'review');
  assert.equal(card.summary, 'fixed');
  assert.deepEqual(card.evidence, ['npm test passed']);
  assert.deepEqual(transitions.filter((row) => row.from !== row.to).map((row) => row.to), ['idle', 'running', 'approval_wait', 'running', 'review']);
});

test('a question parks the card in approval_wait; a plain turn end goes idle', () => {
  const { board } = makeBoard();
  board.onTurnStarted('s2');
  board.onQuestionPending('s2', 'Pick a color');
  assert.equal(board.getCard('s2')?.waitingFor?.kind, 'question');
  board.onWaitResolved('s2');
  board.onTurnSettled('s2', 'done');
  assert.equal(board.getCard('s2')?.state, 'idle');
});

test('a plan limit moves the card to limit_wait; a new turn on a done card reopens it', () => {
  const { board, changes } = makeBoard();
  board.onTurnStarted('s3');
  board.onTurnSettled('s3', 'done', { limitHit: true, resetsAt: '2026-10-27T05:10:00Z' });
  assert.equal(board.getCard('s3')?.state, 'limit_wait');
  assert.equal(board.getCard('s3')?.waitingFor?.until, '2026-10-27T05:10:00Z');
  board.markDone('s3');
  board.onTurnStarted('s3');
  assert.ok(changes.includes('s3:running<-reopened_by_message'));
});

test('Claude proposals respect fields a person locked; emptying a field unlocks it', () => {
  const { board } = makeBoard();
  board.onTurnStarted('s4', { firstLine: 'draft purpose' });
  board.editCard('s4', { purpose: 'Ship the kanban tab', doneCriteria: 'AC in kanban.md §6 pass' });
  board.applyClaudeUpdate('s4', { purpose: 'something else', doneCriteria: 'whatever', closer: 'claude', checklist: [{ t: 'a', done: true }, { t: 'b', done: false }] });
  let card = board.getCard('s4')!;
  assert.equal(card.purpose, 'Ship the kanban tab');
  assert.equal(card.doneCriteria, 'AC in kanban.md §6 pass');
  assert.equal(card.closer, 'claude', 'closer was not locked');
  assert.deepEqual(card.checklist, [{ t: 'a', done: true }, { t: 'b', done: false }]);
  board.editCard('s4', { doneCriteria: '' });
  board.applyClaudeUpdate('s4', { doneCriteria: 'tests pass' });
  card = board.getCard('s4')!;
  assert.equal(card.doneCriteria, 'tests pass');
  assert.equal(card.criteriaSource, 'claude');
});

test('auto-complete only with closer Claude, evidence, and the project setting on', () => {
  const off = makeBoard();
  off.board.onTurnStarted('s5');
  off.board.applyClaudeUpdate('s5', { closer: 'claude', proposeDone: true, evidence: ['CI green'] });
  off.board.onTurnSettled('s5', 'done');
  assert.equal(off.board.getCard('s5')?.state, 'review', 'setting off → review');

  const on = makeBoard({ autoComplete: true });
  on.board.onTurnStarted('s6');
  on.board.applyClaudeUpdate('s6', { closer: 'claude', proposeDone: true, evidence: ['CI green'] });
  on.board.onTurnSettled('s6', 'done');
  assert.equal(on.board.getCard('s6')?.state, 'done');

  on.board.onTurnStarted('s7');
  on.board.applyClaudeUpdate('s7', { closer: 'claude', proposeDone: true });
  on.board.onTurnSettled('s7', 'done');
  assert.equal(on.board.getCard('s7')?.state, 'review', 'no evidence → review');
});

test('a PR link in the reply asks for review once', () => {
  const { board } = makeBoard();
  board.onTurnStarted('s8');
  board.onTurnSettled('s8', 'done', { fullText: 'opened https://github.com/me/repo/pull/12' });
  assert.equal(board.getCard('s8')?.state, 'review');
  assert.equal(board.getCard('s8')?.prUrl, 'https://github.com/me/repo/pull/12');
  board.onTurnStarted('s8');
  board.onTurnSettled('s8', 'done', { fullText: 'same https://github.com/me/repo/pull/12' });
  assert.equal(board.getCard('s8')?.state, 'idle');
});

test('failures count up and reset on success', () => {
  const { board } = makeBoard();
  board.onTurnStarted('s9');
  board.onTurnSettled('s9', 'failed');
  board.onTurnStarted('s9');
  board.onTurnSettled('s9', 'failed');
  assert.equal(board.getCard('s9')?.failureStreak, 2);
  board.onTurnStarted('s9');
  board.onTurnSettled('s9', 'done');
  assert.equal(board.getCard('s9')?.failureStreak, 0);
});

test('ordering: pinned, then state order, then most recent', () => {
  const { board } = makeBoard();
  board.onTurnStarted('a'); board.onTurnSettled('a', 'done'); // idle
  board.onTurnStarted('b'); // running
  board.onTurnStarted('c'); board.onApprovalPending('c', 'x'); // approval_wait
  board.onTurnStarted('d'); board.onTurnSettled('d', 'done'); board.setPinned('d', true);
  assert.deepEqual(board.listCards().map((card) => card.sessionId), ['d', 'c', 'b', 'a']);
});

test('checklist from TodoWrite, compact titles and the per-turn card context', () => {
  assert.deepEqual(checklistFromTodoWrite({ todos: [{ content: 'write tests', status: 'completed' }, { content: 'ship', status: 'in_progress' }] }), [{ t: 'write tests', done: true }, { t: 'ship', done: false }]);
  assert.equal(checklistFromTodoWrite({}), null);
  assert.equal(compactTitle('fix /Users/me/Documents/naru/apps/web build'), 'fix web build');
  const { board } = makeBoard();
  board.onTurnStarted('s10', { firstLine: 'Ship M4' });
  board.editCard('s10', { doneCriteria: 'kanban AC pass', closer: 'user' });
  const context = renderCardContext(board.getCard('s10'));
  // A first-line draft is a board title, not a purpose: the turn context asks
  // for a real one and keeps the draft only as a quote.
  assert.match(context, /Purpose: undecided .* \("Ship M4"\); set a real one/);
  board.editCard('s10', { purpose: 'Ship the kanban tab' });
  assert.match(renderCardContext(board.getCard('s10')), /Purpose: Ship the kanban tab \(set by the user/);
  assert.match(context, /Done when: kanban AC pass \(set by the user/);
  assert.match(context, /Closed by: the user/);
  assert.equal(renderCardContext(null), '');
});

test('events for a session without a card are ignored (no card is invented mid-turn)', () => {
  const { board } = makeBoard();
  assert.equal(board.onApprovalPending('ghost', 'x'), null);
  assert.equal(board.onTurnSettled('ghost', 'done'), null);
  assert.equal(board.applyClaudeUpdate('ghost', { purpose: 'x' }), null);
});

test('TaskCreate/TaskUpdate build the checklist once each create has its id', () => {
  const tasks = createTaskChecklist();
  assert.equal(tasks.onToolUse({ id: 'tu1', name: 'TaskCreate', input: { subject: 'ask color', description: '' } }), null);
  assert.equal(tasks.onToolUse({ id: 'tu2', name: 'TaskCreate', input: { subject: 'write file', description: '' } }), null);
  assert.deepEqual(tasks.onToolResult({ tool_use_id: 'tu1', content: 'Task #1 created successfully: ask color' }), [{ t: 'ask color', done: false }]);
  assert.deepEqual(tasks.onToolResult({ tool_use_id: 'tu2', content: [] }, { task: { id: '2', subject: 'write file' } }), [
    { t: 'ask color', done: false },
    { t: 'write file', done: false },
  ]);
  assert.deepEqual(tasks.onToolUse({ id: 'tu3', name: 'TaskUpdate', input: { taskId: '1', status: 'completed' } }), [
    { t: 'ask color', done: true },
    { t: 'write file', done: false },
  ]);
  assert.deepEqual(tasks.onToolUse({ id: 'tu4', name: 'TaskUpdate', input: { taskId: '2', status: 'deleted' } }), [{ t: 'ask color', done: true }]);
  assert.equal(tasks.onToolUse({ id: 'tu5', name: 'TaskUpdate', input: { taskId: '9', status: 'completed' } }), null);
  assert.equal(tasks.onToolResult({ tool_use_id: 'unknown', content: 'x' }), null);
});

test('naru: a finished turn is unread until the session is opened, newest first', () => {
  const { board } = makeBoard();
  board.onTurnStarted('a', { projectPath: '/p' });
  board.onTurnStarted('b', { projectPath: '/p' });
  assert.deepEqual(board.listFinishedUnread(), [], 'running sessions are in Working now, not Finished');
  board.onTurnSettled('a', 'done');
  board.onTurnSettled('b', 'failed');
  assert.deepEqual(board.listFinishedUnread().map((row) => [row.sessionId, row.outcome, row.projectPath]), [['b', 'failed', '/p'], ['a', 'done', '/p']]);
  board.markRead('a');
  assert.deepEqual(board.listFinishedUnread().map((row) => row.sessionId), ['b']);
  // the next turn of a read session ends → unread again
  board.onTurnStarted('a');
  assert.deepEqual(board.listFinishedUnread().map((row) => row.sessionId), ['b']);
  board.onTurnSettled('a', 'aborted');
  assert.deepEqual(board.listFinishedUnread().map((row) => [row.sessionId, row.outcome]), [['a', 'aborted'], ['b', 'failed']]);
});

test('naru: limit waits and pending questions are not finished; marking done counts as read', () => {
  const { board } = makeBoard();
  board.onTurnStarted('l', { projectPath: '/p' });
  board.onTurnSettled('l', 'failed', { limitHit: true });
  assert.equal(board.getCard('l')?.state, 'limit_wait');
  assert.deepEqual(board.listFinishedUnread(), []);
  board.onTurnStarted('q');
  board.onTurnSettled('q', 'done');
  board.onTurnStarted('q');
  board.onQuestionPending('q', 'Pick one');
  assert.deepEqual(board.listFinishedUnread(), [], 'a question waiting is "Needs you"');
  board.onTurnStarted('d');
  board.onTurnSettled('d', 'done');
  board.markDone('d');
  assert.deepEqual(board.listFinishedUnread(), []);
  assert.equal(board.markRead('nope'), null);
});

test('naru: review cards (completion proposed) show in Finished', () => {
  const { board } = makeBoard();
  board.onTurnStarted('r', { projectPath: '/p' });
  board.applyClaudeUpdate('r', { proposeDone: true, evidence: ['tests pass'] });
  board.onTurnSettled('r', 'done');
  assert.deepEqual(board.listFinishedUnread().map((row) => [row.sessionId, row.state]), [['r', 'review']]);
});
