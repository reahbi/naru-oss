import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import { sessionNameFromMessage } from '@/modules/providers/services/sessions.service.js';
import {
  handleChatConnection,
  type ProviderRuntimeGateway,
} from '@/modules/websocket/services/chat-websocket.service.js';
import { chatRunRegistry } from '@/modules/websocket/services/chat-run-registry.service.js';
import { connectedClients } from '@/modules/websocket/services/websocket-state.service.js';

/**
 * naru (2026-12-08): a session the phone opened before anything was typed
 * ("새 작업") is named from the first message it is sent, so lists on the web
 * and the phone stop showing "Untitled Session" while the first turn runs.
 */

const SESSION_ID = 'first-send-title';

function createFakeSocket() {
  const socket = new EventEmitter() as EventEmitter & { readyState: number; send: (data: string) => void };
  socket.readyState = 1;
  socket.send = () => {};
  return socket;
}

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

async function withSession(
  name: string | undefined,
  source: 'auto' | 'manual' | 'card',
  runTest: (send: (content: string) => Promise<void>) => Promise<void>,
): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'chat-first-title-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await initializeDatabase();
  const socket = createFakeSocket();
  try {
    sessionsDb.createAppSession(SESSION_ID, 'claude', tempDirectory, name);
    if (source !== 'auto' && name) sessionsDb.updateSessionCustomName(SESSION_ID, name, source);
    handleChatConnection(socket as never, { user: { id: 1 } } as never, { runtime });
    await runTest(async (content) => {
      socket.emit('message', JSON.stringify({ type: 'chat.send', sessionId: SESSION_ID, content }));
      await new Promise((resolve) => { setTimeout(resolve, 30); });
      chatRunRegistry.clearAll();
    });
  } finally {
    connectedClients.clear();
    chatRunRegistry.clearAll();
    closeConnection();
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

const nameOf = () => sessionsDb.getSessionById(SESSION_ID)?.custom_name;

test('the first message names a session the phone opened as "Untitled Session"', async () => {
  await withSession('Untitled Session', 'auto', async (send) => {
    await send('SMART 루틴 예약 기능을 기획해 줘');
    assert.equal(nameOf(), 'SMART 루틴 예약 기능을');
    assert.equal(sessionsDb.getSessionById(SESSION_ID)?.name_source, 'auto', 'Claude\'s own title can still replace it');

    // Only the first message names it; later ones leave the name alone.
    await send('그리고 다른 것도');
    assert.equal(nameOf(), 'SMART 루틴 예약 기능을');
  });
});

test('a session with no name at all is named too', async () => {
  await withSession(undefined, 'auto', async (send) => {
    await send('hello there');
    assert.equal(nameOf(), 'hello there');
  });
});

test('a message with no text (pictures only) leaves the placeholder', async () => {
  await withSession('Untitled Session', 'auto', async (send) => {
    await send('   ');
    assert.equal(nameOf(), 'Untitled Session');
  });
});

test('a name the user chose, a card title or an existing automatic name is kept', async () => {
  await withSession('내가 지은 이름', 'manual', async (send) => {
    await send('완전히 다른 말');
    assert.equal(nameOf(), '내가 지은 이름');
  });
  await withSession('카드 제목', 'card', async (send) => {
    await send('완전히 다른 말');
    assert.equal(nameOf(), '카드 제목');
  });
  await withSession('웹에서 보낸 첫 말', 'auto', async (send) => {
    await send('완전히 다른 말');
    assert.equal(nameOf(), '웹에서 보낸 첫 말');
  });
});

test('the name is the first four whole words, or nothing without text', () => {
  assert.equal(sessionNameFromMessage('one two three four five'), 'one two three four');
  assert.equal(sessionNameFromMessage('  \n '), null);
});
