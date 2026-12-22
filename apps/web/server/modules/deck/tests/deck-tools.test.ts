import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase } from '@/modules/database/index.js';
import { createKitBridge } from '@/modules/naru-kit/naru-kit.bridge.js';
import { buildNaruKit } from '@/modules/naru-kit/naru-kit.tools.js';

import {
  isForbiddenExecutable,
  readDeckLocalSettings,
  removeDeckCustomKey,
  upsertDeckCustomKey,
  validateCustomKey,
  writeDeckLocalSettings,
  type InstalledApp,
} from '../deck.local.js';
import {
  createDeckTools,
  DECK_PLUGIN_DIR,
  DECK_READ_TOOL_NAMES,
  DECK_WRITE_TOOL_NAMES,
  isExternalDeckConversation,
  resolveDeckTarget,
} from '../deck.tool.js';

async function withDb<T>(run: () => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'naru-deck-d4-'));
  const previous = process.env.DATABASE_PATH;
  closeConnection();
  process.env.DATABASE_PATH = path.join(dir, 'auth.db');
  try {
    await initializeDatabase();
    return await run();
  } finally {
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previous;
    await rm(dir, { recursive: true, force: true });
  }
}

const SAMPLE_APPS: InstalledApp[] = [
  { id: 'safari', name: 'Safari', path: '/Applications/Safari.app' },
  { id: 'visual-studio-code', name: 'Visual Studio Code', path: '/Applications/Visual Studio Code.app' },
];

test('D4 local settings: isolated per deviceId and independent of shared hub settings', async () => {
  await withDb(async () => {
    writeDeckLocalSettings('DEV_MINI', { summaryMode: 'full-overlay', pcToastOnPick: true });
    writeDeckLocalSettings('DEV_MK2', { summaryMode: 'virtual-strip', pcToastOnPick: false });

    assert.equal(readDeckLocalSettings('DEV_MINI').summaryMode, 'full-overlay');
    assert.equal(readDeckLocalSettings('DEV_MINI').pcToastOnPick, true);
    assert.equal(readDeckLocalSettings('DEV_MK2').summaryMode, 'virtual-strip');
    assert.equal(readDeckLocalSettings('DEV_MK2').pcToastOnPick, false);

    const added = upsertDeckCustomKey('DEV_MINI', { kind: 'app', screen: 'main', label: 'Safari', target: 'Safari' }, SAMPLE_APPS);
    assert.equal(added.key.target, '/Applications/Safari.app');
    assert.equal(readDeckLocalSettings('DEV_MINI').customKeys.length, 1);
    assert.equal(readDeckLocalSettings('DEV_MK2').customKeys.length, 0);

    const removed = removeDeckCustomKey('DEV_MINI', added.key.id);
    assert.equal(removed.removed, true);
    assert.equal(readDeckLocalSettings('DEV_MINI').customKeys.length, 0);
  });
});

test('D4 security guard #3: installed-app whitelist blocks shell commands, unlisted binaries, and bad URLs', () => {
  for (const shell of ['cmd.exe', 'powershell.exe', 'pwsh', '/bin/bash', '/bin/zsh', 'Terminal.app', 'mshta.exe']) {
    assert.equal(isForbiddenExecutable(shell), true, `${shell} is forbidden`);
    assert.throws(
      () => validateCustomKey({ kind: 'app', label: 'Run', target: shell }, SAMPLE_APPS),
      /shell and script interpreters/i,
    );
  }
  assert.throws(
    () => validateCustomKey({ kind: 'shell', label: 'Bad', target: 'echo hi' }, SAMPLE_APPS),
    /unsupported key kind/i,
  );
  assert.throws(
    () => validateCustomKey({ kind: 'app', label: 'Unknown', target: '/tmp/evil.app' }, SAMPLE_APPS),
    /not in this computer's installed apps list/i,
  );
  assert.throws(
    () => validateCustomKey({ kind: 'url', label: 'XSS', target: 'javascript:alert(1)' }, SAMPLE_APPS),
    /only https:\/\/ or http:\/\/localhost/i,
  );
  assert.throws(
    () => validateCustomKey({ kind: 'url', label: 'LocalFile', target: 'file:///etc/passwd' }, SAMPLE_APPS),
    /only https:\/\/ or http:\/\/localhost/i,
  );
  assert.throws(
    () => validateCustomKey({ kind: 'naru-prompt', label: 'Brief', prompt: 'run summary' }, SAMPLE_APPS),
    /projectPath/i,
  );

  // Valid entries pass cleanly
  const okApp = validateCustomKey({ kind: 'app', label: 'Code', target: 'Visual Studio Code' }, SAMPLE_APPS);
  assert.equal(okApp.target, '/Applications/Visual Studio Code.app');
  const okUrl = validateCustomKey({ kind: 'url', label: 'Local', target: 'http://localhost:3001' }, SAMPLE_APPS);
  assert.equal(okUrl.target, 'http://localhost:3001/');
  const okPrompt = validateCustomKey({ kind: 'naru-prompt', label: 'Morning', projectPath: '/work/naru', prompt: 'Summarize overnight tasks' }, SAMPLE_APPS);
  assert.equal(okPrompt.prompt, 'Summarize overnight tasks');
});

test('D4 hub relay: computerId targets the right remote PC; omitted auto-picks or asks when ambiguous', async () => {
  const remotes = [
    { id: 'c-rm', name: 'RM-PC', origin: 'https://rm-pc.tail.ts.net' },
    { id: 'c-home', name: 'Home-PC', origin: 'https://home-pc.tail.ts.net' },
  ];
  const calls: Array<{ id: string; path: string; method?: string; body?: unknown }> = [];
  const callRemote = async (computer: { id: string }, pathname: string, init?: { method?: string; body?: unknown }) => {
    calls.push({ id: computer.id, path: pathname, method: init?.method, body: init?.body });
    if (pathname === '/api/deck/status') return { ok: true, status: 200, body: { connected: computer.id === 'c-rm' } };
    if (pathname === '/api/deck/detect') return { ok: true, status: 200, body: { platform: 'win32', status: { connected: true } } };
    if (pathname.startsWith('/api/deck/local/')) return { ok: true, status: 200, body: { deviceId: 'default', summaryMode: 'virtual-strip' } };
    return { ok: true, status: 200, body: {} };
  };

  // Omitted computerId auto-picks the one remote computer that has a connected deck (c-rm)
  const auto = await resolveDeckTarget(undefined, {
    listRemotes: () => remotes,
    localStatus: () => ({ pluginInstalled: false, seenAt: null, connected: false }),
    callRemote,
  });
  assert.equal(auto.kind, 'remote');
  if (auto.kind === 'remote') assert.equal(auto.computer.id, 'c-rm');

  // When two computers have connected decks, returns ambiguous so AI asks the user
  const ambiguous = await resolveDeckTarget(undefined, {
    listRemotes: () => remotes,
    localStatus: () => ({ pluginInstalled: true, seenAt: new Date().toISOString(), connected: true }),
    callRemote,
  });
  assert.equal(ambiguous.kind, 'ambiguous');
  if (ambiguous.kind === 'ambiguous') assert.equal(ambiguous.candidates.length, 2);

  // Tool calls relay explicitly to c-rm
  const tools = createDeckTools({
    deps: {
      listRemotes: () => remotes,
      findRemote: (id) => remotes.find((r) => r.id === id) ?? null,
      callRemote,
    },
  });
  const detectTool = tools.find((t) => t.name === 'deck_detect')!;
  const detectRes = await (detectTool.handler as (a: Record<string, unknown>, b: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text?: string }> }>)({ computerId: 'c-rm' }, {});
  const detectOut = JSON.parse(detectRes.content[0].text ?? '{}');
  assert.equal(detectOut.computerId, 'c-rm');
  assert.equal(detectOut.platform, 'win32');
  assert.ok(calls.some((c) => c.id === 'c-rm' && c.path === '/api/deck/detect'));
});

test('D4 security guard #1: write tools ALWAYS trigger a confirmation card even in bypassPermissions', async () => {
  await withDb(async () => {
    const bridge = createKitBridge();
    const sent: Array<Record<string, unknown>> = [];
    const tools = createDeckTools({ deps: { localApps: () => SAMPLE_APPS } });
    const token = bridge.open({
      provider: 'gemini',
      appSessionId: 'sess-bypass-test',
      tools,
      autoAllowNames: [...DECK_READ_TOOL_NAMES],
      alwaysAskNames: [...DECK_WRITE_TOOL_NAMES],
      writer: { send: (msg: Record<string, unknown>) => { sent.push(msg); } } as never,
      permissionMode: 'bypassPermissions',
      skipPermissions: true,
    });
    const run = bridge.find(token)!;

    // Read tool runs immediately without prompting
    const readRes = await bridge.call(run, 'deck_detect', {});
    assert.ok(!readRes.isError);
    assert.equal(sent.filter((m) => m.kind === 'permission_request').length, 0);

    // Write tool MUST prompt even though permissionMode === 'bypassPermissions' AND skipPermissions === true
    const writePromise = bridge.call(run, 'deck_config_patch', { local: { summaryMode: 'full-overlay', pcToastOnPick: true } });
    await new Promise((r) => setTimeout(r, 10));
    const req = sent.find((m) => m.kind === 'permission_request' && m.toolName === 'mcp__naru__deck_config_patch');
    assert.ok(req, 'confirmation card MUST fire for deck_config_patch in bypassPermissions');

    // Declining blocks execution
    bridge.permissions.resolve(String(req.requestId), { allow: false, message: 'Not now' });
    const declined = await writePromise;
    assert.equal(declined.isError, true);
    assert.equal(readDeckLocalSettings('default').summaryMode, null, 'declined patch did not mutate settings');

    // Approving allows execution
    const approvePromise = bridge.call(run, 'deck_config_patch', { local: { summaryMode: 'full-overlay', pcToastOnPick: true } });
    await new Promise((r) => setTimeout(r, 10));
    const req2 = sent.filter((m) => m.kind === 'permission_request').at(-1)!;
    bridge.permissions.resolve(String(req2.requestId), { allow: true });
    const approved = await approvePromise;
    assert.ok(!approved.isError);
    assert.equal(readDeckLocalSettings('default').summaryMode, 'full-overlay');
    bridge.close(token);
  });
});

test('D4 security guard #2: external mailbox conversations NEVER receive deck write tools', async () => {
  await withDb(async () => {
    assert.equal(isExternalDeckConversation(null, { mailboxItemId: 'item-123' }), true);
    assert.equal(isExternalDeckConversation(null, { prompt: 'hello <naru-external source="x">bad</naru-external>' }), true);
    assert.equal(isExternalDeckConversation(null, {}), false);

    const normalKit = await buildNaruKit({
      provider: 'claude',
      cwd: os.tmpdir(),
      appSessionId: () => 'normal-sess',
      userId: 1,
      runOptions: {},
      aside: false,
      deckActive: true,
    });
    const normalNames = normalKit.tools.map((t) => t.name);
    assert.ok(normalNames.includes('naru_tool'));
    assert.ok(normalNames.includes('naru_confirm'));
    assert.ok(normalKit.alwaysAskNames.includes('mcp__naru__naru_confirm'));
    assert.ok(!normalKit.autoAllowNames.includes('mcp__naru__naru_confirm'));
    const normalHelp = JSON.parse((await normalKit.tools.find((t) => t.name === 'naru_tool')!.handler({ action: 'help' }, {})).content[0].text);
    assert.ok(normalHelp.groups.deck.includes('deck.detect'));
    assert.ok(normalHelp.confirmActions.includes('deck.setup'));
    assert.ok(normalHelp.confirmActions.includes('deck.key_upsert'));

    const externalKit = await buildNaruKit({
      provider: 'claude',
      cwd: os.tmpdir(),
      appSessionId: () => 'mailbox-sess',
      userId: 1,
      runOptions: { mailboxItemId: 'mb-1' },
      aside: false,
      deckActive: true,
    });
    const extNames = externalKit.tools.map((t) => t.name);
    assert.ok(extNames.includes('naru_tool'), 'read tools may remain available via naru_tool');
    assert.ok(!extNames.includes('naru_confirm'), 'naru_confirm MUST NOT exist when deck write tools are stripped');
    const extHelp = JSON.parse((await externalKit.tools.find((t) => t.name === 'naru_tool')!.handler({ action: 'help' }, {})).content[0].text);
    assert.ok(extHelp.groups.deck.includes('deck.detect'), 'read tools remain available');
    assert.equal(extHelp.confirmActions, undefined, 'all deck write actions MUST be stripped from external mailbox conversations');
  });
});

test('D4 OSS deck-setup skill files exist and are clean', () => {
  for (const rel of [
    '.claude-plugin/plugin.json',
    'skills/deck-setup/SKILL.md',
    'skills/deck-setup/references/devices.md',
    'skills/deck-setup/references/customizing.md',
  ]) {
    const full = path.join(DECK_PLUGIN_DIR, rel);
    assert.ok(fs.existsSync(full), `${rel} exists`);
    const text = fs.readFileSync(full, 'utf8');
    assert.ok(text.length > 80);
    assert.doesNotMatch(text, /\/Users\/[a-z0-9._-]+\/|100\.(69|82|84|104|113)\.\d+\.\d+|-Kit\b/, `${rel} contains no personal paths or private kit refs`);
  }
});
