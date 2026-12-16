import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';

import { browserUseService } from '@/modules/browser-use/index.js';
import { readAgyUserRequest } from '@/modules/flow/work-log.parse.agy.js';
import { createKitBridge } from '@/modules/naru-kit/naru-kit.bridge.js';
import { isLocalBridgeRequest } from '@/modules/naru-kit/naru-kit.routes.js';
import { buildNaruKit } from '@/modules/naru-kit/naru-kit.tools.js';
import { PEER_NOTE_INSTRUCTIONS, PEER_TOOL_INSTRUCTIONS } from '@/modules/peer-notes/index.js';
import { codexOptionsForKit } from '@/modules/providers/list/codex/codex-runtime.provider.js';
import { SCHEDULE_INSTRUCTIONS, SCHEDULE_INSTRUCTIONS_COMMON } from '@/modules/scheduled-messages/scheduled-messages.tool.js';
import { SEND_FILE_INSTRUCTIONS } from '@/modules/send-file/index.js';
import { SCREEN_INSTRUCTIONS_CLAUDE, SCREEN_INSTRUCTIONS_OTHER, SCREEN_PLUGIN_DIR } from '@/modules/side-view/computer-screen.skill.js';
import { PREVIEW_INSTRUCTIONS_CLAUDE, PREVIEW_INSTRUCTIONS_OTHER, PREVIEW_PLUGIN_DIR, PREVIEW_SKILL_FILE } from '@/modules/side-view/side-view.skill.js';
import { handleSendFileMcpMessage, readBridgeTarget } from '@/modules/send-file/send-file-mcp.js';
import { stripNaruContext, wrapNaruContext } from '@/shared/naru-context.js';

const echo = tool('echo', 'Echo a word.', { word: z.string() }, async (args) => ({ content: [{ type: 'text' as const, text: `echo ${args.word}` }] }));
const risky = tool('browser_click', 'Click.', { x: z.number() }, async () => ({ content: [{ type: 'text' as const, text: 'clicked' }] }));

function makeRun(permissionMode = 'default') {
  const sent: Array<Record<string, unknown>> = [];
  return {
    sent,
    run: {
      provider: 'codex',
      appSessionId: 'app-1',
      tools: [echo, risky],
      autoAllowNames: ['mcp__naru__echo'],
      writer: { send: (message: unknown) => { sent.push(message as Record<string, unknown>); } },
      permissionMode,
      skipPermissions: false,
    },
  };
}

test('the bridge lists the run’s tools with JSON schemas and runs an auto-allowed one at once', async () => {
  const bridge = createKitBridge();
  const { run, sent } = makeRun();
  const token = bridge.open(run);
  assert.equal(bridge.find(token), run);
  assert.equal(bridge.find('nope'), null);
  const listed = bridge.list(run);
  assert.deepEqual(listed.map((t) => t.name), ['echo', 'browser_click']);
  assert.equal((listed[0].inputSchema as { properties: Record<string, unknown> }).properties.word !== undefined, true);
  assert.equal('$schema' in listed[0].inputSchema, false);
  assert.deepEqual(await bridge.call(run, 'echo', { word: 'hi' }), { content: [{ type: 'text', text: 'echo hi' }] });
  assert.equal(sent.length, 0, 'no approval card for an auto-allowed tool');
  assert.equal((await bridge.call(run, 'echo', { word: 5 })).isError, true, 'arguments are checked against the schema');
  assert.equal((await bridge.call(run, 'missing', {})).isError, true);
});

test('a tool that is not auto-allowed shows the approval card and runs only when allowed (naru-turn §5)', async () => {
  const bridge = createKitBridge();
  const { run, sent } = makeRun('default');
  const pending = bridge.call(run, 'browser_click', { x: 1 });
  await new Promise((r) => setImmediate(r));
  const card = sent.find((m) => m.kind === 'permission_request');
  assert.ok(card, 'a permission_request went out on the run’s stream');
  assert.equal(card.toolName, 'mcp__naru__browser_click');
  assert.equal(bridge.permissions.listPending('app-1').length, 1);
  bridge.permissions.resolve(String(card.requestId), { allow: true });
  assert.deepEqual(await pending, { content: [{ type: 'text', text: 'clicked' }] });
  assert.ok(sent.some((m) => m.kind === 'permission_resolved'));

  const declined = bridge.call(run, 'browser_click', { x: 2 });
  await new Promise((r) => setImmediate(r));
  const second = sent.filter((m) => m.kind === 'permission_request')[1];
  bridge.permissions.resolve(String(second.requestId), { allow: false, message: 'no' });
  assert.deepEqual(await declined, { content: [{ type: 'text', text: 'no' }], isError: true });
});

test('bypass mode and the global skip switch never ask; an unanswered card is refused', async () => {
  // The bridge's timers do not hold the process; this one does, for the test.
  const keepAlive = setTimeout(() => {}, 1000);
  const bridge = createKitBridge({ approvalTimeoutMs: 20 });
  const bypass = makeRun('bypassPermissions');
  assert.equal((await bridge.call(bypass.run, 'browser_click', { x: 1 })).isError, undefined);
  assert.equal(bypass.sent.length, 0);
  const skip = makeRun('default');
  skip.run.skipPermissions = true;
  assert.equal((await bridge.call(skip.run, 'browser_click', { x: 1 })).isError, undefined);
  const silent = makeRun('default');
  const result = await bridge.call(silent.run, 'browser_click', { x: 1 });
  assert.equal(result.isError, true);
  assert.ok(silent.sent.some((m) => m.kind === 'permission_cancelled'));
  clearTimeout(keepAlive);
});

test('the bridge route answers only requests made on this computer, never through a proxy', () => {
  assert.equal(isLocalBridgeRequest({ headers: { host: '127.0.0.1:3001' } }), true);
  assert.equal(isLocalBridgeRequest({ headers: { host: 'localhost:3001' } }), true);
  assert.equal(isLocalBridgeRequest({ headers: { host: 'studio.tail1234.ts.net' } }), false);
  assert.equal(isLocalBridgeRequest({ headers: { host: '127.0.0.1:3001', 'tailscale-user-login': 'me@example.com' } }), false);
  assert.equal(isLocalBridgeRequest({ headers: { host: '127.0.0.1:3001', 'x-forwarded-for': '100.1.2.3' } }), false);
});

test('the stdio bridge forwards to naru with the run’s token, and stays the local send_file tool without one', async () => {
  const calls: Array<{ url: string; auth: string; body: unknown }> = [];
  const fakeFetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, auth: String((init.headers as Record<string, string>).authorization), body: JSON.parse(String(init.body)) });
    const payload = url.endsWith('/tools/list') ? { tools: [{ name: 'schedule_message' }] } : { content: [{ type: 'text', text: 'ok' }] };
    return { ok: true, json: async () => payload } as Response;
  }) as typeof fetch;
  const bridge = { url: 'http://127.0.0.1:3001/api/naru-mcp', token: 't0k', fetch: fakeFetch };
  const listed = await handleSendFileMcpMessage({ id: 1, method: 'tools/list' }, { cwd: null, bridge });
  assert.deepEqual((listed?.result as { tools: unknown[] }).tools, [{ name: 'schedule_message' }]);
  const called = await handleSendFileMcpMessage({ id: 2, method: 'tools/call', params: { name: 'schedule_message', arguments: { content: 'x' } } }, { cwd: null, bridge });
  assert.deepEqual(called?.result, { content: [{ type: 'text', text: 'ok' }] });
  assert.equal(calls[1].auth, 'Bearer t0k');
  assert.deepEqual(calls[1].body, { name: 'schedule_message', arguments: { content: 'x' } });

  const down = { ...bridge, fetch: (async () => { throw new Error('down'); }) as typeof fetch };
  const fallback = await handleSendFileMcpMessage({ id: 3, method: 'tools/list' }, { cwd: null, bridge: down });
  assert.deepEqual((fallback?.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name), ['send_file']);
  assert.equal(readBridgeTarget({}), null);
  assert.deepEqual(readBridgeTarget({ NARU_MCP_URL: 'http://x/api/naru-mcp/', NARU_MCP_TOKEN: 'k' }), { url: 'http://x/api/naru-mcp', token: 'k' });
});

test('Codex gets naru’s instructions after the user’s own, and the token only through its environment', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'naru-codex-cfg-'));
  const config = path.join(dir, 'config.toml');
  writeFileSync(config, 'developer_instructions = "Always answer in Korean."\nmodel = "x"\n');
  const kit = { instructions: 'NARU RULES', bridge: { command: '/node', args: ['/bridge.js'], env: { NARU_MCP_URL: 'http://127.0.0.1:3001/api/naru-mcp', NARU_MCP_TOKEN: 'secret-token' } } };
  const options = await codexOptionsForKit(kit, config);
  assert.equal(options?.config.developer_instructions, 'Always answer in Korean.\n\nNARU RULES');
  assert.deepEqual(options?.config.mcp_servers.naru.env_vars, ['NARU_MCP_URL', 'NARU_MCP_TOKEN']);
  assert.equal(JSON.stringify(options?.config).includes('secret-token'), false, 'the token is never in the --config arguments');
  assert.equal(options?.env.NARU_MCP_TOKEN, 'secret-token');
  // Windows spells it Path; the variable is the same either way.
  const pathKey = Object.keys(options?.env ?? {}).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
  assert.equal(options?.env[pathKey], process.env.PATH, 'the rest of the environment is kept');
  assert.equal(await codexOptionsForKit(null), undefined);
});

test('naru’s context in front of a prompt is taken out wherever a transcript is shown', () => {
  const wrapped = wrapNaruContext('rules\nmore', '사이드바 고쳐 줘');
  assert.equal(stripNaruContext(wrapped), '사이드바 고쳐 줘');
  assert.equal(wrapNaruContext('', 'x'), 'x');
  assert.equal(readAgyUserRequest(`<USER_REQUEST>\n${wrapped}\n</USER_REQUEST>`), '사이드바 고쳐 줘');
});

test('the kit: Claude keeps its SendMessage and full schedule text; the others get conversation tools and the common text', async () => {
  const base = { cwd: '/tmp/none', appSessionId: () => 'app-1', userId: 1, runOptions: {}, aside: false };
  const claude = await buildNaruKit({ ...base, provider: 'claude' });
  const codex = await buildNaruKit({ ...base, provider: 'codex' });
  assert.equal(claude.instructions[0], SEND_FILE_INSTRUCTIONS);
  assert.ok(claude.instructions.includes(PEER_NOTE_INSTRUCTIONS));
  assert.ok(claude.instructions.includes(SCHEDULE_INSTRUCTIONS));
  assert.ok(!claude.tools.some((t) => t.name === 'send_to_conversation'));
  assert.ok(codex.instructions.includes(PEER_TOOL_INSTRUCTIONS));
  assert.ok(codex.instructions.includes(SCHEDULE_INSTRUCTIONS_COMMON));
  assert.ok(!codex.instructions.join(' ').includes('ScheduleWakeup'), 'no Claude tool names for Codex');
  assert.ok(codex.tools.some((t) => t.name === 'send_to_conversation'));
  assert.ok(codex.autoAllowNames.includes('mcp__naru__send_to_conversation'));
  // Same tools otherwise, same order.
  const shared = (names: string[]) => names.filter((n) => !['list_conversations', 'send_to_conversation'].includes(n));
  assert.deepEqual(shared(codex.tools.map((t) => t.name)), claude.tools.map((t) => t.name));
  assert.ok(claude.tools.map((t) => t.name).slice(0, 2).join() === 'send_file,request_browser_login');
});

test('the test-server skill comes with a browser to show it: a plugin for Claude, its file for the others (side-view §15.13)', async (t) => {
  const base = { cwd: '/tmp/none', appSessionId: () => 'app-1', userId: 1, runOptions: {}, aside: false };
  t.mock.method(browserUseService, 'isEnabled', () => true);
  const claude = await buildNaruKit({ ...base, provider: 'claude' });
  const gemini = await buildNaruKit({ ...base, provider: 'gemini' });
  assert.equal(claude.previewPluginDir, PREVIEW_PLUGIN_DIR);
  assert.ok(claude.instructions.includes(PREVIEW_INSTRUCTIONS_CLAUDE));
  assert.equal(gemini.previewPluginDir, null);
  assert.ok(gemini.instructions.includes(PREVIEW_INSTRUCTIONS_OTHER));
  assert.ok(PREVIEW_INSTRUCTIONS_OTHER.includes(PREVIEW_SKILL_FILE));
  // The plugin and skill names make the "naru-preview:test-server" the instructions name.
  assert.equal(JSON.parse(readFileSync(path.join(PREVIEW_PLUGIN_DIR, '.claude-plugin', 'plugin.json'), 'utf8')).name, 'naru-preview');
  const skill = readFileSync(PREVIEW_SKILL_FILE, 'utf8');
  assert.match(skill, /^---\nname: test-server\n/);
  assert.match(skill, /AskUserQuestion/);
  t.mock.method(browserUseService, 'isEnabled', () => false);
  const none = await buildNaruKit({ ...base, provider: 'claude' });
  assert.equal(none.previewPluginDir, null);
  assert.ok(!none.instructions.includes(PREVIEW_INSTRUCTIONS_CLAUDE));
});

test('the computer-screen skill is on every turn: a plugin for Claude, its file for the others (specs/computer-screen.md)', async () => {
  const base = { cwd: '/tmp/none', appSessionId: () => 'app-1', userId: 1, runOptions: {}, aside: false };
  const claude = await buildNaruKit({ ...base, provider: 'claude' });
  const codex = await buildNaruKit({ ...base, provider: 'codex' });
  assert.equal(claude.screenPluginDir, SCREEN_PLUGIN_DIR);
  assert.ok(claude.instructions.includes(SCREEN_INSTRUCTIONS_CLAUDE));
  assert.equal(codex.screenPluginDir, null);
  assert.ok(codex.instructions.includes(SCREEN_INSTRUCTIONS_OTHER));
  // A sub-agent gets neither.
  const sub = await buildNaruKit({ ...base, provider: 'claude', subagent: true });
  assert.equal(sub.screenPluginDir, null);
  assert.ok(!sub.instructions.includes(SCREEN_INSTRUCTIONS_CLAUDE));
});

test('a Gemini run gets naru\'s tools (and Aside) as its own conversation\'s MCP servers, the token in the environment', async () => {
  const { buildAcpMcpServers } = await import('@/modules/providers/list/gemini/gemini-runtime.provider.js');
  const kit = { bridge: { command: '/node', args: ['/mcp.ts'], env: { NARU_MCP_URL: 'http://127.0.0.1:1/api/naru-mcp', NARU_MCP_TOKEN: 'secret' } }, aside: { command: '/bin/aside', args: ['mcp'] } };
  assert.deepEqual(buildAcpMcpServers(kit, null), [
    { name: 'naru', command: '/node', args: ['/mcp.ts'], env: [{ name: 'NARU_MCP_URL', value: 'http://127.0.0.1:1/api/naru-mcp' }, { name: 'NARU_MCP_TOKEN', value: 'secret' }] },
    { name: 'aside', command: '/bin/aside', args: ['mcp'], env: [] },
  ]);
  // A run outside a chat still gets the file card (naru's server on its own).
  assert.deepEqual(buildAcpMcpServers(null, { command: '/node', args: ['/mcp.ts'] }), [{ name: 'naru', command: '/node', args: ['/mcp.ts'], env: [] }]);
  assert.deepEqual(buildAcpMcpServers(null, null), []);
});
