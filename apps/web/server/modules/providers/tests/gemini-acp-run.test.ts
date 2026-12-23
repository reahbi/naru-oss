import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';

import { acpToolOutputText, startAcpRun } from '@/modules/providers/list/gemini/gemini-acp.run.js';
import { buildAcpElicitationResponse, parseAcpElicitation } from '@/modules/providers/list/gemini/gemini-acp-elicitation.js';
import { createAcpMessageMapper, geminiRuntime } from '@/modules/providers/list/gemini/gemini-runtime.provider.js';

type Line = { id?: number | string; method?: string; params?: any; result?: any; error?: any };

/** A fake `agy acp`: `script(message, say)` answers what naru writes. */
function fakeAgy(script: (message: Line, say: (line: Line) => void) => void) {
  const written: Line[] = [];
  const child = new EventEmitter() as EventEmitter & Partial<ChildProcess>;
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  Object.assign(child, { stdin, stdout, stderr: new PassThrough(), kill: () => { setImmediate(() => child.emit('exit', 0, null)); return true; } });
  const say = (line: Line) => stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...line })}\n`);
  let buffer = '';
  stdin.on('data', (chunk) => {
    buffer += String(chunk);
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const message = JSON.parse(buffer.slice(0, index)) as Line;
      buffer = buffer.slice(index + 1);
      written.push(message);
      setImmediate(() => script(message, say));
    }
  });
  return { spawnServer: () => child as ChildProcess, written };
}

const update = (sessionUpdate: string, extra: Record<string, unknown> = {}) => ({ method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate, ...extra } } });
const base = {
  cliPath: 'agy', env: {}, cwd: '/work', mcpServers: [], systemAppend: 'naru says hi', modeId: 'default', modelIds: ['gemini-4-neon-low', 'gemini-4-neon'],
  prompt: [{ type: 'text', text: 'hello' }],
};

test('a run: opens the conversation with naru\'s instructions, sets mode and model, passes updates on, ends with the prompt', async () => {
  const updates: any[] = [];
  const { spawnServer, written } = fakeAgy((message, say) => {
    if (message.method === 'initialize') say({ id: message.id, result: { protocolVersion: 1 } });
    if (message.method === 'session/new') say({ id: message.id, result: { sessionId: 's1' } });
    if (message.method === 'session/set_mode') say({ id: message.id, result: {} });
    // The first model name is refused; the run falls back to the next.
    if (message.method === 'session/set_model') say(message.params.modelId === 'gemini-4-neon-low' ? { id: message.id, error: { message: 'unknown model' } } : { id: message.id, result: {} });
    if (message.method === 'session/prompt') {
      say(update('agent_message_chunk', { content: { type: 'text', text: 'hi' } }));
      say({ id: message.id, result: { stopReason: 'end_turn', usage: { totalTokens: 10 } } });
    }
  });
  const run = await startAcpRun({ ...base, resumeId: null, onUpdate: (u) => updates.push(u), onPermission: async () => null, spawnServer });
  assert.equal(run.sessionId, 's1');
  assert.deepEqual(await run.done, { stopReason: 'end_turn', usage: { totalTokens: 10 } });
  assert.equal(updates[0].sessionUpdate, 'agent_message_chunk');
  const opened = written.find((line) => line.method === 'session/new');
  assert.deepEqual(opened?.params._meta, { antigravity: { systemPrompt: { append: 'naru says hi' } } });
  assert.deepEqual(written.filter((line) => line.method === 'session/set_model').map((line) => line.params.modelId), ['gemini-4-neon-low', 'gemini-4-neon']);
  run.close();
});

test('a permission request is answered with the option naru picks; a steer is a second prompt the run then follows', async () => {
  let answered: Line | null = null;
  const prompts: number[] = [];
  const { spawnServer, written } = fakeAgy((message, say) => {
    if (message.method === 'initialize') say({ id: message.id, result: {} });
    if (message.method === 'session/resume') say({ id: message.id, result: {} });
    if (message.method === 'session/set_mode') say({ id: message.id, result: {} });
    if (message.method === 'session/prompt') {
      prompts.push(Number(message.id));
      if (prompts.length === 1) {
        say({ id: 'p-1', method: 'session/request_permission', params: { sessionId: 's1', toolCall: { name: 'run_command', args: { CommandLine: 'ls' } }, options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }] } });
      } else {
        // agy ends the first prompt when a second arrives and carries on under the second.
        say({ id: prompts[0], result: { stopReason: 'end_turn' } });
        setTimeout(() => say({ id: message.id, result: { stopReason: 'end_turn' } }), 20);
      }
    }
    if (message.id === 'p-1' && !message.method) answered = message;
  });
  const run = await startAcpRun({ ...base, modelIds: [], resumeId: 's1', onUpdate: () => {}, onPermission: async (request) => (request.toolCall.name === 'run_command' ? 'deny' : null), spawnServer });
  await new Promise((resolve) => setTimeout(resolve, 20));
  const resumed = written.find((line) => line.method === 'session/resume');
  assert.equal(resumed?.params._meta, undefined, 'session/resume must not resend systemPrompt.append and duplicate instructions');
  assert.deepEqual((answered as Line | null)?.result, { outcome: { outcome: 'selected', optionId: 'deny' } });
  assert.equal(await run.steer([{ type: 'text', text: 'also this' }]), true);
  assert.equal((await run.done).stopReason, 'end_turn');
  assert.equal(prompts.length, 2);
  run.close();
});

test('cancel sends session/cancel and the run ends as cancelled', async () => {
  const seen: string[] = [];
  const { spawnServer } = fakeAgy((message, say) => {
    if (message.method) seen.push(message.method);
    if (message.method === 'initialize') say({ id: message.id, result: {} });
    if (message.method === 'session/new') say({ id: message.id, result: { sessionId: 's1' } });
    if (message.method === 'session/set_mode') say({ id: message.id, result: {} });
    if (message.method === 'session/cancel') say({ id: 4, result: { stopReason: 'cancelled' } });
  });
  const run = await startAcpRun({ ...base, modelIds: [], resumeId: null, onUpdate: () => {}, onPermission: async () => null, spawnServer });
  await run.cancel();
  assert.equal((await run.done).stopReason, 'cancelled');
  assert.ok(seen.includes('session/cancel'));
});

test('ACP updates become the chat rows history draws: text, tool card with its result, context, commands', () => {
  const commands: unknown[] = [];
  const windows: number[] = [];
  const mapper = createAcpMessageMapper({
    runKey: 'r',
    sessionId: () => 'app-1',
    onCommands: (list: unknown[]) => commands.push(...list),
    onContextWindow: (size: number) => windows.push(size),
  });
  const rows = [
    ...mapper.map({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '보겠습니다.' } }),
    ...mapper.map({ sessionUpdate: 'tool_call', toolCallId: 't1', name: 'run_command', args: { CommandLine: 'ls' }, status: 'in_progress' }),
    ...mapper.map({ sessionUpdate: 'tool_call_update', toolCallId: 't1', name: 'run_command', status: 'pending' }),
    ...mapper.map({ sessionUpdate: 'tool_call_update', toolCallId: 't1', name: 'run_command', status: 'completed', rawOutput: { output: 'Created At: x\nCompleted At: y\nCommand exited with code 0.\n\nCommand output:\na.txt\n' } }),
    ...mapper.map({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '끝.' } }),
    ...mapper.map({ sessionUpdate: 'usage_update', used: 1200, size: 1048576 }),
    ...mapper.map({ sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'goal' }] }),
    ...mapper.end(),
  ];
  assert.deepEqual(rows.map((row: any) => [row.kind, row.id ?? null]), [
    ['stream_delta', 'acp_r_msg_0'],
    ['stream_end', rows[1].id],
    ['tool_use', 't1'],
    ['tool_result', 't1_result'],
    ['stream_delta', 'acp_r_msg_1'],
    ['status', rows[5].id],
    ['stream_end', rows[6].id],
  ]);
  assert.equal((rows[2] as any).toolName, 'Bash');
  assert.deepEqual((rows[2] as any).toolInput, { command: 'ls' });
  assert.ok(!String((rows[3] as any).content).includes('Created At'), 'agy\'s timing header is left out');
  assert.deepEqual((rows[5] as any).tokenBudget, { used: 1200, total: 1048576, autoCompactAt: 512_000, autoCompactEstimated: true });
  assert.deepEqual(windows, [1048576]);
  assert.equal((rows[0] as any).sessionId, 'app-1');
  assert.deepEqual(commands, [{ name: 'goal' }]);
  assert.equal(mapper.sawTool, true);
});

test('agy\'s ACP names for MCP calls read as naru\'s (cards and auto-allow know them)', async () => {
  const { mapAgyToolCall } = await import('@/modules/providers/list/gemini/gemini-sessions.provider.js');
  assert.deepEqual(mapAgyToolCall('mcp_naru_send_file', { path: 'a.txt' }), { toolName: 'mcp__naru__send_file', toolInput: { path: 'a.txt' } });
  assert.deepEqual(mapAgyToolCall('mcp_naru_schedule_message', { in_minutes: 3 }), { toolName: 'mcp__naru__schedule_message', toolInput: { in_minutes: 3 } });
  assert.equal(mapAgyToolCall('mcp_aside_browser_profiles', {}).toolName, 'mcp__aside__browser_profiles');
});

test('a tool call\'s output is read from rawOutput or its content', () => {
  assert.equal(acpToolOutputText({ rawOutput: 'plain' }), 'plain');
  assert.equal(acpToolOutputText({ rawOutput: { output: 'out', exit_code: 0 } }), 'out');
  assert.equal(acpToolOutputText({ content: [{ type: 'content', content: { type: 'text', text: 'from content' } }] }), 'from content');
});

test('thought chunks accumulate within one step and get a new id after a tool call', () => {
  const mapper = createAcpMessageMapper({ runKey: 't', sessionId: () => 'app-1' });
  const rows = [
    ...mapper.map({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Step 1 ' } }),
    ...mapper.map({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'reasoning.' } }),
    ...mapper.map({ sessionUpdate: 'tool_call', toolCallId: 'c1', name: 'read_file', args: { Path: '/a.txt' }, status: 'in_progress' }),
    ...mapper.map({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', name: 'read_file', status: 'completed', rawOutput: 'ok' }),
    ...mapper.map({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Step 2 reasoning.' } }),
    ...mapper.map({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done.' } }),
    ...mapper.end(),
  ];
  const thoughts = rows.filter((row: any) => row.kind === 'thinking');
  assert.deepEqual(
    thoughts.map((row: any) => [row.id, row.content]),
    [
      ['acp_t_thought_0', 'Step 1 '],
      ['acp_t_thought_0', 'Step 1 reasoning.'],
      ['acp_t_thought_1', 'Step 2 reasoning.'],
    ],
  );
});

test('thought chunk closes an open text segment so multi-step text matches transcript boundaries', () => {
  const mapper = createAcpMessageMapper({ runKey: 'seg', sessionId: () => 'app-1' });
  const rows = [
    ...mapper.map({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Part 1.' } }),
    ...mapper.map({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Next step thought.' } }),
    ...mapper.map({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Part 2.' } }),
    ...mapper.end(),
  ];
  assert.deepEqual(
    rows.map((row: any) => [row.kind, row.kind === 'stream_end' ? 'stream_end_*' : (row.id ?? null), row.content ?? null]),
    [
      ['stream_delta', 'acp_seg_msg_0', 'Part 1.'],
      ['stream_end', 'stream_end_*', null],
      ['thinking', 'acp_seg_thought_0', 'Next step thought.'],
      ['stream_delta', 'acp_seg_msg_1', 'Part 2.'],
      ['stream_end', 'stream_end_*', null],
    ],
  );
});

test('tool_call_update fills in missing args on the same tool_use id and suppresses duplicate plan TodoWrite', () => {
  const mapper = createAcpMessageMapper({ runKey: 'tu', sessionId: () => 'app-1' });
  const rows = [
    ...mapper.map({ sessionUpdate: 'tool_call', toolCallId: 'c1', name: 'read_file', rawInput: {}, status: 'pending' }),
    ...mapper.map({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', name: 'read_file', rawInput: { Path: '/tmp/a.txt' }, status: 'in_progress' }),
    ...mapper.map({ sessionUpdate: 'tool_call', toolCallId: 'c2', name: 'update_steps', rawInput: { steps: [{ title: 'Check', status: 'in_progress' }] }, status: 'in_progress' }),
    ...mapper.map({ sessionUpdate: 'plan', entries: [{ content: 'Check', status: 'in_progress' }] }),
  ];
  const toolUses = rows.filter((row: any) => row.kind === 'tool_use');
  assert.deepEqual(
    toolUses.map((row: any) => [row.id, row.toolName, row.toolInput]),
    [
      ['c1', 'Read', { file_path: '' }],
      ['c1', 'Read', { file_path: '/tmp/a.txt' }],
      ['c2', 'TodoWrite', { todos: [{ content: 'Check', status: 'in_progress' }] }],
    ],
  );
});

test('ACP run advertises form elicitation and forwards elicitation/create requests and replies', async () => {
  let reply: Line | null = null;
  const { spawnServer, written } = fakeAgy((message, say) => {
    if (message.method === 'initialize') say({ id: message.id, result: { protocolVersion: 1 } });
    if (message.method === 'session/new') say({ id: message.id, result: { sessionId: 's1' } });
    if (message.method === 'session/set_mode') say({ id: message.id, result: {} });
    if (message.method === 'session/prompt') {
      say({
        id: 'elicit-1',
        method: 'elicitation/create',
        params: {
          sessionId: 's1',
          toolCallId: 'call_q1',
          mode: 'form',
          message: 'The agent has 1 question.',
          requestedSchema: {
            type: 'object',
            properties: {
              q1: {
                type: 'string',
                title: 'Pick a color?',
                oneOf: [{ const: '1', title: 'Red' }, { const: '2', title: 'Blue' }],
              },
              q1_other: { type: 'string', title: 'Other' },
            },
          },
        },
      });
    }
    if (message.id === 'elicit-1' && !message.method) {
      reply = message;
      say({ id: 4, result: { stopReason: 'end_turn' } });
    }
  });

  const run = await startAcpRun({
    ...base,
    modelIds: [],
    resumeId: null,
    onUpdate: () => {},
    onPermission: async () => null,
    onElicitation: async (request) => {
      const parsed = parseAcpElicitation(request)!;
      return buildAcpElicitationResponse(parsed, {
        allow: true,
        updatedInput: { ...parsed.toolInput, answers: { 'Pick a color?': 'Blue' } },
      }).response;
    },
    spawnServer,
  });

  assert.equal((await run.done).stopReason, 'end_turn');
  const initMsg = written.find((line) => line.method === 'initialize');
  assert.deepEqual(initMsg?.params?.clientCapabilities?.elicitation, { form: {} });
  assert.deepEqual((reply as Line | null)?.result, { action: 'accept', content: { q1: '2' } });
  run.close();
});

test('parseAcpElicitation and buildAcpElicitationResponse handle single, multi, comma labels, Other, skip and cancel', () => {
  const parsed = parseAcpElicitation({
    mode: 'form',
    message: 'The agent has 2 questions.',
    requestedSchema: {
      type: 'object',
      properties: {
        q2: {
          type: 'array',
          title: 'Pick fruits?',
          items: {
            anyOf: [
              { const: '1', title: 'Apple, red' },
              { const: '2', title: 'Banana' },
            ],
          },
        },
        q2_other: { type: 'string', title: 'Other' },
        q1: {
          type: 'string',
          title: 'Pick a color?',
          oneOf: [
            { const: '1', title: 'Red' },
            { const: '2', title: 'Blue' },
          ],
        },
        q1_other: { type: 'string', title: 'Other' },
      },
    },
  });

  assert.ok(parsed);
  assert.deepEqual(parsed.toolInput, {
    questions: [
      { question: 'Pick a color?', options: [{ label: 'Red' }, { label: 'Blue' }] },
      { question: 'Pick fruits?', options: [{ label: 'Apple, red' }, { label: 'Banana' }], multiSelect: true },
    ],
  });

  // Single free-form Other + multi option (with comma in label) + multi Other
  const accepted = buildAcpElicitationResponse(parsed, {
    allow: true,
    updatedInput: {
      answers: {
        'Pick a color?': 'Forest Green',
        'Pick fruits?': 'Apple, red, Banana, Mango',
      },
    },
  });
  assert.deepEqual(accepted.response, {
    action: 'accept',
    content: { q1_other: 'Forest Green', q2: ['1', '2'], q2_other: 'Mango' },
  });
  assert.deepEqual(accepted.answers, {
    'Pick a color?': 'Forest Green',
    'Pick fruits?': 'Apple, red, Banana, Mango',
  });

  // Skip (empty answers), decline, cancel, and unsupported mode
  assert.deepEqual(buildAcpElicitationResponse(parsed, { allow: true, updatedInput: { answers: {} } }).response, {
    action: 'accept',
    content: {},
  });
  assert.deepEqual(buildAcpElicitationResponse(parsed, { allow: false }).response, { action: 'decline' });
  assert.deepEqual(buildAcpElicitationResponse(parsed, null).response, { action: 'cancel' });
  assert.equal(parseAcpElicitation({ mode: 'url', requestedSchema: {} }), null);
});

test('ACP message mapper attaches remembered AskUserQuestion answers onto live tool_result', () => {
  const mapper = createAcpMessageMapper({
    runKey: 'qa',
    sessionId: () => 'app-1',
    answersForToolCall: (id) => (id === 'call_q' ? { 'Pick a color?': 'Red' } : null),
  });
  const rows = [
    ...mapper.map({
      sessionUpdate: 'tool_call',
      toolCallId: 'call_q',
      name: 'ask_question',
      args: { questions: [{ question: 'Pick a color?', options: ['Red', 'Blue'], is_multi_select: false }] },
      status: 'in_progress',
    }),
    ...mapper.map({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_q',
      name: 'ask_question',
      status: 'completed',
    }),
  ];
  const resultRow = rows.find((row: any) => row.kind === 'tool_result') as any;
  assert.deepEqual(resultRow?.toolUseResult, { answers: { 'Pick a color?': 'Red' } });
});

test('geminiRuntime.steer waits for ACP startup handshake and folds an early steer instead of rejecting it', { skip: process.platform === 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-agy-early-steer-'));
  const script = path.join(dir, 'agy');
  const log = path.join(dir, 'prompts.jsonl');
  fs.writeFileSync(script, `#!/usr/bin/env node
const fs = require('fs');
if (process.argv[2] !== 'acp') process.exit(1);
const say = (line) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...line }) + '\\n');
let buffer = '';
let firstPromptId = null;
process.stdin.on('data', (data) => {
  buffer += data;
  let at;
  while ((at = buffer.indexOf('\\n')) >= 0) {
    const message = JSON.parse(buffer.slice(0, at));
    buffer = buffer.slice(at + 1);
    if (message.method === 'initialize') {
      // Delay handshake slightly so steer arrives while entry.run is still null.
      setTimeout(() => say({ id: message.id, result: { protocolVersion: 1 } }), 120);
    } else if (message.method === 'session/new') {
      say({ id: message.id, result: { sessionId: 'conv-early' } });
    } else if (message.method === 'session/prompt') {
      fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(message.params.prompt[0].text) + '\\n');
      if (firstPromptId === null) {
        firstPromptId = message.id;
      } else {
        say({ id: firstPromptId, result: { stopReason: 'end_turn' } });
        setTimeout(() => say({ id: message.id, result: { stopReason: 'end_turn' } }), 20);
      }
    } else if (message.id !== undefined) {
      say({ id: message.id, result: {} });
    }
  }
});
`);
  fs.chmodSync(script, 0o755);

  const previous = process.env.AGY_PATH;
  process.env.AGY_PATH = script;
  const sent: any[] = [];
  try {
    const runPromise = geminiRuntime.run(
      'first task',
      { sessionId: 'app-early-steer', projectPath: dir, cwd: dir, model: 'gemini-4-neon' },
      { send: (m: any) => sent.push(m) },
      {
        resolveProviderSessionId: () => null,
        resolveResumeModel: async () => 'gemini-4-neon',
      } as any,
    );
    // Fire steer right after the run registers, while ACP initialize is still pending.
    await new Promise((resolve) => setTimeout(resolve, 20));
    const steered = await geminiRuntime.steer('app-early-steer', 'early steer note', {});
    assert.ok(steered?.uuid, 'early steer resolves with a uuid once ACP startup finishes');
    await runPromise;

    const prompts = fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    assert.deepEqual(prompts, ['first task', 'early steer note']);
    assert.equal(sent.some((m) => m.kind === 'error'), false);
  } finally {
    if (previous === undefined) delete process.env.AGY_PATH;
    else process.env.AGY_PATH = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('geminiRuntime.abort waits for agy cancel and child process exit before returning', { skip: process.platform === 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-agy-abort-wait-'));
  const script = path.join(dir, 'agy');
  const exitMarker = path.join(dir, 'exited.txt');
  fs.writeFileSync(script, `#!/usr/bin/env node
const fs = require('fs');
if (process.argv[2] !== 'acp') process.exit(1);
const say = (line) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...line }) + '\\n');
let buffer = '';
let promptId = null;
process.on('SIGTERM', () => {
  setTimeout(() => {
    fs.writeFileSync(${JSON.stringify(exitMarker)}, 'exited');
    process.exit(0);
  }, 80);
});
process.stdin.on('data', (data) => {
  buffer += data;
  let at;
  while ((at = buffer.indexOf('\\n')) >= 0) {
    const message = JSON.parse(buffer.slice(0, at));
    buffer = buffer.slice(at + 1);
    if (message.method === 'initialize') {
      say({ id: message.id, result: { protocolVersion: 1 } });
    } else if (message.method === 'session/new') {
      say({ id: message.id, result: { sessionId: 'conv-abort-wait' } });
    } else if (message.method === 'session/prompt') {
      promptId = message.id;
      say({ method: 'session/update', params: { sessionId: 'conv-abort-wait', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'working' } } } });
    } else if (message.method === 'session/cancel') {
      setTimeout(() => {
        if (promptId !== null) say({ id: promptId, result: { stopReason: 'cancelled' } });
      }, 60);
    } else if (message.id !== undefined) {
      say({ id: message.id, result: {} });
    }
  }
});
`);
  fs.chmodSync(script, 0o755);

  const previous = process.env.AGY_PATH;
  process.env.AGY_PATH = script;
  let sawChunk = false;
  try {
    const runPromise = geminiRuntime.run(
      'long task',
      { sessionId: 'app-abort-wait', projectPath: dir, cwd: dir, model: 'gemini-4-neon' },
      { send: (m: any) => { if (m.kind === 'stream_delta') sawChunk = true; } },
      {
        resolveProviderSessionId: () => null,
        resolveResumeModel: async () => 'gemini-4-neon',
      } as any,
    );
    const deadline = Date.now() + 3000;
    while (!sawChunk && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    assert.equal(sawChunk, true, 'first run must have started streaming before abort');

    const aborted = await geminiRuntime.abort('app-abort-wait');
    assert.equal(aborted, true);
    assert.equal(fs.existsSync(exitMarker), true, 'abort must wait until the previous agy process actually exits');
    await runPromise;
  } finally {
    if (previous === undefined) delete process.env.AGY_PATH;
    else process.env.AGY_PATH = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
