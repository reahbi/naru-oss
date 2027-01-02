import assert from 'node:assert/strict';
import test from 'node:test';

import { toExecItem } from '@/modules/providers/list/codex/codex-app-server.run.js';
import { providerRegistry } from '@/modules/providers/provider.registry.js';

// codex-parity: a live agent message also carries `message.role`; it must be read as a live item.
const live = (itemId: string, content: string) => providerRegistry.resolveProvider('codex').sessions
  .normalizeMessage({ type: 'item', itemType: 'agent_message', itemId, message: { role: 'assistant', content } } as never, 's');

test('a live proposed plan (plan mode) is the plan card', () => {
  const item = toExecItem({ type: 'plan', id: 'p1', text: '# Title\n\nsteps\n' });
  const [message] = live('p1', String(item?.text));
  assert.equal(message.kind, 'tool_use');
  assert.equal((message as any).toolName, 'ExitPlanMode');
  assert.equal((message as any).toolInput.plan, '# Title\n\nsteps');
});

test('a live answer keeps its item id and drops the memory-citation block', () => {
  const [message] = live('m1', 'Done.\n<oai-mem-citation>\n<citation_entries>\nnotes.md\n</citation_entries>\n</oai-mem-citation>');
  assert.equal(message.kind, 'text');
  assert.equal(message.id, 'm1');
  assert.equal(String((message as any).content).trim(), 'Done.');
});

test('send_file delivers a plain file payload to all clients and distinguishes progress and failure', () => {
  const sessions = providerRegistry.resolveProvider('codex').sessions;
  const base = { type: 'item', itemType: 'mcp_tool_call', itemId: 'm', server: 'naru', tool: 'send_file', status: 'completed' };
  const file = { sent: true, name: 'sample.png', asset: 'id-sample.png', size: 33153, mimeType: 'image/png', caption: 'sample' };
  const result = { content: [{ type: 'text', text: JSON.stringify(file) }], structuredContent: null, _meta: null };
  const [call, done] = sessions.normalizeMessage({ ...base, result }, 's');
  assert.equal(call.toolName, 'mcp__naru__send_file');
  assert.equal(done.toolId, call.toolId);
  assert.deepEqual(JSON.parse(String(done.content)), file);
  assert.equal(done.isError, false);
  assert.equal(sessions.normalizeMessage({ ...base, status: 'in_progress', progress: 'Copying' }, 's').length, 1);
  const [, failed] = sessions.normalizeMessage({ ...base, result: { isError: true, content: [{ type: 'text', text: 'File not found' }] } }, 's');
  assert.equal(failed.isError, true);
  assert.equal(failed.content, 'File not found');
  const [, other] = sessions.normalizeMessage({ ...base, server: 'another', result }, 's');
  assert.equal(other.content, JSON.stringify(result));
});
