import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';

import { forkAcpSession, startAcpRun } from '@/modules/providers/list/gemini/gemini-acp.run.js';
import { GeminiProviderAuth } from '@/modules/providers/list/gemini/gemini-auth.provider.js';
import {
  copyAgyForkTranscript,
  forkAgySessionWithTranscript,
  parseAgyStepFromAnchor,
  resolveAgyEditAnchor,
  resolveAgyForkCut,
  setGeminiForkRunnerForTests,
} from '@/modules/providers/list/gemini/gemini-fork.provider.js';
import { providerCapabilitiesService } from '@/modules/providers/services/provider-capabilities.service.js';
import { providerRegistry } from '@/modules/providers/provider.registry.js';

type Line = { id?: number | string; method?: string; params?: any; result?: any; error?: any };

function fakeAgy(script: (message: Line, say: (line: Line) => void) => void) {
  const written: Line[] = [];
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
  const say = (line: Line) => stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...line })}\n`);
  let buffer = '';
  stdin.on('data', (chunk) => {
    buffer += String(chunk);
    let idx: number;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const message = JSON.parse(buffer.slice(0, idx)) as Line;
      buffer = buffer.slice(idx + 1);
      written.push(message);
      setImmediate(() => script(message, say));
    }
  });
  return { spawnServer: () => child as ChildProcess, written };
}

test('startAcpRun passes eagerMcpServers on both session/new and session/resume without duplicating systemPrompt', async () => {
  const { spawnServer: spawnNew, written: writtenNew } = fakeAgy((msg, say) => {
    if (msg.method === 'initialize') say({ id: msg.id, result: {} });
    if (msg.method === 'session/new') say({ id: msg.id, result: { sessionId: 's-new' } });
    if (msg.method === 'session/prompt') say({ id: msg.id, result: { stopReason: 'end_turn' } });
  });
  const runNew = await startAcpRun({
    cliPath: 'agy',
    env: {},
    cwd: '/work',
    resumeId: null,
    mcpServers: [],
    eagerMcpServers: ['naru'],
    systemAppend: 'naru kit',
    modeId: null,
    modelIds: [],
    prompt: [{ type: 'text', text: 'hi' }],
    onUpdate: () => {},
    onPermission: async () => null,
    spawnServer: spawnNew,
  });
  await runNew.done;
  const newReq = writtenNew.find((m) => m.method === 'session/new');
  assert.deepEqual(newReq?.params._meta, {
    antigravity: {
      systemPrompt: { append: 'naru kit' },
      eagerMcpServers: ['naru'],
    },
  });
  runNew.close();

  const { spawnServer: spawnResume, written: writtenResume } = fakeAgy((msg, say) => {
    if (msg.method === 'initialize') say({ id: msg.id, result: {} });
    if (msg.method === 'session/resume') say({ id: msg.id, result: {} });
    if (msg.method === 'session/prompt') say({ id: msg.id, result: { stopReason: 'end_turn' } });
  });
  const runResume = await startAcpRun({
    cliPath: 'agy',
    env: {},
    cwd: '/work',
    resumeId: 's-old',
    mcpServers: [],
    eagerMcpServers: ['naru'],
    systemAppend: 'naru kit',
    modeId: null,
    modelIds: [],
    prompt: [{ type: 'text', text: 'next' }],
    onUpdate: () => {},
    onPermission: async () => null,
    spawnServer: spawnResume,
  });
  await runResume.done;
  const resumeReq = writtenResume.find((m) => m.method === 'session/resume');
  assert.deepEqual(resumeReq?.params._meta, {
    antigravity: { eagerMcpServers: ['naru'] },
  });
  runResume.close();
});

test('forkAcpSession sends session/fork with optional jetbrains air fork messageId', async () => {
  const { spawnServer, written } = fakeAgy((msg, say) => {
    if (msg.method === 'initialize') say({ id: msg.id, result: {} });
    if (msg.method === 'session/fork') say({ id: msg.id, result: { sessionId: 'forked-99' } });
  });
  const result = await forkAcpSession({
    cliPath: 'agy',
    env: {},
    cwd: '/work',
    sessionId: 'orig-1',
    messageId: 'step-3',
    spawnServer,
  });
  assert.equal(result.sessionId, 'forked-99');
  const forkReq = written.find((m) => m.method === 'session/fork');
  assert.equal(forkReq?.params.sessionId, 'orig-1');
  assert.deepEqual(forkReq?.params._meta, {
    jetbrains: { air: { fork: { messageId: 'step-3' } } },
  });
});

test('Gemini fork cut, edit anchor resolution, and transcript prefix copy work across multi-turn transcripts', async () => {
  const tempHome = await mkdtemp(path.join(os.tmpdir(), 'agy-fork-unit-'));
  try {
    const origId = '11111111-1111-1111-1111-111111111111';
    const forkId = '22222222-2222-2222-2222-222222222222';
    const logsDir = path.join(tempHome, '.gemini', 'antigravity-cli', 'brain', origId, '.system_generated', 'logs');
    await mkdir(path.join(logsDir, 'media'), { recursive: true });
    const transcriptPath = path.join(logsDir, 'transcript.jsonl');
    const lines = [
      { step_index: 0, type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'Turn 1 prompt' },
      { step_index: 1, type: 'PLANNER_RESPONSE', source: 'MODEL', response: 'Turn 1 reply' },
      { step_index: 2, type: 'GENERIC', source: 'MODEL', content: 'tool out', media: [{ uri: `file://${logsDir}/media/step_2_media_0.png`, mime_type: 'image/png' }] },
      { step_index: 3, type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'Turn 2 prompt' },
      { step_index: 4, type: 'PLANNER_RESPONSE', source: 'MODEL', response: 'Turn 2 reply' },
      { step_index: 5, type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'Turn 3 prompt' },
      { step_index: 6, type: 'PLANNER_RESPONSE', source: 'MODEL', response: 'Turn 3 reply' },
    ];
    await writeFile(transcriptPath, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`, 'utf8');
    await writeFile(path.join(logsDir, 'media', 'step_2_media_0.png'), 'png-bytes', 'utf8');

    assert.equal(parseAgyStepFromAnchor('agy_step_3'), 3);
    assert.equal(parseAgyStepFromAnchor('step-4'), 4);

    // Fork at Turn 1 keeps through step 2 (reply step-1)
    const cut1 = await resolveAgyForkCut(transcriptPath, 'agy_step_0');
    assert.deepEqual(cut1, { messageId: 'step-1', maxStepIndex: 2 });

    // Fork at final Turn 3 returns null (full fork)
    assert.equal(await resolveAgyForkCut(transcriptPath, 'agy_step_5'), null);

    // Edit anchor for Turn 1 -> null (detach); Turn 2 -> step-1; Turn 3 -> step-4
    assert.deepEqual(await resolveAgyEditAnchor(transcriptPath, 'agy_step_0'), { found: true, resumeThroughId: null });
    assert.deepEqual(await resolveAgyEditAnchor(transcriptPath, 'agy_step_3'), { found: true, resumeThroughId: 'step-1' });
    assert.deepEqual(await resolveAgyEditAnchor(transcriptPath, 'agy_step_5'), { found: true, resumeThroughId: 'step-4' });
    assert.deepEqual(await resolveAgyEditAnchor(transcriptPath, 'agy_step_99'), { found: false, resumeThroughId: null });

    // Copy transcript prefix and rewrite media URI to forked conversation id
    const copiedPath = await copyAgyForkTranscript({
      sourceJsonlPath: transcriptPath,
      sourceConversationId: origId,
      targetConversationId: forkId,
      maxStepIndex: 2,
      homedir: tempHome,
    });
    const copied = (await readFile(copiedPath, 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(copied.map((c) => c.step_index), [0, 1, 2]);
    assert.ok(String(copied[2].media[0].uri).includes(forkId));

    // End-to-end provider helper with mocked ACP fork runner
    const receivedCalls: any[] = [];
    const undo = setGeminiForkRunnerForTests(async (opts) => {
      receivedCalls.push(opts);
      return { sessionId: '33333333-3333-3333-3333-333333333333' };
    });
    try {
      const forked = await forkAgySessionWithTranscript({
        providerSessionId: origId,
        jsonlPath: transcriptPath,
        projectPath: tempHome,
        upToAnchorId: 'agy_step_3',
        homedir: tempHome,
      });
      assert.equal(forked.providerSessionId, '33333333-3333-3333-3333-333333333333');
      assert.equal(receivedCalls[0].messageId, 'step-4');
    } finally {
      undo();
    }
  } finally {
    await rm(tempHome, { recursive: true, force: true });
  }
});

test('Gemini provider exposes fork, message editing, and auto mode capabilities and registers GeminiForkProvider', async () => {
  const caps = providerCapabilitiesService.getProviderCapabilities('gemini');
  assert.equal(caps.supportsSessionForking, true);
  assert.equal(caps.supportsMessageEditing, true);
  assert.ok(caps.permissionModes.includes('auto'));
  assert.ok(providerRegistry.resolveProvider('gemini').fork);

  const { acpModeFor, createAgyPermissionHandler } = await import('@/modules/providers/list/gemini/gemini-runtime.provider.js');
  assert.equal(acpModeFor('auto', false), 'auto');
  assert.equal(acpModeFor('default', false), 'default');
  assert.equal(acpModeFor('plan', true), 'plan');

  let askedInput: any = null;
  const handler = createAgyPermissionHandler({
    bypassing: false,
    ask: async (_toolName: string, toolInput: any) => {
      askedInput = toolInput;
      return { allow: true };
    },
  });
  const optionId = await handler({
    toolCall: {
      name: 'run_command',
      args: { CommandLine: 'rm -rf build' },
      _meta: { antigravity: { autoReview: { reason: 'Destructive delete escalated by auto-review' } } },
    },
    options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }],
  });
  assert.equal(optionId, 'allow');
  assert.match(String(askedInput?.description ?? ''), /Destructive delete escalated by auto-review/);
});

test('GeminiProviderAuth uses fast native `agy login --status` fallback before `agy models`', { concurrency: false }, async () => {
  const cliDir = await mkdtemp(path.join(os.tmpdir(), 'agy-login-status-cli-'));
  const emptyHome = await mkdtemp(path.join(os.tmpdir(), 'agy-login-status-home-'));
  const savedAgyPath = process.env.AGY_PATH;
  try {
    const cliPath = path.join(cliDir, process.platform === 'win32' ? 'agy.cmd' : 'agy');
    const script = process.platform === 'win32'
      ? '@echo off\r\nif "%1"=="--version" (echo 1.6.7 & exit /b 0)\r\nif "%1"=="login" (echo Signed in as native@example.com (Google OAuth). & exit /b 0)\r\nexit /b 1\r\n'
      : '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "1.6.7"; exit 0; fi\nif [ "$1" = "login" ] && [ "$2" = "--status" ]; then echo "Signed in as native@example.com (Google OAuth)."; exit 0; fi\nexit 1\n';
    await writeFile(cliPath, script, 'utf8');
    if (process.platform !== 'win32') await chmod(cliPath, 0o755);

    process.env.AGY_PATH = cliPath;
    const auth = new GeminiProviderAuth({ homedir: () => emptyHome });
    const status = await auth.getStatus();
    assert.equal(status.installed, true);
    assert.equal(status.authenticated, true);
    assert.equal(status.email, 'native@example.com');
    assert.equal(status.method, 'agy_cli');
  } finally {
    if (savedAgyPath === undefined) delete process.env.AGY_PATH;
    else process.env.AGY_PATH = savedAgyPath;
    await rm(cliDir, { recursive: true, force: true });
    await rm(emptyHome, { recursive: true, force: true });
  }
});
