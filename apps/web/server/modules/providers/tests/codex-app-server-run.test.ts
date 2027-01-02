import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';

import {
  readableCodexError,
  startCodexAppServerRun,
  toAppServerInput,
  toExecItem,
} from '@/modules/providers/list/codex/codex-app-server.run.js';
import type { CodexApprovalRequest } from '@/modules/providers/list/codex/codex-app-server.run.js';
import { parseCodexNativeCommand } from '@/modules/providers/list/codex/codex-runtime.provider.js';

type Line = { id?: number | string; method?: string; params?: any; result?: any; error?: any };

/** A fake `codex app-server`: `script(message, say)` answers what naru writes. */
function fakeServer(script: (message: Line, say: (line: Line) => void) => void) {
  const written: Line[] = [];
  const child = new EventEmitter() as EventEmitter & Partial<ChildProcess>;
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  Object.assign(child, { stdin, stdout, stderr: new PassThrough(), kill: () => { child.emit('exit', 0, null); return true; } });
  const say = (line: Line) => stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...line })}\n`);
  let buffer = '';
  stdin.on('data', (chunk) => {
    buffer += String(chunk);
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const raw = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      const message = JSON.parse(raw) as Line;
      written.push(message);
      setImmediate(() => script(message, say));
    }
  });
  return { spawnServer: () => child as ChildProcess, written };
}

const thread = { cwd: '/work', approvalPolicy: 'never', sandbox: 'danger-full-access' };
const collect = async (events: AsyncIterable<any>) => {
  const out: any[] = [];
  for await (const event of events) out.push(event);
  return out;
};

test('a turn: opens a thread, sends the input, yields exec-style events and ends with the turn', async () => {
  const { spawnServer, written } = fakeServer((message, say) => {
    if (message.method === 'initialize') say({ id: message.id, result: {} });
    if (message.method === 'thread/start') say({ id: message.id, result: { thread: { id: 'th-1' } } });
    if (message.method === 'turn/start') {
      say({ id: message.id, result: { turn: { id: 'tu-1' } } });
      say({ method: 'turn/started', params: { threadId: 'th-1', turn: { id: 'tu-1' } } });
      say({ method: 'item/completed', params: { threadId: 'th-1', item: { type: 'userMessage', id: 'u' } } });
      say({ method: 'item/started', params: { threadId: 'th-1', item: { type: 'commandExecution', id: 'c1', command: 'ls', status: 'inProgress', aggregatedOutput: null } } });
      say({ method: 'item/completed', params: { threadId: 'th-1', item: { type: 'commandExecution', id: 'c1', command: 'ls', status: 'completed', aggregatedOutput: 'a\n', exitCode: 0 } } });
      say({ method: 'item/completed', params: { threadId: 'th-1', item: { type: 'agentMessage', id: 'm1', text: 'done' } } });
      say({ method: 'thread/tokenUsage/updated', params: { threadId: 'th-1', tokenUsage: { last: { inputTokens: 10, outputTokens: 2, totalTokens: 12 }, modelContextWindow: 1000 } } });
      say({ method: 'turn/completed', params: { threadId: 'th-1', turn: { id: 'tu-1', status: 'completed' } } });
    }
  });
  const run = await startCodexAppServerRun({
    env: {}, threadId: null, thread: { ...thread, developerInstructions: 'naru', config: { mcp_servers: {} } },
    action: { type: 'turn', input: toAppServerInput('hi'), model: 'm', serviceTierForTurn: 'ultrafast' },
    onApproval: async () => 'decline', spawnServer,
  });
  const events = await collect(run.events);
  assert.deepEqual(events.map((event) => [event.type, event.item?.type ?? null]), [
    ['thread.started', null],
    ['item.started', 'command_execution'],
    ['item.completed', 'command_execution'],
    ['item.completed', 'agent_message'],
    // codex-parity G12: each token reading also moves the context meter during the turn.
    ['token.usage', null],
    ['turn.completed', null],
  ]);
  assert.equal(events[0].thread_id, 'th-1');
  assert.equal(events[2].item.aggregated_output, 'a\n');
  assert.deepEqual(events[4].usage, { input_tokens: 10, cached_input_tokens: 0, output_tokens: 2, total_tokens: 12, model_context_window: 1000 });
  const start = written.find((line) => line.method === 'thread/start');
  assert.equal(start?.params.developerInstructions, 'naru');
  assert.equal(start?.params.serviceTier, undefined);
  assert.equal(written.find((line) => line.method === 'turn/start')?.params.serviceTierForTurn, 'ultrafast');
  assert.deepEqual(written.find((line) => line.method === 'turn/start')?.params.input, [{ type: 'text', text: 'hi', text_elements: [] }]);
});

test('a goal: the run follows the turns Codex starts itself until the goal is met', async () => {
  const { spawnServer } = fakeServer((message, say) => {
    if (message.method === 'initialize') say({ id: message.id, result: {} });
    if (message.method === 'thread/resume') say({ id: message.id, result: { thread: { id: 'th-2' } } });
    if (message.method === 'thread/goal/set') {
      say({ id: message.id, result: { goal: { status: 'active' } } });
      say({ method: 'turn/started', params: { threadId: 'th-2', turn: { id: 't1' } } });
      say({ method: 'item/completed', params: { threadId: 'th-2', item: { type: 'agentMessage', id: 'a', text: 'step 1' } } });
      say({ method: 'turn/completed', params: { threadId: 'th-2', turn: { id: 't1', status: 'completed' } } });
      say({ method: 'turn/started', params: { threadId: 'th-2', turn: { id: 't2' } } });
      say({ method: 'item/completed', params: { threadId: 'th-2', item: { type: 'agentMessage', id: 'b', text: 'step 2' } } });
      say({ method: 'thread/goal/updated', params: { threadId: 'th-2', goal: { status: 'complete' } } });
      say({ method: 'turn/completed', params: { threadId: 'th-2', turn: { id: 't2', status: 'completed' } } });
    }
  });
  const run = await startCodexAppServerRun({
    env: {}, threadId: 'th-2', thread, action: { type: 'goal', objective: 'ship it' }, onApproval: async () => 'decline', spawnServer,
  });
  const events = await collect(run.events);
  assert.deepEqual(events.map((event) => event.item?.text ?? event.type), ['step 1', 'step 2', 'turn.completed']);
});

test('an approval request is asked through naru and answered with its decision', async () => {
  const asked: CodexApprovalRequest[] = [];
  let answered: Line | null = null;
  const { spawnServer } = fakeServer((message, say) => {
    if (message.method === 'initialize') say({ id: message.id, result: {} });
    if (message.method === 'thread/start') say({ id: message.id, result: { thread: { id: 'th-3' } } });
    if (message.method === 'turn/start') {
      say({ id: message.id, result: { turn: { id: 'tu' } } });
      say({ method: 'item/started', params: { threadId: 'th-3', item: { type: 'fileChange', id: 'f1', changes: [{ path: '/x/a.txt', kind: { type: 'add' } }], status: 'inProgress' } } });
      say({ id: 'req-1', method: 'item/fileChange/requestApproval', params: { threadId: 'th-3', itemId: 'f1', reason: 'write a.txt' } });
    }
    if (message.id === 'req-1' && !message.method) {
      answered = message;
      say({ method: 'turn/completed', params: { threadId: 'th-3', turn: { id: 'tu', status: 'completed' } } });
    }
  });
  const run = await startCodexAppServerRun({
    env: {}, threadId: null, thread: { ...thread, approvalPolicy: 'on-request', sandbox: 'workspace-write' },
    action: { type: 'turn', input: toAppServerInput('write') },
    onApproval: async (request) => { asked.push(request); return 'acceptForSession'; },
    spawnServer,
  });
  await collect(run.events);
  assert.deepEqual(asked, [{ kind: 'fileChange', itemId: 'f1', reason: 'write a.txt', changes: [{ path: '/x/a.txt', kind: 'add' }] }]);
  assert.deepEqual((answered as Line | null)?.result, { decision: 'acceptForSession' });
});

test('a failed turn ends the run with the readable reason', async () => {
  const { spawnServer } = fakeServer((message, say) => {
    if (message.method === 'initialize') say({ id: message.id, result: {} });
    if (message.method === 'thread/start') say({ id: message.id, result: { thread: { id: 'th-4' } } });
    if (message.method === 'turn/start') {
      say({ id: message.id, result: { turn: { id: 'tu' } } });
      const apiError = JSON.stringify({ type: 'error', status: 400, error: { message: "The 'x' model is not supported", code: 'model_not_found', subreason: 'model_not_in_accessible_catalog' } });
      say({ method: 'error', params: { threadId: 'th-4', willRetry: false, error: { message: apiError } } });
      say({ method: 'turn/completed', params: { threadId: 'th-4', turn: { id: 'tu', status: 'failed', error: { message: apiError } } } });
    }
  });
  const run = await startCodexAppServerRun({ env: {}, threadId: null, thread, action: { type: 'turn', input: toAppServerInput('x') }, onApproval: async () => 'decline', spawnServer });
  const events = await collect(run.events);
  assert.deepEqual(events.map((event) => event.item?.type ?? event.type), ['thread.started', 'error', 'turn.failed']);
  assert.equal(events[1].item.message, "The 'x' model is not supported (model_not_found model_not_in_accessible_catalog)");
});

test('app-server items map to the exec items the chat already draws', () => {
  assert.deepEqual(toExecItem({ type: 'reasoning', id: 'r', summary: [], content: [] }), null);
  assert.deepEqual(toExecItem({ type: 'reasoning', id: 'r', summary: ['think'], content: [] }), { id: 'r', type: 'reasoning', text: 'think' });
  assert.deepEqual(toExecItem({ type: 'mcpToolCall', id: 'm', server: 'naru', tool: 'send_file', arguments: { path: 'a' }, status: 'completed', result: { ok: 1 } }),
    { id: 'm', type: 'mcp_tool_call', server: 'naru', tool: 'send_file', arguments: { path: 'a' }, result: { ok: 1 }, error: undefined, status: 'completed' });
  assert.equal(toExecItem({ type: 'plan', id: 'p', text: '1. do' })?.text, '<proposed_plan>\n1. do\n</proposed_plan>');
  assert.equal(toExecItem({ type: 'exitedReviewMode', id: 'v', review: 'Looks fine.' })?.text, 'Looks fine.');
  assert.equal(toExecItem({ type: 'userMessage', id: 'u' }), null);
  assert.equal(readableCodexError('plain'), 'plain');
});

test('Codex native commands: /goal, /compact, /review targets, /status; other slashes are text', () => {
  assert.deepEqual(parseCodexNativeCommand('/goal finish the docs'), { type: 'goal', objective: 'finish the docs' });
  assert.deepEqual(parseCodexNativeCommand('/goal'), { type: 'info', name: 'goal', arg: '' });
  assert.deepEqual(parseCodexNativeCommand('/goal clear'), { type: 'info', name: 'goal', arg: 'clear' });
  assert.deepEqual(parseCodexNativeCommand('/compact'), { type: 'compact' });
  assert.deepEqual(parseCodexNativeCommand('/review'), { type: 'review', target: { type: 'uncommittedChanges' } });
  assert.deepEqual(parseCodexNativeCommand('/review commit abc1234'), { type: 'review', target: { type: 'commit', sha: 'abc1234' } });
  assert.deepEqual(parseCodexNativeCommand('/review focus on security'), { type: 'review', target: { type: 'custom', instructions: 'focus on security' } });
  assert.deepEqual(parseCodexNativeCommand('/status'), { type: 'info', name: 'status', arg: '' });
  assert.equal(parseCodexNativeCommand('/goals are nice'), null);
  assert.equal(parseCodexNativeCommand('/Users/me/a.txt 읽어 줘'), null);
  assert.equal(parseCodexNativeCommand('please /compact'), null);
});

// codex-parity step 2: the experimental API, plan mode, Codex's questions and MCP forms.
test('plan mode: experimental API on, collaborationMode plan with the model, naru instructions kept', async () => {
  const { spawnServer, written } = fakeServer((message, say) => {
    if (message.method === 'initialize') say({ id: message.id, result: {} });
    if (message.method === 'thread/start') say({ id: message.id, result: { thread: { id: 'th-p' } } });
    if (message.method === 'turn/start') {
      say({ id: message.id, result: { turn: { id: 'tp' } } });
      say({ method: 'turn/completed', params: { threadId: 'th-p', turn: { id: 'tp', status: 'completed' } } });
    }
  });
  const run = await startCodexAppServerRun({
    env: {}, threadId: null, thread, spawnServer,
    action: { type: 'turn', input: toAppServerInput('plan it'), model: 'gpt-6-luna', effort: 'high', plan: true },
    onApproval: async () => 'decline',
  });
  await collect(run.events);
  assert.deepEqual(written.find((m) => m.method === 'initialize')?.params?.capabilities, { experimentalApi: true });
  assert.deepEqual(written.find((m) => m.method === 'turn/start')?.params?.collaborationMode, {
    mode: 'plan', settings: { model: 'gpt-6-luna', reasoning_effort: 'high', developer_instructions: null },
  });
});

test('a normal turn sends no collaborationMode', async () => {
  const { spawnServer, written } = fakeServer((message, say) => {
    if (message.method === 'initialize') say({ id: message.id, result: {} });
    if (message.method === 'thread/start') say({ id: message.id, result: { thread: { id: 'th-n' } } });
    if (message.method === 'turn/start') {
      say({ id: message.id, result: { turn: { id: 'tn' } } });
      say({ method: 'turn/completed', params: { threadId: 'th-n', turn: { id: 'tn', status: 'completed' } } });
    }
  });
  const run = await startCodexAppServerRun({
    env: {}, threadId: null, thread, spawnServer,
    action: { type: 'turn', input: toAppServerInput('go'), model: 'gpt-6-luna' },
    onApproval: async () => 'decline',
  });
  await collect(run.events);
  assert.equal(written.find((m) => m.method === 'turn/start')?.params?.collaborationMode, undefined);
});

test("Codex's question and an MCP form are answered through naru's handlers", async () => {
  const asked: any[] = [];
  const { spawnServer, written } = fakeServer((message, say) => {
    if (message.method === 'initialize') say({ id: message.id, result: {} });
    if (message.method === 'thread/start') say({ id: message.id, result: { thread: { id: 'th-q' } } });
    if (message.method === 'turn/start') {
      say({ id: message.id, result: { turn: { id: 'tq' } } });
      say({ id: 900, method: 'item/tool/requestUserInput', params: { threadId: 'th-q', turnId: 'tq', itemId: 'i1', isBlocking: true, questions: [{ id: 'lib', header: 'Library', question: 'Which library?', options: [{ label: 'Tailwind', description: '' }] }] } });
      say({ id: 901, method: 'mcpServer/elicitation/request', params: { threadId: 'th-q', serverName: 'srv', mode: 'form', message: 'Pick', requestedSchema: { type: 'object', properties: {} } } });
    }
    if (message.id === 901 && !message.method) say({ method: 'turn/completed', params: { threadId: 'th-q', turn: { id: 'tq', status: 'completed' } } });
  });
  const run = await startCodexAppServerRun({
    env: {}, threadId: null, thread, spawnServer,
    action: { type: 'turn', input: toAppServerInput('ask me') },
    onApproval: async () => 'decline',
    onUserInput: async (params) => { asked.push(params); return { answers: { lib: { answers: ['Tailwind'] } } }; },
    onMcpElicitation: async () => ({ action: 'cancel', content: null }),
  });
  await collect(run.events);
  assert.equal(asked[0]?.questions?.[0]?.id, 'lib');
  assert.deepEqual(written.find((m) => m.id === 900)?.result, { answers: { lib: { answers: ['Tailwind'] } } });
  assert.deepEqual(written.find((m) => m.id === 901)?.result, { action: 'cancel', content: null });
});

test('a live file change keeps its diff', () => {
  const item = toExecItem({ type: 'fileChange', id: 'f1', status: 'completed', changes: [{ path: 'a.txt', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-old\n+new\n' }] });
  assert.equal(item?.changes?.[0]?.diff, '@@ -1 +1 @@\n-old\n+new\n');
});
