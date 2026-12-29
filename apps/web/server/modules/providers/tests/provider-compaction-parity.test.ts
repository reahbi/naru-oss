import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { toExecItem } from '@/modules/providers/list/codex/codex-app-server.run.js';
import { CodexSessionsProvider } from '@/modules/providers/list/codex/codex-sessions.provider.js';
import {
  collectAgyTurnCompaction,
  readAgyTranscriptMessages,
} from '@/modules/providers/list/gemini/gemini-sessions.provider.js';
import { createAcpMessageMapper } from '@/modules/providers/list/gemini/gemini-runtime.provider.js';
import { extractGeminiCheckpointTokenUsage } from '@/modules/providers/services/provider-token-usage.service.js';

test('Codex live contextCompaction item normalizes to running and done compaction rows', () => {
  const started = toExecItem({
    type: 'contextCompaction',
    id: 'cmp-1',
    startedAtMs: 1_000,
    completedAtMs: null,
  });
  assert.equal(started?.type, 'context_compaction');
  assert.equal(started?.status, 'in_progress');

  const done = toExecItem({
    type: 'contextCompaction',
    id: 'cmp-1',
    startedAtMs: 1_000,
    completedAtMs: 6_200,
  });
  assert.equal(done?.type, 'context_compaction');
  assert.equal(done?.status, 'completed');

  const codex = new CodexSessionsProvider();
  const [liveRunning] = codex.normalizeMessage({
    type: 'item',
    itemType: 'context_compaction',
    itemId: 'cmp-1',
    status: 'in_progress',
    trigger: 'manual',
  }, 's-codex');
  assert.equal(liveRunning.compact?.phase, 'running');
  assert.equal(liveRunning.compact?.trigger, 'manual');

  const [liveDone] = codex.normalizeMessage({
    type: 'item',
    itemType: 'context_compaction',
    itemId: 'cmp-1',
    status: 'completed',
    trigger: 'manual',
    preTokens: 138_000,
    postTokens: 16_300,
    durationMs: 5_200,
  }, 's-codex');
  assert.deepEqual(liveDone.compact, {
    phase: 'done',
    trigger: 'manual',
    preTokens: 138_000,
    postTokens: 16_300,
    durationMs: 5_200,
  });
});

test('Gemini transcript reader parses CHECKPOINT rows as compaction + summary and lowers tokenUsage', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-agy-compact-'));
  try {
    const file = path.join(dir, 'transcript.jsonl');
    const entries = [
      {
        step_index: 0,
        type: 'USER_INPUT',
        source: 'USER_EXPLICIT',
        created_at: '2026-12-27T12:00:00Z',
        content: '<USER_REQUEST>\nHello\n</USER_REQUEST>',
      },
      {
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        source: 'MODEL',
        created_at: '2026-12-27T12:00:02Z',
        input_tokens: 2_600,
        cache_read_tokens: 468_500,
        output_tokens: 700,
        content: 'Hi there',
      },
      {
        step_index: 2,
        type: 'USER_INPUT',
        source: 'USER_EXPLICIT',
        created_at: '2026-12-27T12:05:00Z',
        content: '<USER_REQUEST>\n/compact\n</USER_REQUEST>',
      },
      {
        step_index: 3,
        type: 'CHECKPOINT',
        source: 'SYSTEM',
        created_at: '2026-12-27T12:05:05Z',
        input_tokens: 3_900,
        cache_read_tokens: 469_100,
        output_tokens: 5_800,
        content: '# Resuming from a compaction\n\nYou are continuing work on the task described above.\n\n# User Requests\n1. Hello',
      },
    ];
    fs.writeFileSync(file, `${entries.map((entry) => JSON.stringify(entry)).join('\n')}\n`);

    const history = await readAgyTranscriptMessages(file);
    const compaction = history.messages.find((row) => row.type === 'compaction');
    assert.ok(compaction, 'expected CHECKPOINT to produce a compaction row');
    assert.deepEqual(compaction.compact, {
      phase: 'done',
      trigger: 'manual',
      preTokens: 471_800,
      postTokens: 5_800,
    });
    assert.match(String(compaction.summary), /# User Requests/);
    assert.equal((history.tokenUsage as any)?.used, 5_800);

    const turnCheckpoint = await collectAgyTurnCompaction('conv-1', 2, { transcriptPath: file, waitMs: 50 });
    assert.equal(turnCheckpoint?.id, 'agy_step_3');
    assert.equal(turnCheckpoint?.postTokens, 5_800);
    assert.equal(turnCheckpoint?.preTokens, 473_000);

    const cpUsage = extractGeminiCheckpointTokenUsage(entries[3]);
    assert.equal(cpUsage?.used, 5_800);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Gemini ACP mapper holds back inflated usage_update during a /compact turn', () => {
  const windows: number[] = [];
  const mapper = createAcpMessageMapper({
    runKey: 'cmp',
    sessionId: () => 'app-1',
    isCompactTurn: true,
    onContextWindow: (size: number) => windows.push(size),
  });
  const rows = mapper.map({ sessionUpdate: 'usage_update', used: 473_000, size: 1_048_576 });
  assert.equal(rows.length, 0);
  assert.deepEqual(windows, [1_048_576]);
  assert.equal(mapper.lastObservedUsed, 473_000);
});
