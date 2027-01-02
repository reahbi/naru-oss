import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';

import {
  startCodexAppServerRun,
  type CodexApprovalRequest,
  type CodexRunEvent,
} from '@/modules/providers/list/codex/codex-app-server.run.js';
import {
  codexAllowKey,
  codexRuntime,
  mapPermissionModeToCodexOptions,
  rememberCodexSessionAllowForTests,
  setCodexRunStarterForTests,
} from '@/modules/providers/list/codex/codex-runtime.provider.js';
import { CodexSessionsProvider } from '@/modules/providers/list/codex/codex-sessions.provider.js';

type RpcLine = { id?: number | string; method?: string; params?: any; result?: any; error?: any };

function fakeCodexServer(script: (message: RpcLine, say: (line: RpcLine) => void) => void) {
  const written: RpcLine[] = [];
  const child = new EventEmitter() as EventEmitter & Partial<ChildProcess>;
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  Object.assign(child, {
    stdin,
    stdout,
    stderr: new PassThrough(),
    kill: () => {
      setImmediate(() => child.emit('exit', 0, null));
      return true;
    },
  });
  const say = (line: RpcLine) => stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...line })}\n`);
  let buf = '';
  stdin.on('data', (chunk) => {
    buf += String(chunk);
    let idx: number;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const msg = JSON.parse(buf.slice(0, idx)) as RpcLine;
      buf = buf.slice(idx + 1);
      written.push(msg);
      setImmediate(() => script(msg, say));
    }
  });
  return { spawnServer: () => child as ChildProcess, written };
}

test('mapPermissionModeToCodexOptions pins approvalsReviewer=user in default ask mode and auto_review in auto mode (Codex 0.180+)', () => {
  const def = mapPermissionModeToCodexOptions('default');
  assert.equal(def.sandboxMode, 'workspace-write');
  assert.equal(def.approvalPolicy, 'on-request');
  assert.equal(def.approvalsReviewer, 'user');

  const auto = mapPermissionModeToCodexOptions('auto');
  assert.equal(auto.sandboxMode, 'workspace-write');
  assert.equal(auto.approvalPolicy, 'on-request');
  assert.equal(auto.approvalsReviewer, 'auto_review');

  assert.equal(mapPermissionModeToCodexOptions('bypassPermissions').approvalsReviewer, undefined);
  assert.equal(mapPermissionModeToCodexOptions('plan').sandboxMode, 'read-only');
});

test('startCodexAppServerRun sends approvalsReviewer and forwards approvalId + live deltas', async () => {
  const seenApprovals: CodexApprovalRequest[] = [];
  const { spawnServer, written } = fakeCodexServer((message, say) => {
    if (message.method === 'initialize') say({ id: message.id, result: {} });
    if (message.method === 'thread/start') say({ id: message.id, result: { thread: { id: 'th-1' } } });
    if (message.method === 'turn/start') {
      say({ id: message.id, result: { turn: { id: 'tu-1' } } });
      // Live reasoning delta
      say({ method: 'item/started', params: { threadId: 'th-1', item: { id: 'r1', type: 'reasoning', summary: [], content: [] } } });
      say({ method: 'item/reasoning/summaryTextDelta', params: { threadId: 'th-1', itemId: 'r1', delta: 'Checking files...' } });
      // Live command output delta + sandbox retry approval with approvalId
      say({ method: 'item/started', params: { threadId: 'th-1', item: { id: 'c1', type: 'commandExecution', command: 'npm test', status: 'inProgress', aggregatedOutput: '' } } });
      say({ method: 'item/commandExecution/outputDelta', params: { threadId: 'th-1', itemId: 'c1', delta: 'running suite\n' } });
      say({
        id: 'apr-1',
        method: 'item/commandExecution/requestApproval',
        params: {
          threadId: 'th-1',
          itemId: 'c1',
          approvalId: 'retry-uuid-99',
          command: 'npm test',
          reason: 'Retry outside sandbox',
        },
      });
    }
    if (message.id === 'apr-1' && !message.method) {
      // Live MCP progress
      say({ method: 'item/started', params: { threadId: 'th-1', item: { id: 'm1', type: 'mcpToolCall', server: 'naru', tool: 'naru_tool', arguments: {}, status: 'inProgress' } } });
      say({ method: 'item/mcpToolCall/progress', params: { threadId: 'th-1', itemId: 'm1', message: 'Step 2/3 running' } });
      say({ method: 'item/completed', params: { threadId: 'th-1', item: { id: 'm1', type: 'mcpToolCall', server: 'naru', tool: 'naru_tool', arguments: {}, status: 'completed', result: { ok: true } } } });
      say({ method: 'turn/completed', params: { threadId: 'th-1', turn: { id: 'tu-1', status: 'completed' } } });
    }
  });

  const run = await startCodexAppServerRun({
    env: {},
    threadId: null,
    thread: {
      cwd: '/work',
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user',
      sandbox: 'workspace-write',
    },
    action: { type: 'turn', input: [{ type: 'text', text: 'hi', text_elements: [] }] },
    onApproval: async (req) => {
      seenApprovals.push(req);
      return 'accept';
    },
    spawnServer,
  });

  const events: CodexRunEvent[] = [];
  for await (const ev of run.events) events.push(ev);

  const threadStart = written.find((m) => m.method === 'thread/start');
  assert.equal(threadStart?.params?.approvalsReviewer, 'user');
  assert.equal(seenApprovals.length, 1);
  assert.equal(seenApprovals[0].approvalId, 'retry-uuid-99');

  const reasoningUpdate = events.find((e) => e.type === 'item.updated' && e.item?.type === 'reasoning');
  assert.equal(reasoningUpdate?.item?.text, 'Checking files...');

  const cmdUpdate = events.find((e) => e.type === 'item.updated' && e.item?.type === 'command_execution');
  assert.equal(cmdUpdate?.item?.aggregated_output, 'running suite\n');

  const mcpProgress = events.find((e) => e.type === 'item.updated' && e.item?.type === 'mcp_tool_call');
  assert.equal(mcpProgress?.item?.progress, 'Step 2/3 running');
});

test('CodexSessionsProvider normalizes in-progress MCP progress into paired tool_result', () => {
  const sessions = new CodexSessionsProvider();
  const normalized = sessions.normalizeMessage(
    {
      type: 'item',
      itemType: 'mcp_tool_call',
      itemId: 'm1',
      server: 'naru',
      tool: 'naru_tool',
      arguments: { action: 'help' },
      progress: 'Loading schema...',
      status: 'in_progress',
    },
    'sess-1',
  );
  assert.equal(normalized.length, 2);
  assert.equal(normalized[0].kind, 'tool_use');
  assert.equal(normalized[1].kind, 'tool_result');
  assert.equal(normalized[1].content, 'Loading schema...');
  assert.equal(normalized[1].id, 'm1_result');
});

test('escalated sandbox-retry approval with approvalId never reuses session allow cache', async () => {
  const sessionId = 'codex-retry-security-test';
  rememberCodexSessionAllowForTests(sessionId, codexAllowKey({ kind: 'command', command: 'rm -rf tmp' }));
  let cardPrompted = 0;
  let capturedDecision: string | null = null;

  const undo = setCodexRunStarterForTests(async (opts) => {
    const decision = await opts.onApproval({
      kind: 'command',
      itemId: 'c1',
      approvalId: 'sandbox-retry-1',
      command: 'rm -rf tmp',
      reason: 'Retry without sandbox',
    });
    capturedDecision = decision;
    return {
      threadId: 'th-sec',
      turnId: 'tu-sec',
      events: (async function* () {
        yield { type: 'turn.completed', usage: {} };
      })(),
      steer: async () => false,
      interrupt: async () => {},
      close: () => {},
    };
  });

  try {
    const ws = {
      isWebSocketWriter: true,
      send(msg: any) {
        if (msg?.kind === 'permission_request' && msg?.requestId) {
          cardPrompted += 1;
          codexRuntime.permissions.resolve(msg.requestId, { allow: true, rememberEntry: true });
        }
      },
    };
    const context = {
      resolveProviderSessionId: () => 'th-sec',
      resolveResumeModel: async () => 'gpt-6-luna',
      getProviderModels: async () => ({ OPTIONS: [{ value: 'gpt-6-luna', label: 'Luna' }], DEFAULT: 'gpt-6-luna' }),
      normalizeMessage: () => [],
      isProviderInstalled: async () => true,
    };

    await codexRuntime.run('test', { sessionId, cwd: '/tmp', permissionMode: 'default' }, ws as any, context as any);

    assert.equal(cardPrompted, 1, 'sandbox retry approval must prompt the user even when the command was remembered');
    assert.equal(capturedDecision, 'accept', 'escalated retry must downgrade rememberEntry to single-use accept');
  } finally {
    undo();
    rememberCodexSessionAllowForTests(sessionId, null);
  }
});
