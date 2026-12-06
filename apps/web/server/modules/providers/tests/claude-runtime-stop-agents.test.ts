import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ClaudeSessionsProvider } from '@/modules/providers/list/claude/claude-sessions.provider.js';
import { CLAUDE_PREDEFINED_MODELS } from '@/modules/providers/list/claude/claude-models.provider.js';
import {
  abortClaudeSDKSession,
  continueHeldClaudeSDKSession,
  listClaudeSDKBackgroundWork,
  queryClaudeSDK,
  stopClaudeSDKBackgroundWork,
} from '@/modules/providers/list/claude/claude-runtime.provider.js';
import type { NormalizedMessage, ProviderRuntimeContext } from '@/shared/types.js';

/**
 * naru: the stop button stops background agents along with the turn, and a
 * message sent while they run does not. Same scripted-SDK seam as
 * claude-runtime-hold.test.ts, plus a record of what reached the CLI's stdin.
 */

// The quiet window after a stopped task, shortened so a release is observable here.
process.env.CLAUDE_STOPPED_QUIET_MS = '50';

const SESSION_ID = 'app-stop-agents-session';
const NATIVE_ID = 'native-stop-agents-session';

type Scripted = {
  emit: (message: Record<string, unknown>) => void;
  end: () => void;
  released: () => boolean;
  stopped: string[];
  prompts: Array<Record<string, any>>;
};

function createScriptedQuery(): { createQuery: NonNullable<ProviderRuntimeContext['createQuery']>; script: Scripted } {
  const queue: Array<Record<string, unknown> | null> = [];
  let wake: (() => void) | null = null;
  let released = false;
  const stopped: string[] = [];
  const prompts: Array<Record<string, any>> = [];

  const script: Scripted = {
    emit: (message) => { queue.push(message); wake?.(); },
    end: () => { queue.push(null); wake?.(); },
    released: () => released,
    stopped,
    prompts,
  };

  const createQuery: NonNullable<ProviderRuntimeContext['createQuery']> = ({ prompt }) => {
    void (async () => {
      for await (const message of prompt) {
        prompts.push(message as Record<string, any>);
      }
      released = true;
    })();

    const iterator = (async function* () {
      for (;;) {
        if (queue.length === 0) {
          await new Promise<void>((resolve) => { wake = resolve; });
          wake = null;
          continue;
        }
        const next = queue.shift();
        if (next === null || next === undefined) {
          return;
        }
        yield next;
      }
    })();

    return Object.assign(iterator, {
      interrupt: async () => {},
      stopTask: async (taskId: string) => { stopped.push(taskId); },
    });
  };

  return { createQuery, script };
}

async function withRun(
  runTest: (context: { script: Scripted; sent: NormalizedMessage[] }) => Promise<void>,
): Promise<void> {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'claude-runtime-stop-agents-'));
  const { createQuery, script } = createScriptedQuery();
  const sent: NormalizedMessage[] = [];
  const writer = { send: (message: NormalizedMessage) => { sent.push(message); }, userId: null };
  const sessions = new ClaudeSessionsProvider({ getLiveRunStartTime: () => null });
  const context: ProviderRuntimeContext = {
    resolveProviderSessionId: () => null,
    resolveResumeModel: async () => undefined,
    getProviderModels: async () => CLAUDE_PREDEFINED_MODELS as never,
    normalizeMessage: (raw, sessionId) => sessions.normalizeMessage(raw, sessionId),
    isProviderInstalled: async () => true,
    createQuery,
  };

  try {
    const done = queryClaudeSDK('hello', { sessionId: SESSION_ID, cwd }, writer as never, context);
    await runTest({ script, sent });
    script.end();
    await done;
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

const settle = () => new Promise((resolve) => { setTimeout(resolve, 25); });

async function waitFor(condition: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200 && !condition(); attempt += 1) {
    await settle();
  }
  assert.ok(condition(), 'condition never became true');
}

const init = () => ({ type: 'system', subtype: 'init', session_id: NATIVE_ID });
const toolUse = (id: string, name: string, input: Record<string, unknown>) => ({
  type: 'assistant', session_id: NATIVE_ID, parent_tool_use_id: null,
  message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] },
});
const ack = (id: string, text: string, toolUseResult: Record<string, unknown>) => ({
  type: 'user', session_id: NATIVE_ID, parent_tool_use_id: null,
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] },
  tool_use_result: toolUseResult,
});
const taskStarted = (taskId: string, toolUseId: string) => ({
  type: 'system', subtype: 'task_started', session_id: NATIVE_ID, task_id: taskId, tool_use_id: toolUseId, description: `Task ${taskId}`, task_type: 'local_agent',
});
const taskNotification = (taskId: string, toolUseId: string, status: string) => ({
  type: 'system', subtype: 'task_notification', session_id: NATIVE_ID, task_id: taskId, tool_use_id: toolUseId, status, summary: `Task ${taskId} ${status}`, output_file: '',
});
const result = () => ({ type: 'result', subtype: 'success', session_id: NATIVE_ID, result: 'ok', duration_ms: 1, num_turns: 1 });

/** Starts two background agents in the current turn. */
function launchAgents(script: Scripted) {
  script.emit(init());
  for (const id of ['a1', 'a2']) {
    script.emit(toolUse(`toolu_${id}`, 'Agent', { prompt: 'work', subagent_type: 'general-purpose', run_in_background: true }));
    script.emit(taskStarted(id, `toolu_${id}`));
    script.emit(ack(`toolu_${id}`, 'Async agent launched successfully.', { status: 'async_launched', agentId: id }));
  }
}

const completes = (sent: NormalizedMessage[]) => sent.filter((message) => message.kind === 'complete').length;

test('the stop button mid-turn stops the background agents before letting the process go', async () => {
  await withRun(async ({ script }) => {
    launchAgents(script);
    await waitFor(() => listClaudeSDKBackgroundWork().length === 1);

    assert.equal(await abortClaudeSDKSession(SESSION_ID), true);
    assert.deepEqual(script.stopped, ['a1', 'a2']);
    await waitFor(() => script.released());
  });
});

test('a message replacing the turn leaves the background agents running', async () => {
  await withRun(async ({ script }) => {
    launchAgents(script);
    await waitFor(() => listClaudeSDKBackgroundWork().length === 1);

    assert.equal(await abortClaudeSDKSession(SESSION_ID, { keepBackgroundWork: true }), true);
    assert.deepEqual(script.stopped, []);
  });
});

test('the stop button after the turn ended stops the agents it left running', async () => {
  await withRun(async ({ script, sent }) => {
    launchAgents(script);
    script.emit(result());
    await waitFor(() => completes(sent) === 1);
    assert.equal(script.released(), false, 'held for the agents');

    assert.equal(await stopClaudeSDKBackgroundWork(SESSION_ID), true);
    assert.deepEqual(script.stopped, ['a1', 'a2']);

    script.emit(taskNotification('a1', 'toolu_a1', 'stopped'));
    script.emit(taskNotification('a2', 'toolu_a2', 'stopped'));
    await waitFor(() => script.released());
    assert.deepEqual(listClaudeSDKBackgroundWork(), []);
    assert.equal(await stopClaudeSDKBackgroundWork(SESSION_ID), false, 'nothing left to stop');
  });
});

test('a message sent while agents run is a turn of the same process, and the agents keep going', async () => {
  await withRun(async ({ script, sent }) => {
    launchAgents(script);
    script.emit(result());
    await waitFor(() => completes(sent) === 1);

    const continued = await continueHeldClaudeSDKSession(SESSION_ID, 'how is it going?');
    assert.ok(continued, 'the held process takes the message');
    await waitFor(() => script.prompts.length === 2);
    assert.equal(script.prompts[1].uuid, continued.uuid);
    assert.equal(script.stopped.length, 0, 'no agent was stopped');
    assert.equal(script.released(), false);

    // An agent stopping mid-turn must not close stdin under the new turn.
    script.emit(taskNotification('a1', 'toolu_a1', 'stopped'));
    await settle();
    assert.equal(script.released(), false);

    // That turn ends with a complete of its own; a2 still runs, so the hold stays.
    script.emit(result());
    await waitFor(() => completes(sent) === 2);
    assert.equal(script.released(), false);
    assert.deepEqual(listClaudeSDKBackgroundWork().map((entry) => entry.tasks.map((task) => task.taskId)), [['a2']]);

    // a2 reports in through the turn the CLI pushes; then the process is let go.
    script.emit(taskNotification('a2', 'toolu_a2', 'completed'));
    script.emit(result());
    await waitFor(() => script.released());
    assert.equal(completes(sent), 2, 'the relay turn is not reported as another complete');
  });
});

test('with nothing outstanding there is no held process to continue', async () => {
  await withRun(async ({ script, sent }) => {
    script.emit(init());
    script.emit(result());
    await waitFor(() => completes(sent) === 1);

    assert.equal(await continueHeldClaudeSDKSession(SESSION_ID, 'next'), null);
  });
});

test('a turn still running is not continued as held (that is a steer)', async () => {
  await withRun(async ({ script }) => {
    launchAgents(script);
    await waitFor(() => listClaudeSDKBackgroundWork().length === 1);

    assert.equal(await continueHeldClaudeSDKSession(SESSION_ID, 'next'), null);
    script.emit(result());
  });
});

test('a stopped task\'s relay turn is not cut short by closing stdin', async () => {
  process.env.CLAUDE_STOPPED_QUIET_MS = '400';
  try {
    await withRun(async ({ script, sent }) => {
      launchAgents(script);
      script.emit(result());
      await waitFor(() => completes(sent) === 1);

      await stopClaudeSDKBackgroundWork(SESSION_ID);
      script.emit(taskNotification('a1', 'toolu_a1', 'stopped'));
      script.emit(taskNotification('a2', 'toolu_a2', 'stopped'));
      await settle();
      // The CLI may now run a turn relaying the stop; stdin must still be open for it.
      assert.equal(script.released(), false);

      script.emit({ type: 'assistant', session_id: NATIVE_ID, parent_tool_use_id: null, message: { role: 'assistant', content: [{ type: 'text', text: 'stopped' }] } });
      script.emit(result());
      await waitFor(() => script.released());
      assert.equal(completes(sent), 1, 'the relay turn is not another complete');
    });
  } finally {
    process.env.CLAUDE_STOPPED_QUIET_MS = '50';
  }
});

test('with no relay turn the process is let go after the quiet window', async () => {
  await withRun(async ({ script, sent }) => {
    launchAgents(script);
    script.emit(result());
    await waitFor(() => completes(sent) === 1);

    await stopClaudeSDKBackgroundWork(SESSION_ID);
    script.emit(taskNotification('a1', 'toolu_a1', 'stopped'));
    script.emit(taskNotification('a2', 'toolu_a2', 'stopped'));
    await waitFor(() => script.released());
  });
});
