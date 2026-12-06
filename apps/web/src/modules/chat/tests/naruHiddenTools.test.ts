import assert from 'node:assert/strict';
import { test } from 'vitest';

import { isNaruHiddenToolMessage } from '@/modules/chat/utils/naruHiddenTools';

test('update_card calls and the ToolSearch that loads them are hidden; other tools are not', () => {
  const at = new Date();
  assert.equal(isNaruHiddenToolMessage({ type: 'assistant', timestamp: at, isToolUse: true, toolName: 'mcp__naru__update_card', toolInput: { purpose: 'x' } }), true);
  assert.equal(isNaruHiddenToolMessage({ type: 'assistant', timestamp: at, isToolUse: true, toolName: 'ToolSearch', toolInput: { query: 'select:mcp__naru__update_card' } }), true);
  assert.equal(isNaruHiddenToolMessage({ type: 'assistant', timestamp: at, isToolUse: true, toolName: 'ToolSearch', toolInput: { query: 'select:WebFetch' } }), false);
  assert.equal(isNaruHiddenToolMessage({ type: 'assistant', timestamp: at, isToolUse: true, toolName: 'Bash', toolInput: { command: 'ls' } }), false);
  assert.equal(isNaruHiddenToolMessage({ type: 'assistant', timestamp: at, content: 'update_card' }), false);
});
