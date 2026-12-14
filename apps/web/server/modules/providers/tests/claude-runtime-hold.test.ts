import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ClaudeSessionsProvider } from '@/modules/providers/list/claude/claude-sessions.provider.js';
import { CLAUDE_PREDEFINED_MODELS } from '@/modules/providers/list/claude/claude-models.provider.js';
import {
  listClaudeSDKBackgroundWork,
  queryClaudeSDK,
  replaceTurnClaudeSDKSession,
  stopClaudeSDKTask,
} from '@/modules/providers/list/claude/claude-runtime.provider.js';
import type { NormalizedMessage, ProviderRuntimeContext } from '@/shared/types.js';

/**
 * The runtime keeps the CLI's stdin open after a turn's `result` while the
 * turn's background work is outstanding, and lets go when that work has
 * reported. These drive `queryClaudeSDK` with a scripted SDK stream — the
 * seam is `context.createQuery` — and watch the held prompt stream: the CLI
 * exits when it ends, so "released" is the whole outcome.
 */

// The quiet window after a stopped task, shortened so a release is observable here.
process.env.CLAUDE_STOPPED_QUIET_MS = '50';
// These tests pin background-work hold semantics in isolation; idle warm-hold
// behaviour is tested separately in claude-warm-hold.test.ts.
process.env.NARU_CLAUDE_WARM_HOLD = '0';

const SESSION_ID = 'app-hold-session';
const NATIVE_ID = 'native-hold-session';

type Scripted = {
  emit: (message: Record<string, unknown>) => void;
  end: () => void;
  released: () => boolean;
  stopped: string[];
  /** When set, stop_task is recorded but never answered. */
  stopHangs: boolean;
  /** How many times the run interrupted the turn. */
  interrupts: () => number;
  /** Text of every user record the CLI read from its stdin. */
  prompts: string[];
};

/** A stand-in for the SDK query: yields what the test emits, and reads the held prompt to notice its release. */
function createScriptedQuery(): { createQuery: NonNullable<ProviderRuntimeContext['createQuery']>; script: Scripted } {
  const queue: Array<Record<string, unknown> | null> = [];
  let wake: (() => void) | null = null;
  let released = false;
  let interrupts = 0;
  const stopped: string[] = [];
  const prompts: string[] = [];

  const script: Scripted = {
    emit: (message) => { queue.push(message); wake?.(); },
    end: () => { queue.push(null); wake?.(); },
    released: () => released,
    stopped,
    stopHangs: false,
    interrupts: () => interrupts,
    prompts,
  };

  const createQuery: NonNullable<ProviderRuntimeContext['createQuery']> = ({ prompt }) => {
    void (async () => {
      for await (const record of prompt) {
        const content = (record as { message?: { content?: unknown } })?.message?.content;
        prompts.push(typeof content === 'string' ? content : JSON.stringify(content));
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
      interrupt: async () => { interrupts += 1; },
      stopTask: async (taskId: string) => {
        stopped.push(taskId);
        if (script.stopHangs) await new Promise(() => {});
      },
    });
  };

  return { createQuery, script };
}

async function withRun(
  runTest: (context: { script: Scripted; sent: NormalizedMessage[]; done: Promise<unknown> }) => Promise<void>,
): Promise<void> {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'claude-runtime-hold-'));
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
    await runTest({ script, sent, done });
    script.end();
    await done;
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

const settle = () => new Promise((resolve) => { setTimeout(resolve, 25); });

// A fixed settle can be too short on a loaded machine; the supersede tests
// wait for the run to have actually processed its turn instead.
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
const taskStarted = (taskId: string, toolUseId: string, taskType: string) => ({
  type: 'system', subtype: 'task_started', session_id: NATIVE_ID, task_id: taskId, tool_use_id: toolUseId, description: `Task ${taskId}`, task_type: taskType,
});
const taskNotification = (taskId: string, toolUseId: string, status: string) => ({
  type: 'system', subtype: 'task_notification', session_id: NATIVE_ID, task_id: taskId, tool_use_id: toolUseId, status, summary: `Task ${taskId} ${status}`, output_file: '',
});
const result = () => ({ type: 'result', subtype: 'success', session_id: NATIVE_ID, result: 'launched', duration_ms: 1, num_turns: 1 });

test('stopping the last outstanding task releases the held process', async () => {
  await withRun(async ({ script, sent, done }) => {
    script.emit(init());
    script.emit(toolUse('toolu_wf', 'Workflow', { script: 'export const meta = {}' }));
    script.emit(taskStarted('wf1', 'toolu_wf', 'local_workflow'));
    script.emit(ack('toolu_wf', 'Workflow launched in background. Task ID: wf1', { status: 'async_launched', taskId: 'wf1', taskType: 'local_workflow' }));
    script.emit(result());
    await waitFor(() => sent.some((message) => message.kind === 'complete'));

    // The turn is over for the client, the process is held for the workflow.
    assert.ok(sent.some((message) => message.kind === 'complete'));
    assert.deepEqual(listClaudeSDKBackgroundWork().map((entry) => [entry.sessionId, entry.tasks.map((task) => task.taskId)]), [[SESSION_ID, ['wf1']]]);
    assert.equal(script.released(), false, 'stdin stays open while the workflow runs');

    // The user stops it. The CLI answers with a `stopped` notification and
    // pushes no follow-up turn, so nothing else would ever end the hold.
    const stopping = stopClaudeSDKTask(SESSION_ID, 'wf1');
    // A second ✕ joins the stop under way rather than sending another (upstream #1762).
    const again = stopClaudeSDKTask(SESSION_ID, 'wf1');
    await waitFor(() => script.stopped.length > 0);
    assert.deepEqual(script.stopped, ['wf1']);
    script.emit(taskNotification('wf1', 'toolu_wf', 'stopped'));
    assert.equal(await stopping, true, 'the stop counts once the task has settled');
    assert.equal(await again, true);
    await waitFor(() => script.released());

    assert.deepEqual(listClaudeSDKBackgroundWork(), []);
    assert.equal(script.released(), true, 'the process is let go once nothing is outstanding');
    void done;
  });
});

// Upstream #1762: the CLI acknowledges stop_task even when the task keeps running.
test('a stop the CLI acknowledges without ending the task fails', async () => {
  await withRun(async ({ script, done }) => {
    script.emit(init());
    script.emit(toolUse('toolu_mon', 'Monitor', { command: 'tail -f log', description: 'watch' }));
    script.emit(taskStarted('m1', 'toolu_mon', 'local_bash'));
    script.emit(result());
    await waitFor(() => listClaudeSDKBackgroundWork().length === 1);

    await assert.rejects(stopClaudeSDKTask(SESSION_ID, 'm1', 50), /still running/);
    assert.deepEqual(script.stopped, ['m1']);
    assert.equal(listClaudeSDKBackgroundWork().length, 1, 'the task is still tracked');

    // The failed stop is not reused: another ✕ reaches the CLI again.
    await assert.rejects(stopClaudeSDKTask(SESSION_ID, 'm1', 50), /still running/);
    assert.deepEqual(script.stopped, ['m1', 'm1']);

    script.emit(taskNotification('m1', 'toolu_mon', 'stopped'));
    await settle();
    void done;
  });
});

test('a stop the CLI never answers fails at the deadline', async () => {
  await withRun(async ({ script, done }) => {
    script.emit(init());
    script.emit(toolUse('toolu_mon', 'Monitor', { command: 'tail -f log', description: 'watch' }));
    script.emit(taskStarted('m1', 'toolu_mon', 'local_bash'));
    script.emit(result());
    await waitFor(() => listClaudeSDKBackgroundWork().length === 1);

    script.stopHangs = true;
    try {
      await assert.rejects(stopClaudeSDKTask(SESSION_ID, 'm1', 50), /did not answer/);

      // The task ending still counts, answer or not.
      const stopping = stopClaudeSDKTask(SESSION_ID, 'm1');
      await waitFor(() => script.stopped.length === 2);
      script.emit(taskNotification('m1', 'toolu_mon', 'stopped'));
      assert.equal(await stopping, true);
    } finally {
      script.stopHangs = false;
    }
    await settle();
    void done;
  });
});

test('a task that reported completed keeps the hold for the turn that relays its result', async () => {
  await withRun(async ({ script }) => {
    script.emit(init());
    script.emit(toolUse('toolu_wf', 'Workflow', { script: 'export const meta = {}' }));
    script.emit(taskStarted('wf1', 'toolu_wf', 'local_workflow'));
    script.emit(ack('toolu_wf', 'Workflow launched in background. Task ID: wf1', { status: 'async_launched', taskId: 'wf1', taskType: 'local_workflow' }));
    script.emit(result());
    await settle();

    // Completed, unlike stopped, is followed by a turn the CLI pushes to relay
    // the result; closing stdin at the notification would cut it short.
    script.emit(taskNotification('wf1', 'toolu_wf', 'completed'));
    await settle();
    assert.equal(script.released(), false);

    script.emit(result());
    await settle();
    assert.equal(script.released(), true, 'the follow-up turn\'s result ends the hold');
  });
});

test('an agent that ran in the foreground and settled before the result does not hold the process', async () => {
  await withRun(async ({ script }) => {
    // An Agent call without `run_in_background` is scored as background by
    // the static rule, but the CLI ran it in the foreground: its task started
    // and settled before the turn ended. The task events know that.
    script.emit(init());
    script.emit(toolUse('toolu_agent', 'Agent', { prompt: 'Return the word FOUR', subagent_type: 'general-purpose' }));
    script.emit(taskStarted('a1', 'toolu_agent', 'local_agent'));
    script.emit(taskNotification('a1', 'toolu_agent', 'completed'));
    script.emit(ack('toolu_agent', 'FOUR', { status: 'completed', agentId: 'a1' }));
    script.emit(result());
    await waitFor(() => script.released());

    assert.deepEqual(listClaudeSDKBackgroundWork(), []);
    assert.equal(script.released(), true, 'nothing is outstanding, so nothing to hold for');
  });
});

test('a new turn stops the tasks the held process still has going before letting it go', async () => {
  // Two runs on one session, each with its own scripted CLI: the first is
  // held for a background agent, the second is the user's next message.
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'claude-runtime-hold-'));
  const first = createScriptedQuery();
  const second = createScriptedQuery();
  const sent: NormalizedMessage[] = [];
  const writer = { send: (message: NormalizedMessage) => { sent.push(message); }, userId: null };
  const sessions = new ClaudeSessionsProvider({ getLiveRunStartTime: () => null });
  const context: Omit<ProviderRuntimeContext, 'createQuery'> = {
    resolveProviderSessionId: () => null,
    resolveResumeModel: async () => undefined,
    getProviderModels: async () => CLAUDE_PREDEFINED_MODELS as never,
    normalizeMessage: (raw, sessionId) => sessions.normalizeMessage(raw, sessionId),
    isProviderInstalled: async () => true,
  };

  try {
    const firstRun = queryClaudeSDK('start an agent', { sessionId: SESSION_ID, cwd }, writer as never, { ...context, createQuery: first.createQuery });
    await settle();
    first.script.emit(init());
    first.script.emit(toolUse('toolu_agent', 'Agent', { prompt: 'sleep 90', subagent_type: 'general-purpose', run_in_background: true }));
    first.script.emit(taskStarted('a1', 'toolu_agent', 'local_agent'));
    first.script.emit(ack('toolu_agent', 'Async agent launched successfully.', { status: 'async_launched', agentId: 'a1' }));
    first.script.emit(result());
    await waitFor(() => sent.some((message) => message.kind === 'complete'));
    assert.equal(first.script.released(), false, 'the first process is held for its agent');

    // Closing stdin alone would leave the CLI waiting for the agent, so the
    // superseded process would live on next to the new one for as long as
    // the agent runs. The stop has to reach it before stdin ends, because the
    // SDK drops control requests written to an ended stdin.
    const secondRun = queryClaudeSDK('Continue', { sessionId: SESSION_ID, cwd }, writer as never, { ...context, createQuery: second.createQuery });
    await settle();
    assert.deepEqual(first.script.stopped, ['a1'], 'the held process is told to stop its agent');
    assert.equal(first.script.released(), true, 'and is then let go');
    assert.deepEqual(second.script.stopped, [], 'the new process is untouched');

    first.script.emit(taskNotification('a1', 'toolu_agent', 'stopped'));
    first.script.end();
    await firstRun;
    second.script.emit(init());
    second.script.emit(result());
    second.script.end();
    await secondRun;
    assert.deepEqual(listClaudeSDKBackgroundWork(), []);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test('a held process is still let go when stopping its tasks throws', async () => {
  // Stopping is best effort; a stop that throws on the spot must not keep the
  // held process alive or take the new turn down with it.
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'claude-runtime-hold-'));
  const first = createScriptedQuery();
  const second = createScriptedQuery();
  const sent: NormalizedMessage[] = [];
  const writer = { send: (message: NormalizedMessage) => { sent.push(message); }, userId: null };
  const sessions = new ClaudeSessionsProvider({ getLiveRunStartTime: () => null });
  const context: Omit<ProviderRuntimeContext, 'createQuery'> = {
    resolveProviderSessionId: () => null,
    resolveResumeModel: async () => undefined,
    getProviderModels: async () => CLAUDE_PREDEFINED_MODELS as never,
    normalizeMessage: (raw, sessionId) => sessions.normalizeMessage(raw, sessionId),
    isProviderInstalled: async () => true,
  };
  const throwingStop: NonNullable<ProviderRuntimeContext['createQuery']> = (options) =>
    Object.assign(first.createQuery(options), {
      stopTask: () => { throw new Error('stop failed'); },
    });

  try {
    const firstRun = queryClaudeSDK('start an agent', { sessionId: SESSION_ID, cwd }, writer as never, { ...context, createQuery: throwingStop });
    await settle();
    first.script.emit(init());
    first.script.emit(toolUse('toolu_agent', 'Agent', { prompt: 'sleep 90', subagent_type: 'general-purpose', run_in_background: true }));
    first.script.emit(taskStarted('a1', 'toolu_agent', 'local_agent'));
    first.script.emit(ack('toolu_agent', 'Async agent launched successfully.', { status: 'async_launched', agentId: 'a1' }));
    first.script.emit(result());
    await waitFor(() => sent.some((message) => message.kind === 'complete'));
    assert.equal(first.script.released(), false, 'the first process is held for its agent');

    const secondRun = queryClaudeSDK('Continue', { sessionId: SESSION_ID, cwd }, writer as never, { ...context, createQuery: second.createQuery });
    await settle();
    assert.equal(first.script.released(), true, 'the held process is let go anyway');

    first.script.end();
    await firstRun;
    second.script.emit(init());
    second.script.emit(result());
    second.script.end();
    await secondRun;
    assert.equal(second.script.released(), true, 'the new turn ran to completion');
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test('a turn whose tool emits no task events still holds on the static rule', async () => {
  await withRun(async ({ script }) => {
    script.emit(init());
    script.emit(toolUse('toolu_monitor', 'Monitor', { command: 'tail -f x', description: 'watch', timeout_ms: 1000 }));
    script.emit(ack('toolu_monitor', 'Monitor started', {}));
    script.emit(result());
    await settle();

    assert.equal(script.released(), false, 'Monitor reports no task, so the launch rule decides');
  });
});

test('naru M14: a turn the held process starts on its own is announced and gets its own complete', async () => {
  await withRun(async ({ script, sent }) => {
    const text = (body: string) => ({
      type: 'assistant', session_id: NATIVE_ID, parent_tool_use_id: null,
      message: { role: 'assistant', content: [{ type: 'text', text: body }] },
    });
    script.emit(init());
    script.emit(toolUse('toolu_bg', 'Bash', { command: 'sleep 60', run_in_background: true }));
    script.emit(taskStarted('b1', 'toolu_bg', 'local_bash'));
    script.emit(ack('toolu_bg', 'Command running in background with ID: b1', { backgroundTaskId: 'b1' }));
    script.emit(text('A-DONE'));
    script.emit(result());
    await waitFor(() => sent.some((message) => message.kind === 'complete'));
    assert.equal(sent.filter((message) => message.kind === 'turn_resumed').length, 0, 'the user turn is not a resumed one');

    // The command reports; the CLI runs a turn of its own to relay it.
    script.emit(taskNotification('b1', 'toolu_bg', 'completed'));
    await settle();
    assert.equal(sent.filter((message) => message.kind === 'turn_resumed').length, 0, 'a task event alone is not Claude working');
    script.emit(text('BG-FINISHED'));
    await waitFor(() => sent.some((message) => message.kind === 'turn_resumed'));
    const kinds = sent.map((message) => message.kind);
    assert.ok(kinds.lastIndexOf('turn_resumed') < kinds.lastIndexOf('text'), 'announced before the turn\'s first row');

    // Its result ends it with a complete of its own, and lets the process go.
    script.emit(result());
    await waitFor(() => sent.filter((message) => message.kind === 'complete').length === 2);
    await waitFor(() => script.released());
    // Only one announcement per follow-up turn.
    assert.equal(sent.filter((message) => message.kind === 'turn_resumed').length, 1);
  });
});

test('"send now" while background work runs ends only the turn, keeps the work, and runs the message next', async () => {
  await withRun(async ({ script, sent }) => {
    script.emit(init());
    script.emit(toolUse('toolu_bg', 'Bash', { command: 'deckbridge serve', run_in_background: true }));
    script.emit(taskStarted('b1', 'toolu_bg', 'local_bash'));
    script.emit(ack('toolu_bg', 'Command running in background with ID: b1', { backgroundTaskId: 'b1' }));
    script.emit(toolUse('toolu_fg', 'Bash', { command: 'sleep 30' }));
    await waitFor(() => listClaudeSDKBackgroundWork().some((entry) => entry.sessionId === SESSION_ID));

    const replaced = await replaceTurnClaudeSDKSession(SESSION_ID, 'set up the knobs', {});
    assert.ok(replaced?.uuid, 'the running turn takes the message');
    assert.equal(script.interrupts(), 1, 'the turn is interrupted');
    await waitFor(() => script.prompts.some((text) => text.includes('set up the knobs')));
    assert.deepEqual(script.stopped, [], 'no background task is stopped');

    // The interrupted turn ends: no complete — the message runs as the next turn.
    script.emit({ type: 'result', subtype: 'error_during_execution', session_id: NATIVE_ID, duration_ms: 1, num_turns: 1 });
    await settle();
    assert.equal(sent.filter((m) => m.kind === 'complete').length, 0);
    assert.equal(script.released(), false, 'the process stays up');

    // The message's own turn completes the run; the work still holds the process.
    script.emit({ type: 'assistant', session_id: NATIVE_ID, parent_tool_use_id: null, message: { role: 'assistant', content: [{ type: 'text', text: 'Knobs set.' }] } });
    script.emit(result());
    await waitFor(() => sent.some((m) => m.kind === 'complete'));
    assert.equal(sent.filter((m) => m.kind === 'complete').length, 1);
    assert.equal(script.released(), false, 'still held for the background command');
    assert.ok(listClaudeSDKBackgroundWork().some((entry) => entry.sessionId === SESSION_ID));
  });
});

test('"send now" without background work is left to the abort path', async () => {
  await withRun(async ({ script }) => {
    script.emit(init());
    script.emit(toolUse('toolu_fg', 'Bash', { command: 'sleep 30' }));
    await settle();
    assert.equal(await replaceTurnClaudeSDKSession(SESSION_ID, 'something else', {}), null);
    assert.equal(script.interrupts(), 0);
    script.emit(result());
  });
});
