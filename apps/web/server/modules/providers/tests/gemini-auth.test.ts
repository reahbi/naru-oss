import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { GeminiProviderAuth } from '@/modules/providers/list/gemini/gemini-auth.provider.js';
import {
  GEMINI_PREDEFINED_MODELS,
  groupAgyModelOptions,
  parseAgyModelsOutput,
  splitAgyModelEffort,
} from '@/modules/providers/list/gemini/gemini-models.provider.js';
import { acpModeFor, acpModelIdsFor, collectAttachmentDirs } from '@/modules/providers/list/gemini/gemini-runtime.provider.js';
import {
  buildGeminiTokenUsage,
  GeminiSessionsProvider,
  readAgyTranscriptMessages,
} from '@/modules/providers/list/gemini/gemini-sessions.provider.js';
import { providerRegistry } from '@/modules/providers/provider.registry.js';
import { resolveGeminiCliPath, withCliDirOnPath } from '@/shared/gemini-cli-path.js';

async function createFakeAgyCli(dir: string, { signedIn }: { signedIn: boolean }): Promise<string> {
  if (process.platform === 'win32') {
    const cliPath = path.join(dir, 'agy.cmd');
    const modelsLines = signedIn
      ? 'echo gemini-4-neon-high              Gemini 4 Neon (High)\r\necho gemini-4-argon-medium           Gemini 4 Argon (Medium)\r\n'
      : 'echo Error: Please sign in to view available models. Launch the CLI without arguments to sign in.\r\n';
    await writeFile(
      cliPath,
      `@echo off\r\nif "%1"=="--version" (\r\n  echo 1.5.14\r\n  exit /b 0\r\n)\r\nif "%1"=="models" (\r\n  ${modelsLines}  exit /b 0\r\n)\r\nexit /b 0\r\n`,
      'utf8',
    );
    return cliPath;
  }

  const cliPath = path.join(dir, 'agy');
  const modelsBody = signedIn
    ? 'printf "gemini-4-neon-high              Gemini 4 Neon (High)\\ngemini-4-argon-medium           Gemini 4 Argon (Medium)\\n"'
    : 'printf "Error: Please sign in to view available models. Launch the CLI without arguments to sign in.\\n"';
  await writeFile(
    cliPath,
    `#!/bin/sh\nif [ "$1" = "--version" ]; then\n  echo "1.5.14"\n  exit 0\nfi\nif [ "$1" = "models" ]; then\n  ${modelsBody}\n  exit 0\nfi\nexit 0\n`,
    'utf8',
  );
  await chmod(cliPath, 0o755);
  return cliPath;
}

async function withAgyEnv(
  overrides: Record<string, string | undefined>,
  fn: () => Promise<void>,
): Promise<void> {
  const keys = ['AGY_PATH', 'GEMINI_PATH', 'AGY_ADC_AUTH'];
  const saved = new Map<string, string | undefined>();
  for (const key of keys) {
    saved.set(key, process.env[key]);
    if (key in overrides) {
      const value = overrides[key];
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    } else {
      delete process.env[key];
    }
  }

  try {
    await fn();
  } finally {
    for (const [key, value] of saved.entries()) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

test('GeminiProviderAuth reports not installed when AGY_PATH is missing', { concurrency: false }, async () => {
  await withAgyEnv(
    { AGY_PATH: '/nonexistent/agy-binary-for-test' },
    async () => {
      const auth = new GeminiProviderAuth({ homedir: () => '/nonexistent/home-for-test' });
      const status = await auth.getStatus();
      assert.equal(status.installed, false);
      assert.equal(status.authenticated, false);
      assert.equal(status.provider, 'gemini');
      assert.equal(status.error, 'Antigravity CLI (agy) is not installed');
    },
  );
});

test('GeminiProviderAuth falls back to `agy models` when agy has written no login files', { concurrency: false }, async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'agy-auth-test-'));
  const emptyHome = await mkdtemp(path.join(os.tmpdir(), 'agy-empty-home-'));
  try {
    const signedInCli = await createFakeAgyCli(tempDir, { signedIn: true });
    await withAgyEnv({ AGY_PATH: signedInCli }, async () => {
      const auth = new GeminiProviderAuth({ homedir: () => emptyHome });
      const status = await auth.getStatus();
      assert.equal(status.installed, true);
      assert.equal(status.authenticated, true);
      assert.equal(status.method, 'agy_cli');
      assert.equal(status.email, 'Antigravity Account');
    });

    const signedOutDir = await mkdtemp(path.join(os.tmpdir(), 'agy-auth-signedout-'));
    try {
      const signedOutCli = await createFakeAgyCli(signedOutDir, { signedIn: false });
      await withAgyEnv({ AGY_PATH: signedOutCli }, async () => {
        const auth = new GeminiProviderAuth({ homedir: () => emptyHome });
        const status = await auth.getStatus();
        assert.equal(status.installed, true);
        assert.equal(status.authenticated, false);
        assert.match(status.error ?? '', /sign in/i);
      });
    } finally {
      await rm(signedOutDir, { recursive: true, force: true });
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
    await rm(emptyHome, { recursive: true, force: true });
  }
});

test('GeminiProviderAuth reads the signed-in account from agy own files, without a network call', { concurrency: false }, async () => {
  const cliDir = await mkdtemp(path.join(os.tmpdir(), 'agy-auth-files-cli-'));
  const home = await mkdtemp(path.join(os.tmpdir(), 'agy-auth-files-home-'));
  try {
    // A CLI that would answer "please sign in" if it were asked at all.
    const cliPath = await createFakeAgyCli(cliDir, { signedIn: false });
    const geminiDir = path.join(home, '.gemini');
    await mkdir(geminiDir, { recursive: true });
    await writeFile(
      path.join(geminiDir, 'settings.json'),
      JSON.stringify({ security: { auth: { selectedType: 'oauth-personal' } } }),
      'utf8',
    );
    await writeFile(
      path.join(geminiDir, 'google_accounts.json'),
      JSON.stringify({ active: 'someone@example.com', old: [] }),
      'utf8',
    );
    await writeFile(path.join(geminiDir, 'oauth_creds.json'), '{}', 'utf8');

    await withAgyEnv({ AGY_PATH: cliPath }, async () => {
      const status = await new GeminiProviderAuth({ homedir: () => home }).getStatus();
      assert.equal(status.installed, true);
      assert.equal(status.authenticated, true);
      assert.equal(status.email, 'someone@example.com');
      assert.equal(status.method, 'agy_cli');
    });
  } finally {
    await rm(cliDir, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  }
});

test('naru\'s permission modes map to agy\'s ACP modes', () => {
  assert.equal(acpModeFor('default', false), 'default');
  assert.equal(acpModeFor(undefined, false), 'default');
  assert.equal(acpModeFor('acceptEdits', false), 'accept-edits');
  assert.equal(acpModeFor('plan', false), 'plan');
  assert.equal(acpModeFor('bypassPermissions', false), 'auto');
  assert.equal(acpModeFor('default', true), 'auto', 'the global "skip permissions" switch');
});

test('parseAgyModelsOutput extracts live models from both TTY space-aligned and non-TTY tab-separated output', () => {
  const parsed = parseAgyModelsOutput([
    '\r⠋ Fetching available models...\rgemini-4-neon-high              Gemini 4 Neon (High)',
    'gemini-4-argon-medium\tGemini 4 Argon (Medium)',
    'gemini-3.8-flash-high\tGemini 3.8 Flash (High)',
  ].join('\n'));
  assert.deepEqual(parsed, [
    { value: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
    { value: 'gemini-4-argon-medium', label: 'Gemini 4 Argon (Medium)' },
    { value: 'gemini-3.8-flash-high', label: 'Gemini 3.8 Flash (High)' },
  ]);

  assert.deepEqual(
    parseAgyModelsOutput('Fetching available models...\nError: Please sign in to view available models.\n'),
    [],
  );
});

test('the model agy runs: none for auto, the effort as agy names it, the plain name as a fallback', () => {
  assert.deepEqual(acpModelIdsFor('auto', 'high'), []);
  assert.deepEqual(acpModelIdsFor(null, undefined), []);
  // specs/gemini-agy.md A-1: agy names a model with its effort.
  assert.deepEqual(acpModelIdsFor('gemini-4-neon-high', 'low'), ['gemini-4-neon-low', 'gemini-4-neon-high']);
  assert.deepEqual(acpModelIdsFor('gemini-4-neon', 'xhigh'), ['gemini-4-neon-xhigh', 'gemini-4-neon']);
  // A model picked without an effort keeps the recorded name.
  assert.deepEqual(acpModelIdsFor('gemini-4-neon-high', 'default'), ['gemini-4-neon-high']);
  assert.deepEqual(acpModelIdsFor('gemini-4-neon-high', 'high'), ['gemini-4-neon-high']);
  // A name agy does not suffix (Orchestrator) falls back to itself.
  assert.deepEqual(acpModelIdsFor('gemini-pro-orchestrator-neon', 'max'), ['gemini-pro-orchestrator-neon-max', 'gemini-pro-orchestrator-neon']);
});

test('an attachment outside the session folder becomes an additional directory of the conversation', () => {
  // specs/gemini-agy.md D-4: naru keeps uploads under ~/.cloudcli/assets, outside the workspace.
  assert.deepEqual(
    collectAttachmentDirs([{ path: '/Users/me/.cloudcli/assets/1-boat.png', name: 'boat.png' }], [], '/Users/me/projects/app'),
    ['/Users/me/.cloudcli/assets'],
  );
  assert.deepEqual(collectAttachmentDirs([], [{ path: '/Users/me/projects/app/docs/note.md' }], '/Users/me/projects/app'), []);
});

test('agy model names group by their effort suffix so Reasoning can be chosen', () => {
  assert.deepEqual(splitAgyModelEffort('gemini-4-neon-xhigh'), { base: 'gemini-4-neon', effort: 'xhigh' });
  assert.equal(splitAgyModelEffort('gemini-pro-orchestrator-g1-pro'), null);

  const grouped = groupAgyModelOptions([
    { value: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
    { value: 'gemini-4-neon-low', label: 'Gemini 4 Neon (Low)' },
    { value: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)' },
    { value: 'gpt-oss-120b-medium', label: 'GPT-OSS 120B (Medium)' },
  ]);
  assert.deepEqual(grouped, [
    {
      value: 'gemini-4-neon',
      label: 'Gemini 4 Neon',
      effort: { values: [{ value: 'low' }, { value: 'high' }] },
    },
    { value: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)' },
    // Only one effort variant: kept verbatim rather than hidden behind a one-item menu.
    { value: 'gpt-oss-120b-medium', label: 'GPT-OSS 120B (Medium)' },
  ]);

  const predefined = GEMINI_PREDEFINED_MODELS.OPTIONS;
  assert.equal(predefined[0]?.value, 'auto');
  const neon = predefined.find((option) => option.value === 'gemini-4-neon');
  assert.deepEqual(neon?.effort?.values.map((entry) => entry.value), ['low', 'medium', 'high', 'xhigh']);
  const carbon = predefined.find((option) => option.value === 'gemini-4-carbon');
  assert.deepEqual(carbon?.effort?.values.map((entry) => entry.value), ['low', 'medium', 'high']);
  const helium = predefined.find((option) => option.value === 'gemini-helium');
  assert.deepEqual(helium?.effort?.values.map((entry) => entry.value), ['low', 'medium', 'high', 'xhigh']);
  assert.equal(predefined.some((option) => option.value === 'gemini-pro-orchestrator-argon'), false);
  assert.ok(predefined.some((option) => option.value === 'gemini-pro-orchestrator' && option.label === 'Orchestrator (Carbon)'));
  assert.ok(predefined.some((option) => option.value === 'claude-opus-5-5'));
});

test('GeminiProvider normalizes live agy stream-json events and reports tokens without a made-up window', () => {
  const provider = providerRegistry.resolveProvider('gemini');
  assert.equal(provider.id, 'gemini');

  const sessions = new GeminiSessionsProvider();
  const delta = sessions.normalizeMessage(
    {
      event: 'step_update',
      step_update: {
        conversation_id: 'c1',
        step_index: 1,
        state: 'ACTIVE',
        step_type: 'agent_response',
        text_delta: 'OK',
      },
    },
    'c1',
  );
  assert.equal(delta.length, 1);
  assert.equal(delta[0]?.kind, 'stream_delta');
  assert.equal(delta[0]?.content, 'OK');

  const toolActive = sessions.normalizeMessage(
    {
      event: 'step_update',
      step_update: {
        conversation_id: 'c1',
        step_index: 2,
        state: 'ACTIVE',
        step_type: 'tool',
        tool_name: 'read_file',
        tool_info: { name: 'read_file', parameters: { Path: 'a.ts' } },
      },
    },
    'c1',
  );
  assert.equal(toolActive.length, 1);
  assert.equal(toolActive[0]?.kind, 'tool_use');
  assert.equal(toolActive[0]?.toolName, 'Read');
  assert.deepEqual(toolActive[0]?.toolInput, { file_path: 'a.ts' });

  const toolDone = sessions.normalizeMessage(
    {
      event: 'step_update',
      step_update: {
        conversation_id: 'c1',
        step_index: 2,
        state: 'DONE',
        step_type: 'tool',
        tool_name: 'read_file',
        tool_info: { name: 'read_file', output: '10 lines' },
      },
    },
    'c1',
  );
  assert.equal(toolDone.length, 1);
  assert.equal(toolDone[0]?.kind, 'tool_result');
  assert.equal(toolDone[0]?.toolId, toolActive[0]?.toolId);

  // agy transcript rows report input_tokens + cache_read_tokens + output_tokens
  // and share the same context-window resolution as `/token-usage` so history
  // refreshes keep the context bar's limit intact.
  const usage = buildGeminiTokenUsage({
    type: 'PLANNER_RESPONSE',
    model: 'gemini-4-neon-high',
    input_tokens: 12000,
    cache_read_tokens: 3000,
    output_tokens: 400,
  });
  assert.deepEqual(usage, {
    used: 15400,
    total: 1_000_000,
    // naru: agy acp compacts near its ~512K server default (antigravity-cli#1812).
    autoCompactAt: 512_000,
    autoCompactEstimated: true,
    inputTokens: 15000,
    outputTokens: 400,
    cacheReadTokens: 3000,
    cacheTokens: 3000,
    breakdown: { input: 15000, output: 400 },
  });

  const claudeUsage = buildGeminiTokenUsage(
    { type: 'PLANNER_RESPONSE', model: 'claude-opus-5-5-high', input_tokens: 1000, output_tokens: 200 },
    { reportedContextWindow: 1_048_576 },
  );
  assert.equal(claudeUsage?.total, 1_048_576);
});

test('pictures an agy step handled come back as an assistant row with images', async () => {
  // specs/gemini-agy.md D-1: agy names them only in its transcript (`media`),
  // keeps its own copy, and the live stream carries nothing — so the transcript
  // is the only path to a preview, and the copy has to reach naru's asset folder.
  const root = await mkdtemp(path.join(os.tmpdir(), 'agy-media-'));
  try {
    const logsDir = path.join(root, 'brain', 'conv-media-1', '.system_generated', 'logs');
    const mediaDir = path.join(logsDir, 'media');
    const assetsDir = path.join(root, 'assets');
    await mkdir(mediaDir, { recursive: true });
    const picturePath = path.join(mediaDir, 'step_2_media_0.png');
    await writeFile(picturePath, 'not-a-real-png-but-a-file', 'utf8');
    await writeFile(
      path.join(logsDir, 'transcript.jsonl'),
      [
        JSON.stringify({
          step_index: 0,
          type: 'USER_INPUT',
          source: 'USER_EXPLICIT',
          status: 'DONE',
          content: '<USER_REQUEST>\n화면을 찍어 줘\n</USER_REQUEST>\n<ADDITIONAL_METADATA>time</ADDITIONAL_METADATA>',
        }),
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          source: 'MODEL',
          status: 'DONE',
          thinking: 'taking a screenshot',
          tool_calls: [{ name: 'capture_browser_screenshot', args: {} }],
        }),
        JSON.stringify({
          step_index: 2,
          type: 'GENERIC',
          source: 'MODEL',
          status: 'DONE',
          content: 'Showing binary file of type image/png',
          media: [{ mime_type: 'image/png', uri: `file://${picturePath}` }],
        }),
      ].join('\n'),
      'utf8',
    );

    const result = await readAgyTranscriptMessages(path.join(logsDir, 'transcript.jsonl'), { assetsDir });
    const withImages = result.messages.filter((message) => Array.isArray(message.images));
    assert.equal(withImages.length, 1);
    const images = withImages[0]?.images as Array<{ path: string; name?: string }>;
    assert.equal(images.length, 1);
    assert.equal(images[0]?.name, 'step_2_media_0.png');
    assert.equal(path.dirname(images[0]!.path), assetsDir);
    assert.match(path.basename(images[0]!.path), /^agy-conv-media-1-step_2_media_0\.png$/);
    // The copy is what the chat's image route serves, so it has to be there.
    assert.equal(await readFile(images[0]!.path, 'utf8'), 'not-a-real-png-but-a-file');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('readAgyTranscriptMessages prefers sibling transcript_full.jsonl over truncated transcript.jsonl', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'agy-full-transcript-'));
  try {
    const logsDir = path.join(root, 'brain', 'conv-full-1', '.system_generated', 'logs');
    await mkdir(logsDir, { recursive: true });
    await writeFile(
      path.join(logsDir, 'transcript.jsonl'),
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        source: 'MODEL',
        status: 'DONE',
        content: 'short... <truncated 9342 bytes>',
      }),
      'utf8',
    );
    await writeFile(
      path.join(logsDir, 'transcript_full.jsonl'),
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        source: 'MODEL',
        status: 'DONE',
        content: 'complete untruncated answer body',
      }),
      'utf8',
    );

    const result = await readAgyTranscriptMessages(path.join(logsDir, 'transcript.jsonl'));
    assert.equal(result.messages.length, 1);
    assert.equal(result.messages[0]?.message?.content, 'complete untruncated answer body');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('readAgyTranscriptMessages drops a stopped tool call instead of shifting every later result onto its neighbour', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'agy-pairing-'));
  try {
    const logsDir = path.join(root, 'brain', 'conv-pair-1', '.system_generated', 'logs');
    await mkdir(logsDir, { recursive: true });
    const lines = [
      // A command the user stopped: CANCELED, and no result step follows.
      { step_index: 1, type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'CANCELED', tool_calls: [{ name: 'run_command', args: { CommandLine: '"sleep 99"' } }] },
      { step_index: 2, type: 'USER_INPUT', source: 'USER_EXPLICIT', status: 'DONE', content: '<USER_REQUEST>next</USER_REQUEST>' },
      // Three calls at once, each answered in order.
      { step_index: 3, type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', tool_calls: [
        { name: 'update_steps', args: { steps: '[]' } },
        { name: 'call_mcp_tool', args: { ServerName: '"naru"', ToolName: '"send_file"', Arguments: '{"path":"/tmp/a.png"}' } },
        { name: 'run_command', args: { CommandLine: '"echo hi"' } },
      ] },
      { step_index: 4, type: 'GENERIC', source: 'MODEL', status: 'DONE', content: 'OK' },
      { step_index: 5, type: 'GENERIC', source: 'MODEL', status: 'DONE', content: '{"sent":true,"name":"a.png","asset":"x-a.png","size":1,"mimeType":"image/png"}' },
      { step_index: 6, type: 'GENERIC', source: 'MODEL', status: 'DONE', content: 'Command exited with code 0.\n\nCommand output:\nhi' },
    ];
    await writeFile(path.join(logsDir, 'transcript.jsonl'), lines.map((line) => JSON.stringify(line)).join('\n'), 'utf8');

    const result = await readAgyTranscriptMessages(path.join(logsDir, 'transcript.jsonl'));
    const uses = result.messages.filter((m) => m.type === 'tool_use');
    const results = result.messages.filter((m) => m.type === 'tool_result');
    const resultFor = (toolName: string) => {
      const use = [...uses].reverse().find((m) => m.toolName === toolName);
      return results.find((m) => m.toolCallId === use?.toolCallId)?.output;
    };
    assert.equal(results.length, 3);
    assert.match(String(resultFor('mcp__naru__send_file')), /"sent":true/);
    assert.match(String(resultFor('Bash')), /hi/);
    // The stopped call keeps no result rather than taking the next one's.
    assert.equal(results.some((m) => m.toolCallId === uses[0]?.toolCallId), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('readAgyTranscriptMessages assigns unique uuids when overlapping runs collide on step_index', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'agy-dup-step-'));
  try {
    const logsDir = path.join(root, 'brain', 'conv-dup-1', '.system_generated', 'logs');
    await mkdir(logsDir, { recursive: true });
    const lines = [
      { step_index: 379, type: 'USER_INPUT', source: 'USER_EXPLICIT', status: 'DONE', created_at: '2026-12-21T06:44:39Z', content: '<USER_REQUEST>second prompt</USER_REQUEST>' },
      { step_index: 379, type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', created_at: '2026-12-21T06:44:35Z', content: 'first reply' },
      { step_index: 381, type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', created_at: '2026-12-21T06:44:39Z', content: 'second pre-tool' },
      { step_index: 381, type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', created_at: '2026-12-21T06:44:47Z', content: 'first final reply' },
    ];
    await writeFile(path.join(logsDir, 'transcript.jsonl'), lines.map((line) => JSON.stringify(line)).join('\n'), 'utf8');

    const result = await readAgyTranscriptMessages(path.join(logsDir, 'transcript.jsonl'));
    const uuids = result.messages.map((m) => m.uuid);
    assert.deepEqual(uuids, ['agy_step_379', 'agy_step_379_dup_1', 'agy_step_381', 'agy_step_381_dup_1']);
    assert.equal(new Set(uuids).size, uuids.length, 'every message must receive a unique uuid');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('resolveGeminiCliPath discovers Windows %LOCALAPPDATA%\\agy\\bin\\agy.exe when omitted from PATH', () => {
  const expected = 'C:\\Users\\user.DESKTOP-XYZ5678\\AppData\\Local\\agy\\bin\\agy.exe';
  const resolved = resolveGeminiCliPath(undefined, {
    platform: 'win32',
    homedir: () => 'C:\\Users\\user.DESKTOP-XYZ5678',
    env: {
      Path: 'C:\\Windows\\System32;C:\\Program Files\\nodejs\\',
      LOCALAPPDATA: 'C:\\Users\\user.DESKTOP-XYZ5678\\AppData\\Local',
    },
    existsSync: (target) => String(target) === expected,
  });

  assert.equal(resolved, expected);

  const enrichedEnv = withCliDirOnPath(
    { Path: 'C:\\Windows\\System32' },
    expected,
    'win32',
  );
  assert.equal(
    enrichedEnv.Path,
    'C:\\Users\\user.DESKTOP-XYZ5678\\AppData\\Local\\agy\\bin;C:\\Windows\\System32',
  );
});

test('resolveGeminiCliPath discovers POSIX ~/.local/bin/agy and honors explicit AGY_PATH', () => {
  const expected = '/Users/tester/.local/bin/agy';
  const resolved = resolveGeminiCliPath(undefined, {
    platform: 'darwin',
    homedir: () => '/Users/tester',
    env: { PATH: '/usr/bin:/bin' },
    existsSync: (target) => String(target) === expected,
  });
  assert.equal(resolved, expected);

  assert.equal(
    resolveGeminiCliPath('"/custom/path/agy"', { platform: 'darwin', existsSync: () => false }),
    '/custom/path/agy',
  );
});
