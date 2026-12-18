import assert from 'node:assert/strict';
import test from 'node:test';

import { createCodexStreamGate } from '@/modules/providers/list/codex/codex-stream-gate.js';

const feed = (chunks: string[]) => {
  const gate = createCodexStreamGate();
  const out = chunks.map((chunk) => gate.push('m1', chunk)).join('');
  return { out, streamed: gate.end('m1') };
};

test('a plain answer streams as it arrives', () => {
  assert.deepEqual(feed(['Hel', 'lo, ', 'world.']), { out: 'Hello, world.', streamed: true });
});

test('a proposed plan is never streamed, even when its tag arrives in pieces', () => {
  assert.deepEqual(feed(['  <prop', 'osed_pl', 'an>\n1. do it', '\n</proposed_plan>']), { out: '', streamed: false });
});

test('an answer that only starts like a tag is released once it is clearly not a plan', () => {
  assert.equal(feed(['<p', '>hi</p> and more text']).out, '<p>hi</p> and more text');
});

test('the stream stops where the memory-citation block starts', () => {
  const { out } = feed(['Done. ', '<oai-me', 'm-citation>\n<citation_entries>\nx\n', '</citation_entries></oai-mem-citation>']);
  assert.equal(out, 'Done. ');
});

test('a short unfinished tag at the tail is held, then released', () => {
  const gate = createCodexStreamGate();
  assert.equal(gate.push('m', 'a < b'), 'a ');
  assert.equal(gate.push('m', ' is true, and so on for a long while'), '< b is true, and so on for a long while');
});

test('items stream separately', () => {
  const gate = createCodexStreamGate();
  assert.equal(gate.push('a', 'one'), 'one');
  assert.equal(gate.push('b', 'two'), 'two');
  assert.equal(gate.end('a'), true);
  assert.equal(gate.end('c'), false);
});
