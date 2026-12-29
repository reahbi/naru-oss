import assert from 'node:assert/strict';
import test from 'node:test';

import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';

import { buildNaruGateways, CANONICAL_ACTION_MAP, NARU_CONFIRM_TOOL, NARU_GATEWAY_TOOL } from '@/modules/naru-kit/naru-gateway.js';
import { createKitBridge } from '@/modules/naru-kit/naru-kit.bridge.js';
import type { NaruTool } from '@/modules/naru-kit/naru-kit.tools.js';

const SHOT_B64 = Buffer.from('png-bytes').toString('base64');

function sampleTools() {
  const calls: string[] = [];
  const mailboxList = tool(
    'mailbox_list',
    'List mailbox items.',
    { state: z.enum(['open', 'done']).optional() },
    async (args) => {
      calls.push(`mailbox_list:${args.state ?? 'open'}`);
      return { content: [{ type: 'text' as const, text: JSON.stringify({ items: [] }) }] };
    },
  ) as NaruTool;
  const browserSnap = tool(
    'browser_snapshot',
    'Capture page snapshot.',
    { sessionId: z.string().min(1) },
    async (args) => {
      calls.push(`browser_snapshot:${args.sessionId}`);
      return {
        content: [
          { type: 'text' as const, text: JSON.stringify({ url: 'https://example.com' }) },
          { type: 'image' as const, data: SHOT_B64, mimeType: 'image/png' },
        ],
      };
    },
  ) as NaruTool;
  const scheduleAdd = tool(
    'schedule_message',
    'Schedule a message.',
    { content: z.string().min(1), in_minutes: z.number().int().positive() },
    async (args) => {
      calls.push(`schedule_message:${args.in_minutes}`);
      return { content: [{ type: 'text' as const, text: JSON.stringify({ scheduled: true }) }] };
    },
  ) as NaruTool;
  const deckSetup = tool(
    'deck_setup',
    'Install deck plugin.',
    { computerId: z.string().optional() },
    async (args) => {
      calls.push(`deck_setup:${args.computerId ?? 'local'}`);
      return { content: [{ type: 'text' as const, text: JSON.stringify({ installed: true }) }] };
    },
  ) as NaruTool;
  return { calls, mailboxList, browserSnap, scheduleAdd, deckSetup };
}

test('naru_tool: help returns live schemas, aliases work, and invalid params return JIT schema', async () => {
  const { calls, mailboxList, browserSnap, scheduleAdd, deckSetup } = sampleTools();
  const gw = buildNaruGateways({
    regularTools: [mailboxList, browserSnap, scheduleAdd],
    confirmTools: [deckSetup],
    autoAllowToolNames: new Set(['mcp__naru__mailbox_list', 'mcp__naru__schedule_message']),
    appSessionId: () => 'sess-1',
    deps: { beforeChromeCall: async () => {}, afterChromeCall: () => {}, markOutside: () => {} },
  });

  const naruTool = gw.tools.find((t) => t.name === 'naru_tool')!;
  assert.ok(naruTool);
  assert.ok(gw.tools.some((t) => t.name === 'naru_confirm'));

  // help overview
  const overview = JSON.parse((await naruTool.handler({ action: 'help' }, {})).content[0].text);
  assert.deepEqual(overview.groups.schedule, ['schedule.add']);
  assert.deepEqual(overview.groups.mailbox, ['mailbox.list']);
  assert.deepEqual(overview.confirmActions, ['deck.setup']);

  // help for specific action
  const detail = JSON.parse((await naruTool.handler({ action: 'help', params: { action: 'schedule.add' } }, {})).content[0].text);
  assert.equal(detail.action, 'schedule.add');
  assert.equal(detail.gateway, 'naru_tool');
  assert.ok(detail.paramsSchema.properties.in_minutes);

  // canonical dot-name & underscore alias both work
  await naruTool.handler({ action: 'schedule.add', params: { content: 'ping', in_minutes: 5 } }, {});
  await naruTool.handler({ action: 'schedule_message', params: { content: 'pong', in_minutes: 10 } }, {});
  assert.deepEqual(calls, ['schedule_message:5', 'schedule_message:10']);

  // invalid params -> isError + expected schema
  const bad = await naruTool.handler({ action: 'schedule.add', params: { content: '' } }, {});
  assert.equal(bad.isError, true);
  const badBody = JSON.parse(bad.content[0].text);
  assert.match(badBody.error, /Invalid params/);
  assert.ok(badBody.expected.paramsSchema.properties.in_minutes);

  // confirm-only action is REFUSED on naru_tool and redirected to naru_confirm
  const refused = await naruTool.handler({ action: 'deck.setup', params: {} }, {});
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /naru_confirm/);
  assert.equal(calls.filter((c) => c.startsWith('deck_setup')).length, 0);
});

test('naru_tool: preserves native MCP image blocks, runs Chrome side-view hooks, and marks outside tainting', async () => {
  const { mailboxList, browserSnap, scheduleAdd } = sampleTools();
  const events: string[] = [];
  const gw = buildNaruGateways({
    regularTools: [mailboxList, browserSnap, scheduleAdd],
    confirmTools: [],
    autoAllowToolNames: new Set(['mcp__naru__mailbox_list', 'mcp__naru__schedule_message']),
    appSessionId: () => 'sess-2',
    deps: {
      beforeChromeCall: async (sid) => { events.push(`beforeChrome:${sid}`); },
      afterChromeCall: (sid, name) => { events.push(`afterChrome:${sid}:${name}`); },
      markOutside: (sid, name) => { events.push(`outside:${sid}:${name}`); },
    },
  });

  // No confirm tools -> naru_confirm is NOT even exposed!
  assert.equal(gw.tools.length, 1);
  assert.equal(gw.tools[0].name, 'naru_tool');
  const naruTool = gw.tools[0];

  // schedule.add is NOT outside and NOT Chrome
  await naruTool.handler({ action: 'schedule.add', params: { content: 'hi', in_minutes: 1 } }, {});
  assert.deepEqual(events, []);

  // mailbox.list IS outside, NOT Chrome
  await naruTool.handler({ action: 'mailbox.list', params: {} }, {});
  assert.deepEqual(events, ['outside:sess-2:mcp__naru__mailbox_list']);

  // browser.snapshot IS outside AND Chrome, and preserves native image block
  events.length = 0;
  const snap = await naruTool.handler({ action: 'browser.snapshot', params: { sessionId: 's1' } }, {});
  assert.deepEqual(events, [
    'outside:sess-2:mcp__naru__browser_snapshot',
    'beforeChrome:sess-2',
    'afterChrome:sess-2:mcp__naru__browser_snapshot',
  ]);
  assert.equal(snap.content.length, 2);
  assert.deepEqual(snap.content[1], { type: 'image', data: SHOT_B64, mimeType: 'image/png' });
});

test('naruKitBridge + isAutoAllowedCall: safe actions auto-allow in default mode, browser asks in default mode, naru_confirm ALWAYS asks even in bypass', async () => {
  const { mailboxList, browserSnap, deckSetup } = sampleTools();
  const gw = buildNaruGateways({
    regularTools: [mailboxList, browserSnap],
    confirmTools: [deckSetup],
    autoAllowToolNames: new Set(['mcp__naru__mailbox_list']),
    appSessionId: () => 'sess-3',
    deps: { beforeChromeCall: async () => {}, afterChromeCall: () => {}, markOutside: () => {} },
  });

  // Check resolver directly
  assert.equal(gw.isAutoAllowedCall(NARU_GATEWAY_TOOL, { action: 'help' }), true);
  assert.equal(gw.isAutoAllowedCall(NARU_GATEWAY_TOOL, { action: 'mailbox.list' }), true);
  assert.equal(gw.isAutoAllowedCall(NARU_GATEWAY_TOOL, { action: 'browser.snapshot', params: { sessionId: 's1' } }), false);
  assert.equal(gw.isAutoAllowedCall(NARU_CONFIRM_TOOL, { action: 'deck.setup' }), false);

  // Default mode via bridge
  const bridge = createKitBridge();
  const sent: Array<Record<string, unknown>> = [];
  const run = {
    provider: 'codex',
    appSessionId: 'sess-3',
    tools: gw.tools,
    autoAllowNames: [],
    alwaysAskNames: [NARU_CONFIRM_TOOL],
    isAutoAllowedCall: gw.isAutoAllowedCall,
    writer: { send: (m: unknown) => { sent.push(m as Record<string, unknown>); } },
    permissionMode: 'default',
    skipPermissions: false,
  };
  bridge.open(run);

  // Safe action auto-runs with 0 permission_request cards
  const mb = await bridge.call(run, 'naru_tool', { action: 'mailbox.list' });
  assert.equal(mb.isError, undefined);
  assert.equal(sent.length, 0);

  // Browser action prompts in default mode
  const pendingBrowser = bridge.call(run, 'naru_tool', { action: 'browser.snapshot', params: { sessionId: 's1' } });
  await new Promise((r) => setImmediate(r));
  const req1 = sent.find((m) => m.kind === 'permission_request');
  assert.ok(req1, 'browser.snapshot must ask in default mode');
  bridge.permissions.resolve(String(req1.requestId), { allow: true });
  const browserRes = await pendingBrowser;
  assert.equal(browserRes.isError, undefined);

  // Bypass mode: browser runs silently, but naru_confirm STILL asks!
  sent.length = 0;
  const bypassRun = { ...run, permissionMode: 'bypassPermissions', skipPermissions: true };
  const silentBrowser = await bridge.call(bypassRun, 'naru_tool', { action: 'browser.snapshot', params: { sessionId: 's1' } });
  assert.equal(silentBrowser.isError, undefined);
  assert.equal(sent.length, 0, 'bypass mode runs browser.snapshot silently');

  const pendingConfirm = bridge.call(bypassRun, 'naru_confirm', { action: 'deck.setup' });
  await new Promise((r) => setImmediate(r));
  const req2 = sent.find((m) => m.kind === 'permission_request');
  assert.ok(req2, 'naru_confirm MUST ask even in bypassPermissions mode');
  bridge.permissions.resolve(String(req2.requestId), { allow: false, message: 'cancelled' });
  const denied = await pendingConfirm;
  assert.equal(denied.isError, true);
});

test('naru_tool: buffers outside taint when appSessionId is null on turn 1 and resets sideViewTurn on newTurn()', async () => {
  const { mailboxList, browserSnap } = sampleTools();
  let sid: string | null = null;
  const marked: string[] = [];
  const announcedStates: boolean[] = [];
  const gw = buildNaruGateways({
    regularTools: [mailboxList, browserSnap],
    confirmTools: [],
    autoAllowToolNames: new Set(['mcp__naru__mailbox_list']),
    appSessionId: () => sid,
    deps: {
      beforeChromeCall: async () => {},
      afterChromeCall: (_id, _name, _input, turn) => {
        announcedStates.push(turn.announced);
        turn.announced = true;
      },
      markOutside: (id, name) => { marked.push(`${id}:${name}`); },
    },
  });
  const naruTool = gw.tools[0];
  await naruTool.handler({ action: 'mailbox.list', params: {} }, {});
  assert.deepEqual(marked, [], 'buffered while session id is not yet known');

  sid = 'sess-late';
  gw.newTurn();
  assert.deepEqual(marked, ['sess-late:mcp__naru__mailbox_list'], 'flushed once session id is known');

  await naruTool.handler({ action: 'browser.snapshot', params: { sessionId: 's1' } }, {});
  await naruTool.handler({ action: 'browser.snapshot', params: { sessionId: 's1' } }, {});
  gw.newTurn();
  await naruTool.handler({ action: 'browser.snapshot', params: { sessionId: 's1' } }, {});
  assert.deepEqual(announcedStates, [false, true, false], 'newTurn() resets sideViewTurn.announced for warm-held turns');
});

test('naru_tool: tolerates JSON-stringified params and includes retryHint on validation errors (lightweight model resilience)', async () => {
  const { calls, scheduleAdd } = sampleTools();
  const gw = buildNaruGateways({
    regularTools: [scheduleAdd],
    confirmTools: [],
    autoAllowToolNames: new Set(['mcp__naru__schedule_message']),
    appSessionId: () => 'sess-lite',
    deps: { beforeChromeCall: async () => {}, afterChromeCall: () => {}, markOutside: () => {} },
  });
  const naruTool = gw.tools[0];
  const res = await naruTool.handler({ action: 'schedule.add', params: '{"content":"check build","in_minutes":5}' }, {});
  assert.equal(res.isError, undefined);
  assert.deepEqual(calls, ['schedule_message:5']);

  const helpRes = JSON.parse((await naruTool.handler({ action: 'help', params: '{"group":"schedule"}' }, {})).content[0].text);
  assert.equal(helpRes.group, 'schedule');

  const bad = await naruTool.handler({ action: 'schedule.add', params: '{"content":"check build"}' }, {});
  assert.equal(bad.isError, true);
  const badBody = JSON.parse(bad.content[0].text);
  assert.match(badBody.retryHint, /Do not give up/);
  assert.ok(badBody.expected.paramsSchema.properties.in_minutes);
});

test('naru_tool: maps browser_highlight to browser.highlight with live help schema and Chrome hooks', async () => {
  assert.equal(CANONICAL_ACTION_MAP.browser_highlight, 'browser.highlight');
  const events: string[] = [];
  const browserHighlight = tool(
    'browser_highlight',
    'Highlight an element for the user.',
    { sessionId: z.string().min(1), selector: z.string().optional(), label: z.string().optional() },
    async (args) => {
      events.push(`highlight:${args.sessionId}:${args.selector ?? ''}`);
      return { content: [{ type: 'text' as const, text: JSON.stringify({ activeCount: 1 }) }] };
    },
  ) as NaruTool;
  const gw = buildNaruGateways({
    regularTools: [browserHighlight],
    confirmTools: [],
    autoAllowToolNames: new Set(),
    appSessionId: () => 'sess-hl',
    deps: {
      beforeChromeCall: async (sid) => { events.push(`beforeChrome:${sid}`); },
      afterChromeCall: (sid, name) => { events.push(`afterChrome:${sid}:${name}`); },
      markOutside: (sid, name) => { events.push(`outside:${sid}:${name}`); },
    },
  });
  const naruTool = gw.tools[0];
  const help = JSON.parse((await naruTool.handler({ action: 'help', params: { action: 'browser.highlight' } }, {})).content[0].text);
  assert.equal(help.action, 'browser.highlight');
  assert.ok(help.paramsSchema.properties.label);

  const res = await naruTool.handler({ action: 'browser.highlight', params: { sessionId: 's1', selector: '#go', label: '클릭' } }, {});
  assert.equal(res.isError, undefined);
  assert.deepEqual(events, [
    'outside:sess-hl:mcp__naru__browser_highlight',
    'beforeChrome:sess-hl',
    'highlight:s1:#go',
    'afterChrome:sess-hl:mcp__naru__browser_highlight',
  ]);
});

test('naru_tool: marks failed browser calls so afterChromeCall does not open an empty side view', async () => {
  const afterCalls: Array<{ name: string; failed?: boolean }> = [];
  const browserNav = tool(
    'browser_navigate',
    'Navigate a session.',
    { sessionId: z.string().min(1), url: z.string().min(1) },
    async (args) => {
      if (args.url === 'https://throw.example') throw new Error('boom');
      return { content: [{ type: 'text' as const, text: 'not found' }], isError: true };
    },
  ) as NaruTool;
  const gw = buildNaruGateways({
    regularTools: [browserNav],
    confirmTools: [],
    autoAllowToolNames: new Set(),
    appSessionId: () => 'sess-err',
    deps: {
      beforeChromeCall: async () => {},
      afterChromeCall: (_sid, name, _input, _turn, options) => { afterCalls.push({ name, failed: options?.failed }); },
      markOutside: () => {},
    },
  });
  const naruTool = gw.tools[0];
  await naruTool.handler({ action: 'browser.navigate', params: { sessionId: 's1', url: 'https://err.example' } }, {});
  await assert.rejects(() => naruTool.handler({ action: 'browser.navigate', params: { sessionId: 's1', url: 'https://throw.example' } }, {}), /boom/);
  assert.deepEqual(afterCalls, [
    { name: 'mcp__naru__browser_navigate', failed: true },
    { name: 'mcp__naru__browser_navigate', failed: true },
  ]);
});
