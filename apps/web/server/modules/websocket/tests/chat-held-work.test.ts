import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import {
  handleChatConnection,
  runDetachedChatTurn,
  type ProviderRuntimeGateway,
} from '@/modules/websocket/services/chat-websocket.service.js';
import { chatRunRegistry } from '@/modules/websocket/services/chat-run-registry.service.js';
import { connectedClients } from '@/modules/websocket/services/websocket-state.service.js';
import type { AnyRecord, LLMProvider } from '@/shared/types.js';

/**
 * naru: a session whose turn has ended while its agents keep running. The stop
 * button stops those agents; a message sent meanwhile must not — it becomes a
 * turn of the held process instead of a new run that would supersede it.
 */

const SESSION_ID = 'held-work-session';

function createFakeSocket() {
  const socket = new EventEmitter() as EventEmitter & {
    readyState: number;
    frames: Array<Record<string, unknown>>;
    send: (data: string) => void;
  };
  socket.readyState = 1;
  socket.frames = [];
  socket.send = (data: string) => socket.frames.push(JSON.parse(data) as Record<string, unknown>);
  return socket;
}

type Calls = {
  run: string[];
  continueHeld: Array<{ provider: LLMProvider; sessionId: string; command: string; options: AnyRecord }>;
  stopAll: Array<{ provider: LLMProvider; sessionId: string }>;
  abort: Array<{ sessionId: string; options?: { keepBackgroundWork?: boolean } }>;
  replaceTurn: Array<{ sessionId: string; command: string }>;
};

function createRuntimeStub(state: { backgroundWork: boolean; warmHold?: boolean; heldTakesMessage: boolean; turnTakesMessage?: boolean }) {
  const calls: Calls = { run: [], continueHeld: [], stopAll: [], abort: [], replaceTurn: [] };
  const runtime: ProviderRuntimeGateway = {
    hasRuntime: () => true,
    run: async (_provider, command) => {
      calls.run.push(command);
    },
    abort: async (_provider, sessionId, options) => {
      calls.abort.push({ sessionId, options });
      return true;
    },
    stopBackgroundTask: async () => false,
    stopBackgroundWork: async (provider, sessionId) => {
      calls.stopAll.push({ provider, sessionId });
      return state.backgroundWork;
    },
    hasBackgroundWork: () => state.backgroundWork,
    hasWarmHold: () => state.warmHold === true,
    listBackgroundTasks: () => (state.backgroundWork
      ? [{ taskId: 'a1', toolUseId: 'toolu_a1', taskType: 'local_agent', description: 'agent', startedAt: 1 }]
      : []),
    resolveToolApproval: () => {},
    getPendingApprovalsForSession: () => [],
    canSteer: () => true,
    steer: async () => null,
    continueHeld: async (provider, sessionId, command, options) => {
      calls.continueHeld.push({ provider, sessionId, command, options });
      return state.heldTakesMessage ? { uuid: 'held-1' } : null;
    },
    replaceTurn: async (_provider, sessionId, command) => {
      calls.replaceTurn.push({ sessionId, command });
      return state.turnTakesMessage ? { uuid: 'replaced-1' } : null;
    },
  };
  return { runtime, calls };
}

async function withGateway(
  state: { backgroundWork: boolean; warmHold?: boolean; heldTakesMessage: boolean; completedRun: boolean; turnTakesMessage?: boolean },
  runTest: (context: { socket: ReturnType<typeof createFakeSocket>; calls: Calls }) => Promise<void>,
): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'chat-held-work-'));

  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await initializeDatabase();

  const socket = createFakeSocket();
  const { runtime, calls } = createRuntimeStub(state);

  try {
    sessionsDb.createAppSession(SESSION_ID, 'claude', tempDirectory);
    if (state.completedRun) {
      // The turn that launched the agents, already reported complete.
      const run = chatRunRegistry.startRun({
        appSessionId: SESSION_ID,
        provider: 'claude',
        providerSessionId: null,
        connection: null,
        userId: 1,
      });
      run!.writer.sendComplete({ exitCode: 0 });
    }

    handleChatConnection(socket as never, { user: { id: 1 } } as never, { runtime });
    await runTest({ socket, calls });
  } finally {
    connectedClients.clear();
    chatRunRegistry.clearAll();
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

const settle = () => new Promise((resolve) => { setTimeout(resolve, 30); });

test('the stop button stops the agents a finished turn left running', async () => {
  await withGateway({ backgroundWork: true, heldTakesMessage: true, completedRun: true }, async ({ socket, calls }) => {
    socket.emit('message', JSON.stringify({ type: 'chat.abort', sessionId: SESSION_ID }));
    await settle();

    assert.deepEqual(calls.stopAll, [{ provider: 'claude', sessionId: SESSION_ID }]);
    // Each agent reports back as stopped on the session's stream; nothing is refused.
    assert.equal(socket.frames.some((frame) => frame.kind === 'protocol_error'), false);
  });
});

test('the stop button with nothing running and nothing outstanding is still refused', async () => {
  await withGateway({ backgroundWork: false, heldTakesMessage: false, completedRun: true }, async ({ socket, calls }) => {
    socket.emit('message', JSON.stringify({ type: 'chat.abort', sessionId: SESSION_ID }));
    await settle();

    assert.deepEqual(calls.stopAll, []);
    assert.equal(socket.frames.at(-1)?.code, 'NO_ACTIVE_RUN');
  });
});

test('a message sent while agents run becomes a turn of the held process', async () => {
  await withGateway({ backgroundWork: true, heldTakesMessage: true, completedRun: true }, async ({ socket, calls }) => {
    socket.emit('message', JSON.stringify({
      type: 'chat.send',
      sessionId: SESSION_ID,
      content: 'how is it going?',
      options: { naruVoiceTurn: true },
    }));
    await settle();

    assert.equal(calls.continueHeld.length, 1);
    assert.equal(calls.continueHeld[0].command, 'how is it going?');
    assert.equal(calls.continueHeld[0].options.naruVoiceTurn, true);
    assert.deepEqual(calls.run, [], 'no new run — it would stop the agents');
    assert.equal(chatRunRegistry.isProcessing(SESSION_ID), true, 'the session is busy again for that turn');
    assert.equal(socket.frames.some((frame) => frame.kind === 'protocol_error'), false);
  });
});

test('a steer sent while agents run is acked and echoed like the idle fallback', async () => {
  await withGateway({ backgroundWork: true, heldTakesMessage: true, completedRun: true }, async ({ socket, calls }) => {
    socket.emit('message', JSON.stringify({ type: 'chat.steer', sessionId: SESSION_ID, content: 'also check the logs' }));
    await settle();

    assert.equal(calls.continueHeld.length, 1);
    assert.deepEqual(calls.run, []);
    assert.equal(chatRunRegistry.isProcessing(SESSION_ID), true);
    const echo = socket.frames.find((frame) => frame.kind === 'text' && frame.role === 'user');
    assert.equal(echo?.content, 'also check the logs');
    assert.equal(socket.frames.some((frame) => frame.kind === 'chat_steered'), true);
  });
});

test('a message the held process cannot take starts an ordinary run', async () => {
  await withGateway({ backgroundWork: true, heldTakesMessage: false, completedRun: true }, async ({ socket, calls }) => {
    socket.emit('message', JSON.stringify({ type: 'chat.send', sessionId: SESSION_ID, content: 'next' }));
    await settle();

    assert.equal(calls.continueHeld.length, 1);
    assert.deepEqual(calls.run, ['next']);
  });
});

test('with no background work a message goes straight to a new run', async () => {
  await withGateway({ backgroundWork: false, heldTakesMessage: true, completedRun: true }, async ({ socket, calls }) => {
    socket.emit('message', JSON.stringify({ type: 'chat.send', sessionId: SESSION_ID, content: 'next' }));
    await settle();

    assert.deepEqual(calls.continueHeld, []);
    assert.deepEqual(calls.run, ['next']);
  });
});

test('a message that replaces the running turn keeps its agents', async () => {
  await withGateway({ backgroundWork: false, heldTakesMessage: false, completedRun: false }, async ({ socket, calls }) => {
    chatRunRegistry.startRun({ appSessionId: SESSION_ID, provider: 'claude', providerSessionId: null, connection: null, userId: 1 });
    socket.emit('message', JSON.stringify({ type: 'chat.send', sessionId: SESSION_ID, content: 'do this instead', options: { interrupt: true } }));
    await settle();

    assert.deepEqual(calls.abort, [{ sessionId: SESSION_ID, options: { keepBackgroundWork: true } }]);
  });
});

test('"send now" while background work runs ends only the turn, in the same process', async () => {
  await withGateway({ backgroundWork: true, heldTakesMessage: false, completedRun: false, turnTakesMessage: true }, async ({ socket, calls }) => {
    chatRunRegistry.startRun({ appSessionId: SESSION_ID, provider: 'claude', providerSessionId: null, connection: null, userId: 1 });
    socket.emit('message', JSON.stringify({ type: 'chat.send', sessionId: SESSION_ID, content: 'do this instead', options: { interrupt: true } }));
    await settle();

    assert.deepEqual(calls.replaceTurn, [{ sessionId: SESSION_ID, command: 'do this instead' }]);
    assert.deepEqual(calls.abort, [], 'the process is not aborted');
    assert.deepEqual(calls.run, [], 'no new run supersedes it');
    assert.equal(chatRunRegistry.isProcessing(SESSION_ID), true, 'the session stays busy');
    assert.equal(socket.frames.some((frame) => frame.kind === 'complete'), false);
  });
});

test('"send now" falls back to aborting when the running turn cannot take the message', async () => {
  await withGateway({ backgroundWork: true, heldTakesMessage: false, completedRun: false, turnTakesMessage: false }, async ({ socket, calls }) => {
    chatRunRegistry.startRun({ appSessionId: SESSION_ID, provider: 'claude', providerSessionId: null, connection: null, userId: 1 });
    socket.emit('message', JSON.stringify({ type: 'chat.send', sessionId: SESSION_ID, content: 'do this instead', options: { interrupt: true } }));
    await settle();

    assert.equal(calls.replaceTurn.length, 1);
    assert.deepEqual(calls.abort, [{ sessionId: SESSION_ID, options: { keepBackgroundWork: true } }]);
    assert.deepEqual(calls.run, ['do this instead']);
  });
});

test('the stop button on a running turn does not ask to keep its agents', async () => {
  await withGateway({ backgroundWork: false, heldTakesMessage: false, completedRun: false }, async ({ socket, calls }) => {
    chatRunRegistry.startRun({ appSessionId: SESSION_ID, provider: 'claude', providerSessionId: null, connection: null, userId: 1 });
    socket.emit('message', JSON.stringify({ type: 'chat.abort', sessionId: SESSION_ID }));
    await settle();

    assert.equal(calls.abort.length, 1);
    assert.notEqual(calls.abort[0].options?.keepBackgroundWork, true);
  });
});

test('subscribing after the turn ended still tells the client which tasks run', async () => {
  await withGateway({ backgroundWork: true, heldTakesMessage: true, completedRun: true }, async ({ socket }) => {
    socket.emit('message', JSON.stringify({ type: 'chat.subscribe', sessions: [{ sessionId: SESSION_ID, lastSeq: 0 }] }));
    await settle();

    const subscribed = socket.frames.find((frame) => frame.kind === 'chat_subscribed');
    assert.equal(subscribed?.isProcessing, false);
    assert.deepEqual((subscribed?.backgroundTasks as Array<{ taskId: string }>).map((task) => task.taskId), ['a1']);
  });
});

test('a scheduled message that fires while agents run becomes a turn of the held process', async () => {
  await withGateway({ backgroundWork: true, heldTakesMessage: true, completedRun: true }, async ({ calls }) => {
    const { runtime } = createRuntimeStub({ backgroundWork: true, heldTakesMessage: true });
    // Share the call log: the gateway's stub and this one behave the same.
    runtime.continueHeld = async (provider, sessionId, command, options) => {
      calls.continueHeld.push({ provider, sessionId, command, options });
      return { uuid: 'held-2' };
    };
    runtime.run = async (_provider, command) => { calls.run.push(command); };
    const result = await runDetachedChatTurn({ sessionId: SESSION_ID, userId: 1, content: 'scheduled hello', interruptActiveRun: true }, { runtime });

    assert.deepEqual(result, { started: true, error: null });
    assert.equal(calls.continueHeld.length, 1);
    assert.equal(calls.continueHeld[0].command, 'scheduled hello');
    assert.deepEqual(calls.run, [], 'no new run — it would kill the agents');
    assert.deepEqual(calls.abort, []);
  });
});

test('a scheduled message that interrupts a running turn keeps its agents', async () => {
  await withGateway({ backgroundWork: false, heldTakesMessage: false, completedRun: false }, async ({ calls }) => {
    chatRunRegistry.startRun({ appSessionId: SESSION_ID, provider: 'claude', providerSessionId: null, connection: null, userId: 1 });
    const { runtime } = createRuntimeStub({ backgroundWork: false, heldTakesMessage: false });
    runtime.abort = async (_provider, sessionId, options) => { calls.abort.push({ sessionId, options }); return true; };
    runtime.run = async (_provider, command) => { calls.run.push(command); };
    await runDetachedChatTurn({ sessionId: SESSION_ID, userId: 1, content: 'scheduled now', interruptActiveRun: true }, { runtime });

    assert.deepEqual(calls.abort, [{ sessionId: SESSION_ID, options: { keepBackgroundWork: true } }]);
    assert.deepEqual(calls.run, ['scheduled now']);
  });
});

test('a warm-held idle session reuses continueHeld without reporting busy, and notifies other tabs', async () => {
  await withGateway({ backgroundWork: false, warmHold: true, heldTakesMessage: true, completedRun: true }, async ({ socket, calls }) => {
    const otherTab = createFakeSocket();
    connectedClients.add(otherTab as never);

    // While warm-held and idle, subscribing reports idle + no background tasks.
    socket.emit('message', JSON.stringify({ type: 'chat.subscribe', sessions: [{ sessionId: SESSION_ID, lastSeq: 0 }] }));
    await settle();
    const subscribed = socket.frames.find((frame) => frame.kind === 'chat_subscribed');
    assert.equal(subscribed?.isProcessing, false);
    assert.deepEqual(subscribed?.backgroundTasks, []);

    // Sending a follow-up reuses the warm process and broadcasts session_run_started to other tabs.
    socket.emit('message', JSON.stringify({ type: 'chat.send', sessionId: SESSION_ID, content: 'quick follow-up' }));
    await settle();

    assert.equal(calls.continueHeld.length, 1);
    assert.equal(calls.continueHeld[0].command, 'quick follow-up');
    assert.deepEqual(calls.run, []);
    assert.equal(chatRunRegistry.isProcessing(SESSION_ID), true);
    assert.equal(otherTab.frames.some((frame) => frame.kind === 'session_run_started' && frame.sessionId === SESSION_ID), true);
  });
});

test('a warm-held session whose fingerprint misses cleanly falls back to a cold run', async () => {
  await withGateway({ backgroundWork: false, warmHold: true, heldTakesMessage: false, completedRun: true }, async ({ socket, calls }) => {
    socket.emit('message', JSON.stringify({ type: 'chat.send', sessionId: SESSION_ID, content: 'switched model' }));
    await settle();

    assert.equal(calls.continueHeld.length, 1);
    assert.deepEqual(calls.run, ['switched model']);
  });
});
