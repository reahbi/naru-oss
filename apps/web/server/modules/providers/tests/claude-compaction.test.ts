import assert from 'node:assert/strict';
import test from 'node:test';

import { ClaudeSessionsProvider } from '@/modules/providers/list/claude/claude-sessions.provider.js';
import { summarizeClaudeTokenUsage } from '@/modules/providers/services/provider-token-usage.service.js';

const provider = new ClaudeSessionsProvider();
const SESSION_ID = 'claude-compaction-1';

/**
 * Both records that describe a compaction are `system` events, which normalized
 * to nothing before this: the boundary carries the numbers, the status says one
 * is running. Each becomes one ordinary assistant row, so a client that knows
 * nothing of `compact` still reads the sentence.
 */
test('a compact boundary becomes one row carrying its numbers', () => {
  const [row, ...rest] = provider.normalizeMessage({
    type: 'system',
    subtype: 'compact_boundary',
    uuid: 'u-1',
    timestamp: '2026-01-01T00:00:00.000Z',
    compactMetadata: {
      trigger: 'manual',
      preTokens: 335_402,
      postTokens: 10_120,
      durationMs: 142_000,
    },
  }, SESSION_ID);

  assert.equal(rest.length, 0);
  assert.equal(row.kind, 'text');
  assert.equal(row.role, 'assistant');
  assert.equal(row.content, 'Compacted · manual · 335k → 10k tokens · 2m 22s');
  assert.deepEqual(row.compact, {
    phase: 'done',
    trigger: 'manual',
    preTokens: 335_402,
    postTokens: 10_120,
    durationMs: 142_000,
  });
});

test('the live spelling of the metadata reads the same', () => {
  const [row] = provider.normalizeMessage({
    type: 'system',
    subtype: 'compact_boundary',
    compact_metadata: { trigger: 'auto', pre_tokens: 1_240_000, post_tokens: 18_000, duration_ms: 45_000 },
  }, SESSION_ID);

  assert.equal(row.content, 'Compacted · auto · 1.2M → 18k tokens · 45s');
  assert.equal(row.compact?.trigger, 'auto');
});

test('a boundary with no metadata still says a compaction happened', () => {
  const [row] = provider.normalizeMessage({
    type: 'system',
    subtype: 'compact_boundary',
  }, SESSION_ID);

  assert.equal(row.content, 'Compacted · auto');
  assert.equal(row.compact?.phase, 'done');
});

test('a compacting status becomes a running row, and other statuses none', () => {
  const [running] = provider.normalizeMessage({
    type: 'system',
    subtype: 'status',
    status: 'compacting',
  }, SESSION_ID);

  assert.equal(running.content, 'Compacting conversation…');
  assert.equal(running.compact?.phase, 'running');

  assert.deepEqual(
    provider.normalizeMessage({ type: 'system', subtype: 'status', status: 'requesting' }, SESSION_ID),
    [],
  );
});

test('a failed compaction says so, with the reason when there is one', () => {
  const [failed] = provider.normalizeMessage({
    type: 'system',
    subtype: 'status',
    compact_result: 'failed',
    compact_error: 'context still too large',
  }, SESSION_ID);

  assert.equal(failed.content, 'Compaction failed: context still too large');
  assert.equal(failed.compact?.phase, 'failed');
  assert.equal(failed.compact?.error, 'context still too large');
});

test('the summary keeps its flag, so the client can fold it into the row', () => {
  const [row] = provider.normalizeMessage({
    type: 'user',
    isCompactSummary: true,
    message: { role: 'user', content: 'This session is being continued from a previous conversation.' },
  }, SESSION_ID);

  assert.equal(row.role, 'assistant');
  assert.equal(row.isCompactSummary, true);
});

test('synthetic "No response requested." placeholder rows before manual /compact are hidden', () => {
  assert.deepEqual(
    provider.normalizeMessage({
      type: 'assistant',
      message: {
        role: 'assistant',
        model: '<synthetic>',
        content: [{ type: 'text', text: 'No response requested.' }],
      },
    }, SESSION_ID),
    [],
  );

  const realReply = provider.normalizeMessage({
    type: 'assistant',
    message: {
      role: 'assistant',
      model: 'claude-sonnet-4-6',
      content: [{ type: 'text', text: 'No response requested.' }],
    },
  }, SESSION_ID);
  assert.equal(realReply.length, 1);
});

test('summarizeClaudeTokenUsage drops to compact_boundary postTokens right after compaction', () => {
  const before = [
    {
      type: 'assistant',
      message: { usage: { input_tokens: 1_000, cache_read_input_tokens: 480_000, output_tokens: 500 } },
    },
  ];
  const rightAfter = [
    ...before,
    {
      type: 'system',
      subtype: 'compact_boundary',
      compactMetadata: { trigger: 'manual', preTokens: 481_500, postTokens: 14_400 },
    },
  ];
  const afterNextTurn = [
    ...rightAfter,
    {
      type: 'assistant',
      message: { usage: { input_tokens: 20_000, output_tokens: 300 } },
    },
  ];

  assert.equal(summarizeClaudeTokenUsage(before, undefined, 1_000_000).used, 481_500);
  assert.equal(summarizeClaudeTokenUsage(rightAfter, undefined, 1_000_000).used, 14_400);
  assert.equal(summarizeClaudeTokenUsage(afterNextTurn, undefined, 1_000_000).used, 20_300);
});
