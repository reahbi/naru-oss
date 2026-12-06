import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  mapAgyToolCall,
  readSendFileResult,
  stripAgyTimingPreamble,
} from '@/modules/providers/list/gemini/gemini-sessions.provider.js';
import {
  AGY_MCP_SERVER_NAME,
  agyManagedEntriesFile,
  removeNaruAgyMcpEntries,
} from '@/modules/providers/list/gemini/gemini-send-file-mcp.js';
import { handleSendFileMcpMessage } from '@/modules/send-file/send-file-mcp.js';

test('naru send-file MCP server answers initialize, tools/list and tools/call', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'naru-mcp-'));
  try {
    const filePath = path.join(dir, 'report.txt');
    await writeFile(filePath, 'naru', 'utf8');

    const initialize = await handleSendFileMcpMessage(
      { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
      { cwd: dir },
    );
    assert.equal((initialize?.result as { protocolVersion?: string })?.protocolVersion, '2025-06-18');

    const listed = await handleSendFileMcpMessage({ id: 2, method: 'tools/list' }, { cwd: dir });
    const tools = (listed?.result as { tools: Array<{ name: string }> }).tools;
    assert.deepEqual(tools.map((entry) => entry.name), ['send_file']);

    const called = await handleSendFileMcpMessage(
      { id: 3, method: 'tools/call', params: { name: 'send_file', arguments: { path: filePath, caption: '보고서' } } },
      { cwd: dir },
    );
    const text = ((called?.result as { content: Array<{ text: string }> }).content)[0].text;
    const shared = JSON.parse(text) as { sent: boolean; name: string; caption: string };
    assert.equal(shared.sent, true);
    assert.equal(shared.name, 'report.txt');
    assert.equal(shared.caption, '보고서');

    // The same rules Claude's copy follows: a credential name is refused.
    const refused = await handleSendFileMcpMessage(
      { id: 4, method: 'tools/call', params: { name: 'send_file', arguments: { path: path.join(dir, 'id_rsa') } } },
      { cwd: dir },
    );
    assert.equal((refused?.result as { isError?: boolean })?.isError, true);

    // A notification (no id) is never answered.
    assert.equal(await handleSendFileMcpMessage({ method: 'notifications/initialized' }, { cwd: dir }), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('agy MCP calls map to the tool names naru draws', () => {
  // specs/gemini-agy.md D-2: agy reports every MCP call as `call_mcp_tool`, with
  // the server and tool inside its arguments — as plain values in the live
  // stream and as JSON-encoded strings in the transcript.
  const live = mapAgyToolCall('call_mcp_tool', {
    ServerName: 'naru',
    ToolName: 'send_file',
    Arguments: { path: '/tmp/report.txt', caption: 'r' },
  });
  assert.equal(live.toolName, 'mcp__naru__send_file');
  assert.deepEqual(live.toolInput, { path: '/tmp/report.txt', caption: 'r' });

  const recorded = mapAgyToolCall('call_mcp_tool', {
    ServerName: '"naru"',
    ToolName: '"send_file"',
    Arguments: '{"path":"/tmp/report.txt"}',
  });
  assert.equal(recorded.toolName, 'mcp__naru__send_file');
  assert.deepEqual(recorded.toolInput, { path: '/tmp/report.txt' });

  const other = mapAgyToolCall('call_mcp_tool', { ServerName: '"github"', ToolName: '"list_issues"', Arguments: '{}' });
  // provider-parity: the same `mcp__<server>__<tool>` names Claude and Codex report.
  assert.equal(other.toolName, 'mcp__github__list_issues');
  assert.equal(mapAgyToolCall('call_mcp_tool', { ServerName: 'naru', ToolName: 'speak', Arguments: '{}' }).toolName, 'mcp__naru__speak');
  assert.equal(mapAgyToolCall('call_mcp_tool', { ServerName: 'naru', ToolName: 'request_browser_login', Arguments: '{}' }).toolName, 'mcp__naru__request_browser_login');
  // agy can write its timing preamble twice; the card's JSON must come out clean.
  assert.equal(stripAgyTimingPreamble('Created At: a\nCompleted At: b\nCreated At: a\nCompleted At: b\n{"queued":true}'), '{"queued":true}');

  // Built-in agy tools map onto naru's canonical tool shapes, unwrapping
  // JSON-encoded transcript arguments as well as plain live parameters.
  assert.deepEqual(
    mapAgyToolCall('read_file', { Path: '"/repo/a.ts"' }),
    { toolName: 'Read', toolInput: { file_path: '/repo/a.ts' } },
  );
  assert.deepEqual(
    mapAgyToolCall('view_file', { AbsolutePath: '/repo/b.ts' }),
    { toolName: 'Read', toolInput: { file_path: '/repo/b.ts' } },
  );
  assert.deepEqual(
    mapAgyToolCall('edit_file', { Path: '"/repo/a.ts"', Target: '"old"', Replacement: '"new"' }),
    { toolName: 'Edit', toolInput: { file_path: '/repo/a.ts', old_string: 'old', new_string: 'new' } },
  );
  assert.deepEqual(
    mapAgyToolCall('write_file', { Path: '/repo/c.ts', Content: 'hello' }),
    { toolName: 'Write', toolInput: { file_path: '/repo/c.ts', content: 'hello' } },
  );
  assert.deepEqual(
    mapAgyToolCall('run_command', { CommandLine: '"git status"', toolSummary: '"Check git status"' }),
    { toolName: 'Bash', toolInput: { command: 'git status', description: 'Check git status' } },
  );
  assert.deepEqual(
    mapAgyToolCall('search_web', { query: '"naru"' }),
    { toolName: 'WebSearch', toolInput: { query: 'naru' } },
  );
  assert.deepEqual(
    mapAgyToolCall('update_steps', { steps: '[{"title":"Step 1","status":"done"},{"title":"Step 2","status":"in_progress"}]' }),
    {
      toolName: 'TodoWrite',
      toolInput: {
        todos: [
          { content: 'Step 1', status: 'completed' },
          { content: 'Step 2', status: 'in_progress' },
        ],
      },
    },
  );
  assert.deepEqual(
    mapAgyToolCall('ask_question', { questions: [{ question: 'Proceed?', options: ['Yes', 'No'], is_multi_select: false }] }),
    {
      toolName: 'AskUserQuestion',
      toolInput: { questions: [{ question: 'Proceed?', options: [{ label: 'Yes' }, { label: 'No' }] }] },
    },
  );
  assert.deepEqual(
    mapAgyToolCall('ask_question', {
      questions: JSON.stringify([{ question: 'Color?', options: ['Red', 'Blue'], is_multi_select: true }]),
    }),
    {
      toolName: 'AskUserQuestion',
      toolInput: { questions: [{ question: 'Color?', options: [{ label: 'Red' }, { label: 'Blue' }], multiSelect: true }] },
    },
  );
  assert.deepEqual(
    mapAgyToolCall('generate_image', { Prompt: '"ink painting"', ImageName: '"boat"' }),
    { toolName: 'generate_image', toolInput: { Prompt: 'ink painting', ImageName: 'boat' } },
  );

  assert.equal(
    stripAgyTimingPreamble('Created At: 2026-11-27T10:00:00+09:00\nCompleted At: 2026-11-27T10:00:01+09:00\nCommand exited with code 0.\n'),
    'Command exited with code 0.\n',
  );
});

test('the file descriptor is read out of agy own output preamble', () => {
  const output = [
    'Created At: 2026-11-22T13:06:50+09:00',
    'Completed At: 2026-11-22T13:06:53+09:00',
    '{"sent":true,"name":"report.txt","asset":"1-report.txt","size":28,"mimeType":"text/plain","caption":null}',
  ].join('\n');
  assert.equal(JSON.parse(readSendFileResult(output)).asset, '1-report.txt');
  assert.equal(readSendFileResult('nothing here'), 'nothing here');
});

test('naru takes its own entries out of agy config and leaves the user\'s', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'agy-mcp-home-'));
  try {
    // No agy on this computer: nothing to do.
    assert.deepEqual(await removeNaruAgyMcpEntries({ homedir: () => home }), []);

    const configDir = path.join(home, '.gemini', 'config');
    await mkdir(configDir, { recursive: true });
    const configPath = path.join(configDir, 'mcp_config.json');
    const naruEntry = { command: '/usr/bin/node', args: ['/x/node_modules/tsx/dist/cli.mjs', '--tsconfig', '/x/server/tsconfig.json', '/x/server/modules/send-file/send-file-mcp.ts'] };
    await writeFile(configPath, JSON.stringify({ mcpServers: { other: { command: 'echo' }, [AGY_MCP_SERVER_NAME]: naruEntry, aside: { command: '/bin/aside', args: ['mcp'] } } }), 'utf8');
    await mkdir(path.join(home, '.naru'), { recursive: true });
    await writeFile(agyManagedEntriesFile(home), JSON.stringify({ aside: { command: '/bin/aside', args: ['mcp'] } }), 'utf8');

    assert.deepEqual(await removeNaruAgyMcpEntries({ homedir: () => home }), [AGY_MCP_SERVER_NAME, 'aside']);
    const after = JSON.parse(await readFile(configPath, 'utf8')) as { mcpServers: Record<string, unknown> };
    assert.deepEqual(Object.keys(after.mcpServers), ['other']);
    assert.deepEqual(await removeNaruAgyMcpEntries({ homedir: () => home }), [], 'nothing left to remove');

    // A `naru` or `aside` entry the user made is theirs.
    await writeFile(configPath, JSON.stringify({ mcpServers: { [AGY_MCP_SERVER_NAME]: { command: 'my-naru' }, aside: { command: '/opt/aside', args: ['mcp'] } } }), 'utf8');
    assert.deepEqual(await removeNaruAgyMcpEntries({ homedir: () => home }), []);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
