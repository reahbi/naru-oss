import assert from 'node:assert/strict';
import test from 'node:test';

import { slimToolUseResult } from '@/shared/tool-use-result.js';

test('naru history-loading P2: a command keeps its edit diff and background id, not its stdout twice', () => {
  const slim = slimToolUseResult('Bash', {
    stdout: 'x'.repeat(10_000),
    stderr: '',
    interrupted: false,
    bashEditDiff: { files: [] },
    backgroundTaskId: 'bg-1',
  });
  assert.deepEqual(slim, { bashEditDiff: { files: [] }, backgroundTaskId: 'bg-1' });
});

test('naru history-loading P2: search results keep their file list', () => {
  assert.deepEqual(
    slimToolUseResult('Grep', { mode: 'files_with_matches', filenames: ['a.ts'], numFiles: 1, content: 'a.ts' }),
    { filenames: ['a.ts'], numFiles: 1 },
  );
});

test('naru history-loading P2: an agent keeps its clean answer; a written file does not keep its body', () => {
  assert.deepEqual(
    slimToolUseResult('Agent', { status: 'completed', content: [{ type: 'text', text: 'done' }], prompt: 'p', agentId: 'a1' }),
    { content: [{ type: 'text', text: 'done' }], agentId: 'a1' },
  );
  assert.equal(slimToolUseResult('Write', { type: 'create', filePath: '/a', content: 'body', structuredPatch: [] }), undefined);
  assert.equal(slimToolUseResult('Edit', { filePath: '/a', originalFile: 'big', oldString: 'a', newString: 'b' }), undefined);
});

test('naru history-loading P2: non-object results are dropped', () => {
  assert.equal(slimToolUseResult('mcp__aside__repl', [{ type: 'text', text: 'x' }]), undefined);
  assert.equal(slimToolUseResult('Bash', 'Error: exit 1'), undefined);
  assert.equal(slimToolUseResult('Bash', null), undefined);
});
