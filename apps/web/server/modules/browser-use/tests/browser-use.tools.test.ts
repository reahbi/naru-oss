import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';

import { closeConnection, initializeDatabase } from '@/modules/database/index.js';
import { browserUseService, claimSession } from '@/modules/browser-use/browser-use.service.js';
import { BROWSER_TOOL_INSTRUCTIONS, BROWSER_TOOL_INSTRUCTIONS_NO_ASIDE, PANE_TOOL_INSTRUCTIONS, browserToolInstructions, createBrowserTools, pageView } from '@/modules/browser-use/browser-use.tools.js';

// naru (M13, docs/specs/browser-login.md §6.3): browser tools on the naru SDK MCP server, not in ~/.claude.json.

const previous = { db: process.env.DATABASE_PATH, home: process.env.HOME, profile: process.env.USERPROFILE };
let home = '';
before(async () => {
  closeConnection();
  const dir = await mkdtemp(path.join(os.tmpdir(), 'browser-tools-'));
  home = path.join(dir, 'home');
  fs.mkdirSync(home);
  process.env.DATABASE_PATH = path.join(dir, 'auth.db');
  // Provider MCP configs are read from the home folder: never the real one here.
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  await initializeDatabase();
});
after(() => {
  closeConnection();
  for (const [key, value] of [['DATABASE_PATH', previous.db], ['HOME', previous.home], ['USERPROFILE', previous.profile]] as const) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});

const SHOT = Buffer.from('jpeg bytes').toString('base64');
const session = { id: 's1', status: 'ready', url: 'https://x/', screenshotDataUrl: `data:image/jpeg;base64,${SHOT}`, tabId: 't0123456789ab' };

test('screenshots go out as an image block, never as a data URL in the text (#1618)', () => {
  const result = pageView({ session, text: 'Visible' });
  assert.equal(result.content.length, 2);
  assert.doesNotMatch(result.content[0].type === 'text' ? result.content[0].text : '', /base64|screenshotDataUrl/);
  assert.deepEqual(result.content[1], { type: 'image', data: SHOT, mimeType: 'image/jpeg' });
  assert.equal(pageView({ session: { id: 'x' } }).content.length, 1);
});

test('the tool list matches upstream\'s, and each call on a session checks it belongs to this conversation', async () => {
  const calls: string[] = [];
  const fake = {
    assertOwner: (id: string, owner: string | null) => {
      calls.push(`owner ${id} ${owner}`);
      if (id !== 's1') throw new Error('Browser session not found.');
    },
    createAgentSession: async (options: unknown) => { calls.push(`create ${JSON.stringify(options)}`); return session; },
    listAgentSessions: async (owner: string | null) => { calls.push(`list ${owner}`); return [session]; },
    agentSnapshot: async () => ({ session, text: 'page' }),
    agentNavigate: async (_id: string, url: string) => { calls.push(`navigate ${url}`); return session; },
    agentHighlight: async (_id: string, input: unknown) => {
      calls.push(`highlight ${JSON.stringify(input)}`);
      return { session, activeCount: 1, target: { index: 1, tag: 'button', label: '여기', rect: { x: 10, y: 20, width: 80, height: 32 }, viewport: { width: 1280, height: 720 } } };
    },
  } as unknown as typeof browserUseService;
  const tools = createBrowserTools({ ownerId: () => 'conv-1' }, fake);
  assert.deepEqual(tools.map((item) => item.name), [
    'browser_create_session', 'browser_list_sessions', 'browser_snapshot', 'browser_take_screenshot', 'browser_navigate',
    'browser_history', 'browser_inspect', 'browser_highlight', 'browser_click', 'browser_type', 'browser_fill_form', 'browser_press_key', 'browser_select_option', 'browser_upload_file',
    'browser_wait_for', 'browser_tabs', 'browser_close_session',
  ]);
  const byName = Object.fromEntries(tools.map((item) => [item.name, item])) as Record<string, any>;
  const created = await byName.browser_create_session.handler({}, {});
  assert.equal(JSON.parse(created.content[0].text).tabId, 't0123456789ab');
  assert.doesNotMatch(created.content[0].text, /base64/);
  const shot = await byName.browser_take_screenshot.handler({ sessionId: 's1' }, {});
  assert.deepEqual(shot.content.map((block: { type: string }) => block.type), ['text', 'image']);
  const refused = await byName.browser_navigate.handler({ sessionId: 'someone-elses', url: 'https://x' }, {});
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /not found/);
  await byName.browser_navigate.handler({ sessionId: 's1', url: 'https://example.com' }, {});
  const highlighted = await byName.browser_highlight.handler({ sessionId: 's1', selector: '#save', label: '여기' }, {});
  assert.equal(highlighted.isError, undefined);
  assert.equal(JSON.parse(highlighted.content[0].text).activeCount, 1);
  await byName.browser_list_sessions.handler({}, {});
  assert.deepEqual(calls, [
    'create {"profileName":null,"ownerId":"conv-1"}',
    'owner s1 conv-1',
    'owner someone-elses conv-1',
    'owner s1 conv-1',
    'navigate https://example.com',
    'owner s1 conv-1',
    'highlight {"selector":"#save","label":"여기"}',
    'list conv-1',
  ]);
  assert.match(BROWSER_TOOL_INSTRUCTIONS, /`request_browser_login` with `browser: "chrome"`/);
});

test('with Aside the browser is the test browser; without it, it is the browser for web work; with a pane it switches cleanly (naru-kit §4.4)', () => {
  assert.equal(browserToolInstructions({ aside: true }), BROWSER_TOOL_INSTRUCTIONS);
  assert.equal(browserToolInstructions({ aside: false }), BROWSER_TOOL_INSTRUCTIONS_NO_ASIDE);
  assert.equal(browserToolInstructions({ aside: true, hasPane: true }), PANE_TOOL_INSTRUCTIONS);
  assert.equal(browserToolInstructions({ aside: false, hasPane: true }), PANE_TOOL_INSTRUCTIONS);
  assert.match(BROWSER_TOOL_INSTRUCTIONS, /test browser only/);
  assert.match(BROWSER_TOOL_INSTRUCTIONS, /Aside/);
  assert.doesNotMatch(BROWSER_TOOL_INSTRUCTIONS_NO_ASIDE, /test browser only/);
  assert.match(BROWSER_TOOL_INSTRUCTIONS_NO_ASIDE, /`request_browser_login` with `browser: "chrome"`/);
  assert.match(BROWSER_TOOL_INSTRUCTIONS_NO_ASIDE, /browser_create_session/);
  assert.match(BROWSER_TOOL_INSTRUCTIONS_NO_ASIDE, /Never ask for a password/);
  assert.match(PANE_TOOL_INSTRUCTIONS, /side-view browser/i);
  assert.match(PANE_TOOL_INSTRUCTIONS, /browser_inspect/);
});

test('a session made before the conversation had an id is adopted by it; others stay out', () => {
  const early = { ownerId: 'agent' };
  assert.equal(claimSession(early, 'conv-1'), true);
  assert.equal(early.ownerId, 'conv-1');
  assert.equal(claimSession(early, 'conv-2'), false);
  assert.equal(claimSession(early, null), true, 'the panel (no owner) sees every session');
});

test('turning the browser on writes no MCP entry; startup removes only an old naru-browser entry', async () => {
  const config = path.join(home, '.claude.json');
  await browserUseService.updateSettings({ enabled: true });
  assert.equal(browserUseService.isEnabled(), true);
  assert.equal(fs.existsSync(config), false, 'nothing was registered in ~/.claude.json');

  fs.writeFileSync(config, JSON.stringify({
    numStartups: 7,
    mcpServers: {
      'naru-browser': { type: 'stdio', command: 'cloudcli', args: ['browser-use-mcp'] },
      aside: { type: 'stdio', command: 'aside', args: ['mcp'] },
    },
    projects: { '/p': { mcpServers: { 'naru-browser': { command: 'x' } } } },
  }, null, 2));
  const result = await browserUseService.removeLegacyUserMcp();
  assert.ok(result.removed.includes('claude'));
  const after = JSON.parse(await readFile(config, 'utf8'));
  assert.deepEqual(Object.keys(after.mcpServers), ['aside']);
  assert.equal(after.numStartups, 7, 'the rest of the file is kept');
  assert.ok(after.projects['/p'].mcpServers['naru-browser'], 'project entries are not touched');

  const before = fs.statSync(config).mtimeMs;
  await new Promise((resolve) => setTimeout(resolve, 20));
  const again = await browserUseService.removeLegacyUserMcp();
  assert.deepEqual(again.removed, []);
  assert.equal(fs.statSync(config).mtimeMs, before, 'a config without the entry is not rewritten');
  await browserUseService.updateSettings({ enabled: false });
});
