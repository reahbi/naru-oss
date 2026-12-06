import assert from 'node:assert/strict';
import test from 'node:test';

import { ClaudeSessionsProvider, isNaruTakeoverResult } from '@/modules/providers/list/claude/claude-sessions.provider.js';

// naru (docs/specs/claude-tools.md §4): a call naru took over and did is not shown as failed.

test('a takeover answer is not an error; a real failure still is', () => {
  assert.equal(isNaruTakeoverResult('PreToolUse:SendMessage hook error: Done, not an error: naru kept your message as a note.'), true);
  assert.equal(isNaruTakeoverResult([{ type: 'text', text: 'Done, not an error: naru stored this one wakeup' }]), true);
  assert.equal(isNaruTakeoverResult('PreToolUse:SendMessage hook error: Not sent: too many'), false);
  assert.equal(isNaruTakeoverResult('{"success":false}'), false);
});

test('the live stream marks a takeover result as done', () => {
  const provider = new ClaudeSessionsProvider() as unknown as { normalizeMessage: (raw: unknown, sid: string) => Array<{ kind: string; isError?: boolean }> };
  const [row] = provider.normalizeMessage({
    type: 'user',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: 'PreToolUse:SendMessage hook error: Done, not an error: naru kept your message as a note.' }] },
  }, 's1').filter((message) => message.kind === 'tool_result');
  assert.equal(row.isError, false);
  const [failed] = provider.normalizeMessage({
    type: 'user',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't2', is_error: true, content: 'No agent named x is reachable.' }] },
  }, 's1').filter((message) => message.kind === 'tool_result');
  assert.equal(failed.isError, true);
});
