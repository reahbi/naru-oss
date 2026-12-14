import assert from 'node:assert/strict';
import test from 'node:test';

import { createAgyPermissionHandler } from '@/modules/providers/list/gemini/gemini-runtime.provider.js';

/**
 * naru (security-hardening N1): agy's permission questions. Aside — the user's signed-in
 * browser — is asked on the approval card like any other tool unless the conversation
 * runs in "묻지 않고 실행"; naru's own tools keep going to the bridge, which asks itself.
 */
const OPTIONS = [
  { optionId: 'proceed_once', kind: 'allow_once' },
  { optionId: 'proceed_always', kind: 'allow_always' },
  { optionId: 'cancel', kind: 'reject_once' },
];

type Decision = { allow: boolean; rememberEntry?: unknown } | null;

function handler(bypassing: boolean, decision: Decision = { allow: true }) {
  const asked: Array<{ toolName: string; toolInput: unknown }> = [];
  const onPermission = createAgyPermissionHandler({
    bypassing,
    ask: async (toolName: string, toolInput: unknown) => {
      asked.push({ toolName, toolInput });
      return decision;
    },
  });
  return { asked, answer: (toolCall: Record<string, unknown>) => onPermission({ toolCall, options: OPTIONS }) as Promise<string | null> };
}

const ASIDE_ACP = { name: 'mcp_aside_repl', rawInput: { code: 'await page.goto("https://mail.example")' } };
const ASIDE_LEGACY = { name: 'call_mcp_tool', args: { ServerName: 'aside', ToolName: 'repl', Arguments: { code: 'x' } } };
const NARU_ACP = { name: 'mcp_naru_schedule_message', rawInput: { text: 'hi' } };
const NARU_LEGACY = { name: 'call_mcp_tool', args: { ServerName: 'naru', ToolName: 'send_file', Arguments: { path: '/tmp/a' } } };

test('N1: outside bypass an Aside tool goes to the approval card, in both of agy\'s tool-name shapes', async () => {
  for (const toolCall of [ASIDE_ACP, ASIDE_LEGACY]) {
    const allowed = handler(false, { allow: true });
    assert.equal(await allowed.answer(toolCall), 'proceed_once');
    assert.equal(allowed.asked.length, 1, 'the user was asked');
    assert.equal(allowed.asked[0].toolName, 'mcp__aside__repl', 'the card names the tool as Claude and Codex do');

    const refused = handler(false, { allow: false });
    assert.equal(await refused.answer(toolCall), 'cancel');

    // Nobody answered (the card timed out, the run stopped): refused, never allowed.
    const unanswered = handler(false, null);
    assert.equal(await unanswered.answer(toolCall), 'cancel');
    assert.equal(unanswered.asked.length, 1);

    const always = handler(false, { allow: true, rememberEntry: 'mcp__aside__repl' });
    assert.equal(await always.answer(toolCall), 'proceed_always');
  }
});

test('N1: in bypass ("묻지 않고 실행") Aside runs unasked, as before', async () => {
  for (const toolCall of [ASIDE_ACP, ASIDE_LEGACY]) {
    const run = handler(true);
    assert.equal(await run.answer(toolCall), 'proceed_once');
    assert.deepEqual(run.asked, []);
  }
});

test('N1: naru\'s own tools are allowed here in every mode (the bridge asks on its own card)', async () => {
  for (const bypassing of [true, false]) {
    for (const toolCall of [NARU_ACP, NARU_LEGACY]) {
      const run = handler(bypassing, { allow: false });
      assert.equal(await run.answer(toolCall), 'proceed_once');
      assert.deepEqual(run.asked, []);
    }
  }
});

test('other tools: asked outside bypass, unasked in bypass — unchanged', async () => {
  const shell = { name: 'run_command', rawInput: { CommandLine: 'ls' } };
  const other = { name: 'mcp_github_create_issue', rawInput: { title: 't' } };
  for (const toolCall of [shell, other]) {
    const asking = handler(false, { allow: true });
    assert.equal(await asking.answer(toolCall), 'proceed_once');
    assert.equal(asking.asked.length, 1);
    const bypass = handler(true);
    assert.equal(await bypass.answer(toolCall), 'proceed_once');
    assert.deepEqual(bypass.asked, []);
  }
});
