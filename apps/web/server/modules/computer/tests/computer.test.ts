import assert from 'node:assert/strict';
import test from 'node:test';

import { readComputerInfo, updateComputerInfo } from '@/modules/computer/index.js';

const memoryStore = () => {
  const values = new Map<string, string>();
  return { get: (key: string) => values.get(key), set: (key: string, value: string) => { values.set(key, value); } };
};

test('the computer id is created once and kept', () => {
  const store = memoryStore();
  const first = readComputerInfo(store, '1.0.0', 'darwin');
  const second = readComputerInfo(store, '1.0.0', 'darwin');
  assert.equal(first.id, second.id);
  assert.match(first.id, /^[0-9a-f-]{36}$/);
  assert.equal(first.icon, 'apple');
  assert.equal(readComputerInfo(memoryStore(), '1.0.0', 'win32').icon, 'monitor');
});

test('name and icon can be changed; blanks are ignored', () => {
  const store = memoryStore();
  updateComputerInfo(store, { name: '  Studio Mac  ', icon: 'laptop' });
  updateComputerInfo(store, { name: '   ' });
  const info = readComputerInfo(store, '1.0.0', 'darwin');
  assert.equal(info.name, 'Studio Mac');
  assert.equal(info.icon, 'laptop');
});

test('a rail syllable is one character per computer; empty goes back to the default', () => {
  const store = memoryStore();
  updateComputerInfo(store, { seal: { computer: 'RM', value: ' 솔 ' } });
  updateComputerInfo(store, { seal: { computer: 'Air', value: '노' } });
  updateComputerInfo(store, { seal: { computer: 'RM', value: '두글' } });
  assert.deepEqual(readComputerInfo(store, '1.0.0', 'darwin').seals, { RM: '솔', Air: '노' });
  updateComputerInfo(store, { seal: { computer: 'RM', value: '' } });
  assert.deepEqual(readComputerInfo(store, '1.0.0', 'darwin').seals, { Air: '노' });
});

test('GET / says whether this computer is the hub (desktop quick ask opens there)', async () => {
  const express = (await import('express')).default;
  const { createComputerRouter } = await import('@/modules/computer/index.js');
  let hub = false;
  const app = express();
  app.use('/api/computer', createComputerRouter({
    store: memoryStore(),
    version: '1.0.0',
    authenticateToken: (_request, _response, next) => next(),
    sessionsAwaitingApproval: () => [],
    runningSessions: () => [],
    isHub: () => hub,
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    const { port } = server.address() as { port: number };
    const read = async () => (await fetch(`http://127.0.0.1:${port}/api/computer`)).json() as Promise<{ hub: boolean; id: string }>;
    assert.equal((await read()).hub, false);
    hub = true;
    const info = await read();
    assert.equal(info.hub, true);
    assert.ok(info.id);
  } finally {
    server.close();
  }
});

test('naru: GET /status reads an async running list, and a working session is not "finished"', async () => {
  const express = (await import('express')).default;
  const { createComputerRouter } = await import('@/modules/computer/index.js');
  const app = express();
  app.use('/api/computer', createComputerRouter({
    store: memoryStore(),
    version: '1.0.0',
    authenticateToken: (_request, _response, next) => next(),
    sessionsAwaitingApproval: () => [],
    // The CLI started a turn of its own to relay a finished task: running,
    // though the turn the user sent already ended.
    runningSessions: async () => ['relay'],
    backgroundSessions: () => ['held'],
    finishedUnread: () => ['relay', 'held', 'done'].map((sessionId) => ({
      sessionId, projectPath: null, title: null, finishedAt: '2026-11-17T08:23:02.000Z', outcome: 'done', state: 'done',
    })),
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    const { port } = server.address() as { port: number };
    const status = await (await fetch(`http://127.0.0.1:${port}/api/computer/status`)).json() as {
      sessionsRunning: string[]; sessionsBackground: string[]; sessionsFinishedUnread: Array<{ sessionId: string }>; runningSessions: number;
    };
    assert.deepEqual(status.sessionsRunning, ['relay']);
    assert.equal(status.runningSessions, 1);
    assert.deepEqual(status.sessionsBackground, ['held']);
    assert.deepEqual(status.sessionsFinishedUnread.map((row) => row.sessionId), ['done']);
  } finally {
    server.close();
  }
});
