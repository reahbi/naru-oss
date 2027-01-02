import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';

import { createAsideProxyHandlers, resolveAsideMcpProxyCommand } from '@/modules/browser-live/aside-mcp-proxy.js';
import { createKitBridge } from '@/modules/naru-kit/naru-kit.bridge.js';
import {
  askCodexEphemeralFork,
  startCodexAppServerRun,
  toExecItem,
  type CodexAppServerRun,
  type CodexBackgroundTerminal,
} from '@/modules/providers/list/codex/codex-app-server.run.js';
import { importCodexGeneratedImageSync } from '@/modules/providers/list/codex/codex-image-asset.js';
import {
  codexOptionsForKit,
  codexRuntime,
  setCodexRunStarterForTests,
} from '@/modules/providers/list/codex/codex-runtime.provider.js';
import { CodexSessionsProvider, readCodexSessionMessagesFromFile } from '@/modules/providers/list/codex/codex-sessions.provider.js';
import type { AnyRecord, ProviderRuntimeContext, ProviderRuntimeWriter } from '@/shared/types.js';

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function makeFakeAppServer(onRequest: (msg: AnyRecord, send: (obj: AnyRecord) => void) => void) {
  const proc = new EventEmitter() as EventEmitter & {
    stdin: PassThrough;
    stdout: PassThrough;
    stderr: PassThrough;
    killed: boolean;
    kill: () => void;
  };
  proc.stdin = new PassThrough();
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.killed = false;
  proc.kill = () => {
    proc.killed = true;
    proc.emit('exit', 0, null);
  };

  const send = (obj: AnyRecord) => {
    proc.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...obj })}\n`);
  };

  let buf = '';
  proc.stdin.on('data', (chunk) => {
    buf += String(chunk);
    const lines = buf.split('\n');
    buf = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      onRequest(JSON.parse(line), send);
    }
  });
  return proc;
}

describe('Codex parity 4: image generation, ephemeral fork, Aside hold gate, held background tasks', () => {
  it('1. converts imageGeneration items and imports generated images live & from rollout history', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-img-test-'));
    try {
      const assetsDir = path.join(tmp, 'assets');
      const savedPath = path.join(tmp, 'gen.png');
      fs.writeFileSync(savedPath, Buffer.from(TINY_PNG_BASE64, 'base64'));

      const execItem = toExecItem({
        type: 'imageGeneration',
        id: 'exec-img-1',
        status: 'completed',
        revisedPrompt: 'a blue circle',
        savedPath,
        result: TINY_PNG_BASE64,
      });
      assert.equal(execItem?.id, 'exec-img-1');
      assert.equal(execItem?.type, 'image_generation');
      assert.equal(execItem?.status, 'completed');
      assert.equal(execItem?.revised_prompt, 'a blue circle');
      assert.equal(execItem?.saved_path, savedPath);

      const imported = importCodexGeneratedImageSync({
        itemId: 'exec-img-1',
        threadId: 'thread-abc',
        savedPath,
        assetsDir,
      });
      assert.ok(imported);
      assert.equal(fs.existsSync(imported.path), true);

      const sessions = new CodexSessionsProvider();
      const liveMsgs = sessions.normalizeMessage(
        {
          type: 'item',
          itemType: 'image_generation',
          itemId: 'exec-img-1',
          status: 'completed',
          revisedPrompt: 'a blue circle',
          imagePath: imported.path,
          imageName: imported.name,
        },
        'sess-1',
      );
      assert.deepEqual(liveMsgs.map((m) => m.kind), ['tool_use', 'tool_result', 'text']);
      assert.equal(liveMsgs[0].toolName, 'ImageGeneration');
      assert.equal(liveMsgs[2].role, 'assistant');
      assert.deepEqual(liveMsgs[2].images, [{ path: imported.path, name: imported.name }]);

      // Base64 fallback when savedPath does not exist
      const importedFromBase64 = importCodexGeneratedImageSync({
        itemId: 'exec-img-b64',
        threadId: 'thread-b64',
        savedPath: path.join(tmp, 'missing.png'),
        base64Result: TINY_PNG_BASE64,
        assetsDir,
      });
      assert.ok(importedFromBase64);
      assert.equal(fs.existsSync(importedFromBase64.path), true);
      assert.equal(importedFromBase64.name.endsWith('.png'), true);

      // History rollout parsing of Extension image_gen.generation
      const rolloutPath = path.join(tmp, 'rollout-img.jsonl');
      const rolloutLine = JSON.stringify({
        timestamp: '2027-01-02T07:17:06.520Z',
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          thread_id: 'thread-rollout',
          turn_id: 'turn-1',
          item: {
            type: 'Extension',
            kind: 'image_gen.generation',
            id: 'exec-rollout-1',
            status: 'completed',
            revisedPrompt: 'tiny red dot',
            savedPath,
            result: TINY_PNG_BASE64,
          },
        },
      });
      fs.writeFileSync(rolloutPath, `${rolloutLine}\n`, 'utf8');
      const history = await readCodexSessionMessagesFromFile(rolloutPath, { assetsDir });
      const normalizedHistory = history.messages.flatMap((row) => sessions.normalizeMessage(row, 'sess-rollout'));
      const mediaMsg = normalizedHistory.find(
        (m) => m.kind === 'text' && m.role === 'assistant' && Array.isArray(m.images) && m.images.length > 0,
      );
      assert.ok(mediaMsg);
      const firstImage = (mediaMsg.images as Array<{ path: string }>)[0];
      assert.ok(firstImage.path.includes('codex-thread-rollout-exec-rollout-1.png'));
      assert.equal(fs.existsSync(firstImage.path), true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('2. askCodexEphemeralFork forks with ephemeral:true + excludeTurns:true in read-only mode', async () => {
    const calls: Array<{ method: string; params: AnyRecord }> = [];
    const fake = makeFakeAppServer((msg, send) => {
      if (msg.method) calls.push({ method: msg.method, params: msg.params ?? {} });
      if (msg.method === 'initialize') {
        send({ id: msg.id, result: { userAgent: 'codex-test' } });
      } else if (msg.method === 'thread/fork') {
        send({ id: msg.id, result: { thread: { id: 'fork-ephemeral-1', path: null, ephemeral: true } } });
      } else if (msg.method === 'turn/start') {
        send({ id: msg.id, result: { turn: { id: 'turn-f1' } } });
        send({
          method: 'item/completed',
          params: { threadId: 'fork-ephemeral-1', item: { type: 'agentMessage', id: 'm1', text: 'MANGO99' } },
        });
        send({ method: 'turn/completed', params: { threadId: 'fork-ephemeral-1', turn: { id: 'turn-f1', status: 'completed' } } });
      }
    });

    const result = await askCodexEphemeralFork({
      threadId: 'parent-thread-1',
      cwd: '/tmp',
      prompt: 'What is the codeword?',
      spawnServer: () => fake as never,
    });

    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.text, 'MANGO99');
      assert.equal(result.forkId, 'fork-ephemeral-1');
    }
    const forkCall = calls.find((c) => c.method === 'thread/fork');
    assert.ok(forkCall);
    assert.equal(forkCall.params.threadId, 'parent-thread-1');
    assert.equal(forkCall.params.ephemeral, true);
    assert.equal(forkCall.params.excludeTurns, true);
    assert.equal(forkCall.params.sandbox, 'read-only');
    assert.equal(forkCall.params.approvalPolicy, 'never');
  });

  it('3. Aside MCP proxy waits for /aside/before before forwarding tools/call and notifies /aside/after', async () => {
    const events: string[] = [];
    let releaseHold!: () => void;
    const holdGate = new Promise<void>((resolve) => { releaseHold = resolve; });

    const fakeFetch = async (url: string) => {
      if (url.endsWith('/aside/before')) {
        events.push('gate:before:start');
        await holdGate;
        events.push('gate:before:done');
      } else if (url.endsWith('/aside/after')) {
        events.push('gate:after');
      }
      return { ok: true, json: async () => ({ ok: true }) } as Response;
    };

    const toChild: string[] = [];
    const toParent: string[] = [];
    const handlers = createAsideProxyHandlers({
      bridge: { url: 'http://127.0.0.1:3001/api/naru-mcp', token: 'tok', fetch: fakeFetch as never },
      sendToChild: (line) => {
        events.push('child:recv');
        toChild.push(line);
      },
      sendToParent: (line) => {
        events.push('parent:recv');
        toParent.push(line);
      },
      makeToolUseId: () => 'aside-gate-fixed',
    });

    const callPromise = handlers.handleParentLine(JSON.stringify({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'repl', arguments: { code: 'await tabs()' } },
    }));

    // While user holds the tab, tools/call MUST NOT reach the child Aside MCP yet.
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(toChild.length, 0);
    assert.deepEqual(events, ['gate:before:start']);

    // Release user hold: now it forwards to child.
    releaseHold();
    await callPromise;
    assert.equal(toChild.length, 1);
    assert.deepEqual(events, ['gate:before:start', 'gate:before:done', 'child:recv']);

    // Child responds: proxy calls /aside/after then forwards to parent.
    await handlers.handleChildLine(JSON.stringify({ jsonrpc: '2.0', id: 7, result: { content: [{ type: 'text', text: 'ok' }] } }));
    assert.equal(toParent.length, 1);
    assert.deepEqual(events, ['gate:before:start', 'gate:before:done', 'child:recv', 'gate:after', 'parent:recv']);
  });

  it('3b. codexOptionsForKit wires gated Aside proxy with env_vars (no token on argv)', async () => {
    const resolvedProxy = resolveAsideMcpProxyCommand();
    assert.ok(resolvedProxy, 'resolveAsideMcpProxyCommand must resolve on checkout or built dist-server');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-kit-aside-'));
    try {
      const configPath = path.join(tmp, 'config.toml');
      fs.writeFileSync(configPath, '[mcp_servers.aside]\ncommand = "aside"\nargs = ["mcp"]\n', 'utf8');
      const opts = await codexOptionsForKit({
        instructions: 'naru',
        bridge: { command: 'node', args: ['send-file-mcp.js'], env: { NARU_MCP_URL: 'http://127.0.0.1:3001/api/naru-mcp', NARU_MCP_TOKEN: 'secret-tok' } },
        aside: {
          command: 'node',
          args: ['aside-mcp-proxy.js'],
          env: { NARU_ASIDE_BIN: '/usr/local/bin/aside', NARU_ASIDE_ARGS: '["mcp"]', NARU_MCP_URL: 'http://127.0.0.1:3001/api/naru-mcp', NARU_MCP_TOKEN: 'secret-tok' },
          gated: true,
        },
      }, configPath);
      const asideCfg = opts?.config.mcp_servers.aside as AnyRecord;
      assert.equal(asideCfg?.command, 'node');
      assert.deepEqual(asideCfg?.args, ['aside-mcp-proxy.js']);
      assert.ok(Array.isArray(asideCfg?.env_vars));
      assert.ok(asideCfg.env_vars.includes('NARU_ASIDE_BIN'));
      assert.ok(asideCfg.env_vars.includes('NARU_MCP_TOKEN'));
      assert.equal(opts?.env.NARU_ASIDE_BIN, '/usr/local/bin/aside');
      assert.equal(opts?.env.NARU_MCP_TOKEN, 'secret-tok');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('4. holds app-server when background terminals remain, reuses on next turn, and stops cleanly', async () => {
    const bgTerminals: CodexBackgroundTerminal[] = [
      { itemId: 'exec-bg-1', processId: 'proc-99', command: 'sleep 30', cwd: '/tmp' },
    ];
    let alive = true;
    let startCount = 0;
    let nextTurnCount = 0;
    let terminatedId: string | null = null;

    const fakeRun: CodexAppServerRun = {
      events: (async function* () {
        yield { type: 'thread.started', thread_id: 'thr-bg-1' };
        yield { type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'Started bg' } };
        yield { type: 'turn.completed', usage: {} };
      })(),
      get threadId() { return 'thr-bg-1'; },
      get turnId() { return null; },
      isAlive: () => alive,
      listBackgroundTerminals: async () => [...bgTerminals],
      terminateBackgroundTerminal: async (pid: string) => {
        terminatedId = pid;
        const idx = bgTerminals.findIndex((t) => t.processId === pid);
        if (idx >= 0) bgTerminals.splice(idx, 1);
        return idx >= 0;
      },
      onBackgroundTerminalEnded: () => () => {},
      startNextTurn: async () => {
        nextTurnCount += 1;
        return (async function* () {
          yield { type: 'item.completed', item: { id: 'm2', type: 'agent_message', text: 'Turn 2 on held process' } };
          yield { type: 'turn.completed', usage: {} };
        })();
      },
      steer: async () => false,
      interrupt: async () => { alive = false; },
      close: () => { alive = false; },
    };

    const undo = setCodexRunStarterForTests(async () => {
      startCount += 1;
      return fakeRun;
    });
    const sent: AnyRecord[] = [];
    const ws: ProviderRuntimeWriter = {
      isWebSocketWriter: true,
      send: (msg: unknown) => { sent.push(msg as AnyRecord); },
    };
    const makeCtx = (providerId: string | null): ProviderRuntimeContext => ({
      resolveProviderSessionId: () => providerId,
      resolveResumeModel: async () => 'gpt-6.3-astra',
      getProviderModels: async () => ({
        OPTIONS: [{ value: 'gpt-6.3-astra', label: 'GPT-6.3-Astra' }],
        DEFAULT: 'gpt-6.3-astra',
      }),
      normalizeMessage: (raw) => [raw as never],
      isProviderInstalled: async () => true,
    });

    try {
      await codexRuntime.run('start bg', { sessionId: 'app-bg-1', cwd: '/tmp', permissionMode: 'bypassPermissions' }, ws, makeCtx(null));
      assert.equal(startCount, 1);
      assert.equal(alive, true);
      assert.equal(codexRuntime.hasWarmHold('app-bg-1'), true);
      const listed = codexRuntime.listBackgroundWork();
      assert.equal(listed.length, 1);
      assert.equal(listed[0].sessionId, 'app-bg-1');
      assert.equal(listed[0].tasks[0].taskId, 'proc-99');
      assert.equal(listed[0].tasks[0].toolUseId, 'exec-bg-1');
      assert.equal(listed[0].tasks[0].taskType, 'local_bash');
      assert.equal(listed[0].tasks[0].description, 'sleep 30');

      // Turn 2: reuses the held app-server without spawning a 2nd process!
      await codexRuntime.run('check bg', { sessionId: 'app-bg-1', cwd: '/tmp', permissionMode: 'bypassPermissions' }, ws, makeCtx('thr-bg-1'));
      assert.equal(startCount, 1);
      assert.equal(nextTurnCount, 1);
      assert.equal(codexRuntime.hasWarmHold('app-bg-1'), true);

      // Stopping the last background task terminates it and releases the held process.
      const stopped = await codexRuntime.stopBackgroundTask('app-bg-1', 'proc-99');
      assert.equal(stopped, true);
      assert.equal(terminatedId, 'proc-99');
      assert.equal(codexRuntime.hasWarmHold('app-bg-1'), false);
      assert.deepEqual(codexRuntime.listBackgroundWork(), []);
      assert.equal(alive, false);
    } finally {
      codexRuntime.stopAllForShutdown();
      undo();
    }
  });

  it('4b. naruKitBridge retain/rebind/release keeps token alive across held turns', () => {
    const bridge = createKitBridge({ graceMs: 10 });
    const run1 = { provider: 'codex', appSessionId: 's1', tools: [], autoAllowNames: [], writer: { send() {} }, permissionMode: 'default', skipPermissions: false };
    const run2 = { ...run1, permissionMode: 'bypassPermissions', skipPermissions: true };
    const tok = bridge.open(run1);
    bridge.retain(tok);
    bridge.close(tok);
    assert.equal(bridge.find(tok), run1);
    assert.equal(bridge.rebind(tok, run2), true);
    assert.equal(bridge.find(tok), run2);
    bridge.release(tok);
  });

  it('4c. startCodexAppServerRun supports listBackgroundTerminals + terminate + startNextTurn on one process', async () => {
    let turnNum = 0;
    let bgActive = true;
    const fake = makeFakeAppServer((msg, send) => {
      if (msg.method === 'initialize') {
        send({ id: msg.id, result: {} });
      } else if (msg.method === 'thread/start') {
        send({ id: msg.id, result: { thread: { id: 'thr-live-1' } } });
      } else if (msg.method === 'turn/start') {
        turnNum += 1;
        const tid = `turn-${turnNum}`;
        send({ id: msg.id, result: { turn: { id: tid } } });
        send({ method: 'item/completed', params: { threadId: 'thr-live-1', item: { type: 'agentMessage', id: `m-${turnNum}`, text: `reply-${turnNum}` } } });
        send({ method: 'turn/completed', params: { threadId: 'thr-live-1', turn: { id: tid, status: 'completed' } } });
      } else if (msg.method === 'thread/backgroundTerminals/list') {
        send({ id: msg.id, result: { data: bgActive ? [{ itemId: 'exec-1', processId: 'p-1', command: 'sleep 20', cwd: '/tmp' }] : [] } });
      } else if (msg.method === 'thread/backgroundTerminals/terminate') {
        bgActive = false;
        send({ id: msg.id, result: { terminated: true } });
      }
    });

    const run = await startCodexAppServerRun({
      env: process.env,
      threadId: null,
      thread: { cwd: '/tmp', approvalPolicy: 'never', sandbox: 'danger-full-access' },
      action: { type: 'turn', input: [{ type: 'text', text: 'first' }] },
      onApproval: async () => 'accept',
      holdForBackgroundTerminals: true,
      spawnServer: () => fake as never,
    });

    const ev1: AnyRecord[] = [];
    for await (const e of run.events) ev1.push(e);
    assert.equal(run.isAlive?.(), true);
    assert.equal((await run.listBackgroundTerminals?.())?.length, 1);

    const stream2 = await run.startNextTurn!({ type: 'turn', input: [{ type: 'text', text: 'second' }] }, { onApproval: async () => 'accept' });
    const ev2: AnyRecord[] = [];
    for await (const e of stream2) ev2.push(e);
    assert.ok(ev2.some((e) => e.item?.text === 'reply-2'));

    assert.equal(await run.terminateBackgroundTerminal?.('p-1'), true);
    assert.equal((await run.listBackgroundTerminals?.())?.length, 0);
    run.close();
    assert.equal(run.isAlive?.(), false);
  });
});
