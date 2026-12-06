import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, projectsDb, sessionsDb } from '@/modules/database/index.js';
import { board, turnSettledListeners, type TurnSettled } from '@/modules/board/index.js';
import { startCardTurn } from '@/modules/board/board.claude.js';
import { createSendFileTool } from '@/modules/send-file/index.js';

// naru (M4): the session's events move its card, against a real (temporary) database.
// Claude gets no card tool, instructions or context (2026-11-02).
async function withDb(run: (dir: string) => Promise<void> | void) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'naru-board-'));
  const previous = process.env.DATABASE_PATH;
  closeConnection();
  process.env.DATABASE_PATH = path.join(dir, 'auth.db');
  await initializeDatabase();
  try {
    await run(dir);
  } finally {
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = previous;
    await rm(dir, { recursive: true, force: true });
  }
}

test('a turn in a registered project gets a card that its events move; Claude sees no card', async () => {
  await withDb(async (dir) => {
    const project = path.join(dir, 'repo');
    projectsDb.registerProject(project);
    sessionsDb.createAppSession('app-1', 'claude', project, 'Fix login');
    const turn = startCardTurn({ sessionId: 'app-1', cwd: project, command: 'Fix login\nplease', runOptions: { permissionMode: 'default' } });
    assert.equal(turn.active, true);
    assert.equal(board.getCard('app-1')?.state, 'running');
    assert.deepEqual(board.getCard('app-1')?.lastRunOptions, { permissionMode: 'default' });

    const sdkOptions: Record<string, any> = { allowedTools: ['Read'], systemPrompt: { type: 'preset', preset: 'claude_code' }, hooks: { Notification: [] } };
    turn.applySdkOptions(sdkOptions);
    assert.deepEqual(sdkOptions, { allowedTools: ['Read'], systemPrompt: { type: 'preset', preset: 'claude_code' }, hooks: { Notification: [] } }, 'no card tool, instructions or prompt hook');

    turn.onPermissionAsked('AskUserQuestion', { questions: [{ question: 'Pick one' }] }, true);
    assert.equal(board.getCard('app-1')?.state, 'approval_wait');
    turn.onPermissionResolved();
    assert.equal(board.getCard('app-1')?.state, 'running');
    turn.onMessage({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', name: 'TodoWrite', input: { todos: [{ content: 'a', status: 'completed' }, { content: 'b', status: 'pending' }] } }] } });
    assert.deepEqual(board.getCard('app-1')?.checklist, [{ t: 'a', done: true }, { t: 'b', done: false }]);
    turn.onResult(false, { limitHit: false, resetsAtMs: null });
    assert.equal(board.getCard('app-1')?.state, 'idle');
  });
});

test('a turn outside registered projects makes no card and changes no options', async () => {
  await withDb(async (dir) => {
    const turn = startCardTurn({ sessionId: 'app-2', cwd: path.join(dir, 'stray'), command: 'hi', runOptions: {} });
    assert.equal(turn.active, false);
    const sdkOptions: Record<string, any> = { allowedTools: [] };
    turn.applySdkOptions(sdkOptions);
    assert.deepEqual(sdkOptions, { allowedTools: [] });
    assert.equal(board.getCard('app-2'), null);
  });
});

test('a plan-limit result parks the card in limit_wait with the reset time; Task tools fill the checklist', async () => {
  await withDb(async (dir) => {
    const project = path.join(dir, 'repo');
    projectsDb.registerProject(project);
    sessionsDb.createAppSession('app-3', 'claude', project, 'Long job');
    const turn = startCardTurn({ sessionId: 'app-3', cwd: project, command: 'Long job', runOptions: {} });
    turn.onMessage({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 'tc1', name: 'TaskCreate', input: { subject: 'step one', description: '' } }] } });
    turn.onMessage({ type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 'tc1', content: 'Task #1 created successfully: step one' }] }, tool_use_result: { task: { id: '1', subject: 'step one' } } });
    assert.deepEqual(board.getCard('app-3')?.checklist, [{ t: 'step one', done: false }]);
    const resetsAtMs = Date.parse('2026-10-27T09:00:00Z');
    turn.onResult(true, { limitHit: true, resetsAtMs });
    const card = board.getCard('app-3');
    assert.equal(card?.state, 'limit_wait');
    assert.match(JSON.stringify(card?.waitingFor), /2026-10-27T09:00:00/);
  });
});

test('a failing project lookup leaves the turn without a card instead of throwing', () => {
  closeConnection();
  const previous = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = path.join(os.tmpdir(), 'naru-missing-dir', 'nope', 'auth.db');
  try {
    const turn = startCardTurn({ sessionId: 'app-4', cwd: '/somewhere', command: 'hi', runOptions: {} });
    assert.equal(turn.active, false);
  } finally {
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = previous;
  }
});

test('every naru turn gets the extra tools (send_file), with or without a card', async () => {
  await withDb(async (dir) => {
    const project = path.join(dir, 'repo');
    projectsDb.registerProject(project);
    sessionsDb.createAppSession('app-5', 'claude', project, 'hi');
    const turn = startCardTurn({ sessionId: 'app-5', cwd: project, command: 'hi', runOptions: {} });
    assert.equal(turn.active, true);
    const sdkOptions: Record<string, any> = { allowedTools: [] };
    turn.applySdkOptions(sdkOptions, { tools: [createSendFileTool(dir)], toolNames: ['mcp__naru__send_file'], instructions: ['send files with send_file'] });
    assert.ok(sdkOptions.mcpServers.naru);
    assert.deepEqual(sdkOptions.allowedTools, ['mcp__naru__send_file']);
    assert.equal(sdkOptions.hooks, undefined);
    assert.match(sdkOptions.systemPrompt.append, /send_file/);
    assert.doesNotMatch(sdkOptions.systemPrompt.append, /update_card/);
  });
});

test('voice secretary (sec-actions): a settled turn is told to listeners with its text — not a plan-limit stop', async () => {
  await withDb(async (dir) => {
    const project = path.join(dir, 'repo');
    projectsDb.registerProject(project);
    sessionsDb.createAppSession('app-9', 'claude', project, 'Job');
    const heard: TurnSettled[] = [];
    const listen = (t: TurnSettled) => void heard.push(t);
    turnSettledListeners.add(listen);
    try {
      const turn = startCardTurn({ sessionId: 'app-9', cwd: project, command: 'Job', runOptions: {} });
      turn.onMessage({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: '다 했어요. 테스트 통과.' }] } });
      turn.onResult(false, { limitHit: false, resetsAtMs: null });
      assert.equal(heard.length, 1);
      assert.equal(heard[0].sessionId, 'app-9');
      assert.equal(heard[0].outcome, 'done');
      assert.match(heard[0].fullText, /다 했어요/);
      assert.ok(heard[0].startedAt <= heard[0].endedAt);
      turn.onResult(true, { limitHit: true, resetsAtMs: null });
      assert.equal(heard.length, 1, 'a limit stop resumes by itself — not a finished turn');
      turn.onError(true);
      assert.equal(heard.at(-1)!.outcome, 'aborted');
    } finally {
      turnSettledListeners.delete(listen);
    }
  });
});
