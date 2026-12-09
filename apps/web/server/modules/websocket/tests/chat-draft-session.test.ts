import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, getConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import { deleteAbandonedDrafts } from '@/modules/naru-idle-archive/idle-archive.service.js';
import { sessionsService } from '@/modules/providers/services/sessions.service.js';
import { handleChatConnection, type ProviderRuntimeGateway } from '@/modules/websocket/services/chat-websocket.service.js';
import { chatRunRegistry } from '@/modules/websocket/services/chat-run-registry.service.js';
import { connectedClients } from '@/modules/websocket/services/websocket-state.service.js';

/**
 * naru (2026-12-08): a session opened before anything was typed (the phone's
 * "새 작업") is a draft — in no list — until its first message, and a draft
 * nobody sends to is deleted rather than left as an "Untitled" row.
 */

const runtime: ProviderRuntimeGateway = {
  hasRuntime: () => true,
  run: async () => {},
  abort: async () => true,
  stopBackgroundTask: async () => false,
  hasBackgroundWork: () => false,
  resolveToolApproval: () => {},
  getPendingApprovalsForSession: () => [],
  canSteer: () => false,
  steer: async () => null,
};

function createFakeSocket() {
  const socket = new EventEmitter() as EventEmitter & { readyState: number; frames: Array<Record<string, unknown>>; send: (data: string) => void };
  socket.readyState = 1;
  socket.frames = [];
  socket.send = (data: string) => socket.frames.push(JSON.parse(data) as Record<string, unknown>);
  return socket;
}

async function withDatabase(runTest: (projectPath: string) => Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'chat-draft-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await initializeDatabase();
  try {
    await runTest(tempDirectory);
  } finally {
    connectedClients.clear();
    chatRunRegistry.clearAll();
    closeConnection();
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

const listed = (projectPath: string) => sessionsDb.getSessionsByProjectPath(projectPath).map((row) => row.session_id);

test('a session opened with no message is a draft: in no list, but it can be opened by id', async () => {
  await withDatabase(async (projectPath) => {
    const { sessionId } = sessionsService.createAppSession('claude', projectPath, '');
    assert.equal(sessionsDb.getSessionById(sessionId)?.is_draft, 1);
    assert.deepEqual(listed(projectPath), []);
    assert.equal(sessionsDb.countSessionsByProjectPath(projectPath), 0);
    assert.equal(sessionsDb.getAllSessions().length, 0);
    assert.ok(sessionsDb.getSessionById(sessionId), 'the phone still opens it by id');

    const typed = sessionsService.createAppSession('claude', projectPath, 'fix the login page');
    assert.equal(sessionsDb.getSessionById(typed.sessionId)?.is_draft, 0, 'a session made with its message is never a draft');
    assert.deepEqual(listed(projectPath), [typed.sessionId]);
  });
});

test('the first message turns a draft into a listed, named conversation and announces it', async () => {
  await withDatabase(async (projectPath) => {
    const { sessionId } = sessionsService.createAppSession('claude', projectPath, '');
    const socket = createFakeSocket();
    handleChatConnection(socket as never, { user: { id: 1 } } as never, { runtime });
    socket.emit('message', JSON.stringify({ type: 'chat.send', sessionId, content: '프로젝터 루틴 예약 기능 정리해 줘' }));
    await new Promise((resolve) => { setTimeout(resolve, 50); });

    const row = sessionsDb.getSessionById(sessionId);
    assert.equal(row?.is_draft, 0);
    assert.equal(row?.custom_name, '프로젝터 루틴 예약 기능');
    assert.deepEqual(listed(projectPath), [sessionId]);
  });
});

test('putting a draft away deletes it instead of archiving an empty row', async () => {
  await withDatabase(async (projectPath) => {
    const { sessionId } = sessionsService.createAppSession('codex', projectPath, '');
    const result = await sessionsService.deleteOrArchiveSessionById(sessionId);
    assert.equal(result.action, 'deleted');
    assert.equal(sessionsDb.getSessionById(sessionId), null);
    assert.equal(sessionsDb.getArchivedSessions().length, 0);
  });
});

test('the draft sweep deletes drafts left for a day, and nothing else', async () => {
  await withDatabase(async (projectPath) => {
    const old = sessionsService.createAppSession('claude', projectPath, '').sessionId;
    const fresh = sessionsService.createAppSession('claude', projectPath, '').sessionId;
    const oldConversation = sessionsService.createAppSession('claude', projectPath, 'real work').sessionId;
    getConnection()
      .prepare(`UPDATE sessions SET created_at = datetime('now', '-25 hours'), updated_at = datetime('now', '-25 hours') WHERE session_id IN (?, ?)`)
      .run(old, oldConversation);

    assert.deepEqual(deleteAbandonedDrafts(), [old]);
    assert.equal(sessionsDb.getSessionById(old), null);
    assert.ok(sessionsDb.getSessionById(fresh), 'a draft opened today waits for its message');
    assert.ok(sessionsDb.getSessionById(oldConversation), 'a conversation is never swept as a draft');
  });
});
