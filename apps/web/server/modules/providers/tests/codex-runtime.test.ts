import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import type { CodexAppServerRun, CodexAppServerRunOptions } from '@/modules/providers/list/codex/codex-app-server.run.js';
import { codexRuntime, setCodexRunStarterForTests } from '@/modules/providers/list/codex/codex-runtime.provider.js';
import type { ProviderRuntimeContext } from '@/shared/index.js';

/** A run that yields `events` and records what the runtime asked for. */
function fakeStarter(events: Array<Record<string, unknown>>, seen: CodexAppServerRunOptions[]) {
  return async (options: CodexAppServerRunOptions): Promise<CodexAppServerRun> => {
    seen.push(options);
    return {
      events: (async function* () {
        for (const event of events) yield event as never;
      })(),
      threadId: 'native-thread',
      turnId: null,
      steer: async () => false,
      interrupt: async () => {},
      close: () => {},
    };
  };
}

const baseContext = (resumed: boolean): ProviderRuntimeContext => ({
  resolveProviderSessionId: () => resumed ? 'native-thread' : null,
  resolveResumeModel: async () => 'test-model',
  getProviderModels: async () => ({ OPTIONS: [], DEFAULT: 'test-model' }),
  normalizeMessage: () => [],
  isProviderInstalled: async () => true,
});

for (const resumed of [false, true]) {
  for (const permissionMode of [undefined, 'default', 'unknown', 'acceptEdits', 'bypassPermissions']) {
    test(`Codex ${resumed ? 'resumes' : 'starts'} with supported permissions (${permissionMode ?? 'omitted'})`, async (t) => {
      const seen: CodexAppServerRunOptions[] = [];
      t.after(setCodexRunStarterForTests(fakeStarter([{ type: 'thread.started', thread_id: 'native-thread' }, { type: 'turn.completed', usage: {} }], seen)));
      const messages: unknown[] = [];

      await codexRuntime.run('hey there', {
        sessionId: resumed ? 'app-session' : undefined,
        permissionMode,
        cwd: process.cwd(),
      }, { isWebSocketWriter: true, send: (message) => messages.push(message) }, baseContext(resumed));

      assert.equal(seen.length, 1);
      assert.equal(seen[0].threadId, resumed ? 'native-thread' : null);
      assert.deepEqual(seen[0].action, { type: 'turn', input: [{ type: 'text', text: 'hey there', text_elements: [] }], model: 'test-model' });
      assert.equal(seen[0].thread.sandbox, permissionMode === 'bypassPermissions' ? 'danger-full-access' : 'workspace-write');
      assert.equal(seen[0].thread.approvalPolicy, permissionMode === 'acceptEdits' || permissionMode === 'bypassPermissions' ? 'never' : 'on-request');
      assert.ok(messages.some((message: any) => message.kind === 'complete' && message.exitCode === 0));
      assert.ok(!messages.some((message: any) => message.kind === 'error'));
    });
  }
}

for (const command of ['', '  \n\t']) {
  test(`Codex supplies a prompt for an image-only turn (${JSON.stringify(command)})`, async (t) => {
    const seen: CodexAppServerRunOptions[] = [];
    t.after(setCodexRunStarterForTests(fakeStarter([], seen)));
    const imagePath = path.join(process.cwd(), 'public', 'favicon.png');

    await codexRuntime.run(command, {
      cwd: process.cwd(),
      images: [{ path: imagePath, mimeType: 'image/png' }],
    }, { isWebSocketWriter: true, send: () => {} }, baseContext(false));

    assert.deepEqual((seen[0].action as { input: unknown }).input, [
      { type: 'text', text: 'Please analyze the attached image(s).', text_elements: [] },
      { type: 'localImage', path: imagePath },
    ]);
  });
}

test('Codex /goal, /compact and /review run as app-server actions, not as text', async (t) => {
  const seen: CodexAppServerRunOptions[] = [];
  t.after(setCodexRunStarterForTests(fakeStarter([{ type: 'turn.completed', usage: {} }], seen)));
  const send = { isWebSocketWriter: true, send: () => {} };
  await codexRuntime.run('/goal ship the release notes', { sessionId: 'a', cwd: process.cwd() }, send, baseContext(true));
  await codexRuntime.run('/compact', { sessionId: 'a', cwd: process.cwd() }, send, baseContext(true));
  await codexRuntime.run('/review base main', { sessionId: 'a', cwd: process.cwd() }, send, baseContext(true));
  assert.deepEqual(seen.map((options) => options.action), [
    { type: 'goal', objective: 'ship the release notes' },
    { type: 'compact' },
    { type: 'review', target: { type: 'baseBranch', branch: 'main' } },
  ]);
});

test('Codex /compact on a conversation that has not started says so instead of failing oddly', async (t) => {
  const seen: CodexAppServerRunOptions[] = [];
  t.after(setCodexRunStarterForTests(fakeStarter([], seen)));
  const messages: any[] = [];
  const warn = console.error;
  console.error = () => {};
  try {
    await codexRuntime.run('/compact', { cwd: process.cwd() }, { isWebSocketWriter: true, send: (message) => messages.push(message) }, baseContext(false));
  } finally {
    console.error = warn;
  }
  assert.equal(seen.length, 0);
  assert.ok(messages.some((message) => message.kind === 'error' && /줄일 대화가 아직 없어요/.test(message.content)));
});

test('a Codex approval request becomes naru\'s card and the answer goes back', async (t) => {
  let answer: Promise<string> | null = null;
  t.after(setCodexRunStarterForTests(async (options) => {
    answer = options.onApproval({ kind: 'command', itemId: 'exec-1', command: 'rm -rf build', reason: 'clean up' });
    return {
      events: (async function* () {
        await answer;
        yield { type: 'turn.completed', usage: {} } as never;
      })(),
      threadId: 'native-thread', turnId: null, steer: async () => false, interrupt: async () => {}, close: () => {},
    };
  }));
  const messages: any[] = [];
  const running = codexRuntime.run('clean', { sessionId: 'card-session', cwd: process.cwd(), permissionMode: 'default' }, { isWebSocketWriter: true, send: (message) => messages.push(message) }, baseContext(true));
  await new Promise((resolve) => setImmediate(resolve));
  const request = messages.find((message) => message.kind === 'permission_request');
  assert.equal(request?.toolName, 'Bash');
  assert.deepEqual(request?.input, { command: 'rm -rf build', description: 'clean up' });
  assert.equal((codexRuntime.permissions.listPending('card-session') as unknown[]).length, 1);
  codexRuntime.permissions.resolve(request.requestId, { allow: true });
  assert.equal(await answer, 'accept');
  await running;
  assert.equal((codexRuntime.permissions.listPending('card-session') as unknown[]).length, 0);
});

// codex-parity G16: "allow for this conversation" outlives the per-message app-server.
test('Codex: a command allowed for the conversation is not asked again', async (t) => {
  const answers: string[] = [];
  const messages: any[] = [];
  const starter = async (options: CodexAppServerRunOptions): Promise<CodexAppServerRun> => ({
    events: (async function* () {
      yield { type: 'thread.started', thread_id: 'native-thread' } as never;
      answers.push(await options.onApproval({ kind: 'command', itemId: 'c1', command: 'npm test' }));
      answers.push(await options.onApproval({ kind: 'command', itemId: 'c2', command: 'npm test' }));
      answers.push(await options.onApproval({ kind: 'fileChange', itemId: 'f1', changes: [{ path: 'a.txt', kind: 'update' }] }).catch(() => 'x'));
      yield { type: 'turn.completed', usage: {} } as never;
    })(),
    threadId: 'native-thread', turnId: null, steer: async () => false, interrupt: async () => {}, close: () => {},
  });
  t.after(setCodexRunStarterForTests(starter));
  const send = (message: any) => {
    messages.push(message);
    if (message.kind !== 'permission_request') return;
    // Allow the command for the conversation; answer the file edit once only.
    const remember = message.toolName === 'Bash';
    setImmediate(() => codexRuntime.permissions?.resolve(message.requestId, { allow: true, ...(remember ? { rememberEntry: { toolName: 'Bash' } } : {}) } as never));
  };
  await codexRuntime.run('go', { sessionId: 'allow-session', permissionMode: 'default', cwd: process.cwd() }, { isWebSocketWriter: true, send }, baseContext(true));
  assert.deepEqual(answers, ['acceptForSession', 'acceptForSession', 'accept']);
  assert.equal(messages.filter((m) => m.kind === 'permission_request').length, 2, 'the second npm test was not asked');
});

test('a speed override is rechecked for the actual model on fresh and resumed turns', async (t) => {
  const seen: CodexAppServerRunOptions[] = [];
  t.after(setCodexRunStarterForTests(fakeStarter([{ type: 'turn.completed', usage: {} }], seen)));
  for (const [speed, allowed, expected] of [
    ['ultrafast', true, 'ultrafast'], ['ultrafast', false, 'default'],
    ['priority', false, 'priority'], ['default', true, 'default'],
    ['malformed', true, 'default'], [undefined, false, undefined],
  ] as const) {
    await codexRuntime.run('test', { cwd: process.cwd(), codexSpeed: speed, effort: 'ultra' }, {
      isWebSocketWriter: true, send: () => {},
    }, {
      ...baseContext(!allowed),
      getProviderModels: async () => ({
        OPTIONS: [{ value: 'test-model', label: 'Test', effort: { values: [{ value: 'ultra' }] },
          codexSpeed: { values: allowed ? ['default', 'priority', 'ultrafast'] : ['default', 'priority'], default: 'priority' } }],
        DEFAULT: 'test-model',
      }),
    });
    const action = seen.at(-1)?.action;
    assert.ok(action?.type === 'turn');
    assert.equal(action.serviceTierForTurn, expected);
    assert.equal(action.effort, 'ultra');
  }
});

test('when a session has no explicit speed, the model Settings default speed (chosen) is applied', async (t) => {
  const seen: CodexAppServerRunOptions[] = [];
  t.after(setCodexRunStarterForTests(fakeStarter([{ type: 'turn.completed', usage: {} }], seen)));
  for (const [sessionSpeed, chosen, expected] of [
    [undefined, 'default', 'default'],
    [undefined, 'priority', 'priority'],
    ['ultrafast', 'default', 'ultrafast'],
    [undefined, undefined, undefined],
  ] as const) {
    await codexRuntime.run('test', { cwd: process.cwd(), ...(sessionSpeed ? { codexSpeed: sessionSpeed } : {}) }, {
      isWebSocketWriter: true, send: () => {},
    }, {
      ...baseContext(false),
      getProviderModels: async () => ({
        OPTIONS: [{
          value: 'test-model',
          label: 'Test',
          codexSpeed: { values: ['default', 'priority', 'ultrafast'], default: 'priority', ...(chosen ? { chosen } : {}) },
        }],
        DEFAULT: 'test-model',
      }),
    });
    const action = seen.at(-1)?.action;
    assert.ok(action?.type === 'turn');
    assert.equal(action.serviceTierForTurn, expected);
  }
});
