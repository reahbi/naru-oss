import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';

import express from 'express';

import {
  createTokenMeterRouter,
  createTokenMeterService,
  localDateKey,
} from '@/modules/tokens/index.js';

const tempDirs: string[] = [];

function makeTempFile(name = 'token-meter-today.json'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-token-meter-'));
  tempDirs.push(dir);
  return path.join(dir, name);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('tokenMeterService', () => {
  it('aggregates live burn rate and today totals across multiple sessions and providers', () => {
    let clock = new Date(2026, 11, 16, 14, 0, 0).getTime();
    const service = createTokenMeterService({
      storagePath: null,
      now: () => clock,
      getRunningRuns: () => [
        { sessionId: 's-claude-1', provider: 'claude' },
        { sessionId: 's-claude-2', provider: 'claude' },
        { sessionId: 's-gemini-1', provider: 'gemini' },
      ],
    });

    service.recordRunEvent('s-claude-1', 'claude', { kind: 'stream_delta', content: '가나다라마바사아자차카타파하가나다라마바사' } as never, clock);
    service.recordRunEvent('s-claude-2', 'claude', { kind: 'thinking', content: 'Checking architecture and tests across multiple modules now.' } as never, clock + 200);
    service.recordRunEvent('s-gemini-1', 'gemini', { kind: 'tool_use' } as never, clock + 400);

    clock += 600;
    const snap = service.getLiveSnapshot(clock);
    assert.equal(snap.date, '2026-12-16');
    assert.equal(snap.activeSessions, 3);
    assert.equal(snap.byProvider.claude.activeSessions, 2);
    assert.equal(snap.byProvider.gemini.activeSessions, 1);
    assert.ok(snap.byProvider.claude.todayTokens > 20);
    assert.equal(snap.byProvider.gemini.todayTokens, 12);
    assert.equal(snap.todayTotalTokens, snap.byProvider.claude.todayTokens + snap.byProvider.gemini.todayTokens);
    assert.ok(snap.tokensPerSec > 0);
    assert.ok(snap.byProvider.claude.tokensPerSec > 0);
    assert.ok(snap.byProvider.gemini.tokensPerSec > 0);
  });

  it('counts token_budget deltas accurately without double-counting streamed output or resumed history', () => {
    const t0 = new Date(2026, 11, 16, 15, 0, 0).getTime();
    const service = createTokenMeterService({ storagePath: null, now: () => t0 });

    // Resumed session initial budget must anchor without jumping today's total.
    service.recordRunEvent('s1', 'claude', {
      kind: 'status',
      text: 'token_budget',
      tokenBudget: { used: 50_000, total: 200_000 },
    } as never, t0);
    assert.equal(service.getLiveSnapshot(t0).todayTotalTokens, 0);

    // Stream 100 chars (~27 tokens)
    service.recordRunEvent('s1', 'claude', {
      kind: 'stream_delta',
      content: 'a'.repeat(100),
    } as never, t0 + 300);
    assert.equal(service.getLiveSnapshot(t0 + 300).todayTotalTokens, 27);

    // Next token_budget increases by 1,000 -> only the uncounted 973 is added.
    service.recordRunEvent('s1', 'claude', {
      kind: 'status',
      text: 'token_budget',
      tokenBudget: { used: 51_000, total: 200_000 },
    } as never, t0 + 600);
    assert.equal(service.getLiveSnapshot(t0 + 600).todayTotalTokens, 1000);
    assert.equal(service.getLiveSnapshot(t0 + 600).byProvider.claude.todayTokens, 1000);

    // Compaction drops used down to 12,000 -> baseline resets cleanly, subsequent +500 adds 500.
    service.recordRunEvent('s1', 'claude', {
      kind: 'status',
      text: 'token_budget',
      tokenBudget: { used: 12_000, total: 200_000 },
    } as never, t0 + 900);
    service.recordRunEvent('s1', 'claude', {
      kind: 'status',
      text: 'token_budget',
      tokenBudget: { used: 12_500, total: 200_000 },
    } as never, t0 + 1200);
    assert.equal(service.getLiveSnapshot(t0 + 1200).todayTotalTokens, 1500);
  });

  it('persists today totals to disk, restores on restart, and rolls over at local midnight', () => {
    const filePath = makeTempFile();
    let clock = new Date(2026, 11, 16, 23, 59, 0).getTime();

    const first = createTokenMeterService({ storagePath: filePath, now: () => clock });
    first.recordRunEvent('s1', 'codex', { kind: 'tool_use' } as never, clock);
    first.recordRunEvent('s2', 'claude', { kind: 'tool_result' } as never, clock);
    first.flushToDisk();

    const restored = createTokenMeterService({ storagePath: filePath, now: () => clock + 10_000 });
    const sameDay = restored.getLiveSnapshot(clock + 10_000);
    assert.equal(sameDay.todayTotalTokens, 24);
    assert.equal(sameDay.byProvider.codex.todayTokens, 12);
    assert.equal(sameDay.byProvider.claude.todayTokens, 12);

    clock = new Date(2026, 11, 17, 0, 1, 0).getTime();
    const nextDay = restored.getLiveSnapshot(clock);
    assert.equal(nextDay.date, localDateKey(clock));
    assert.equal(nextDay.todayTotalTokens, 0);
    assert.equal(Object.keys(nextDay.byProvider).length, 0);
  });

  it('serves GET /live over HTTP with no-store header', async () => {
    const t0 = new Date(2026, 11, 16, 16, 0, 0).getTime();
    const service = createTokenMeterService({
      storagePath: null,
      now: () => t0,
      getRunningRuns: () => [{ sessionId: 's1', provider: 'gemini' }],
    });
    service.recordRunEvent('s1', 'gemini', { kind: 'tool_use' } as never, t0);

    const app = express();
    app.use('/api/token-meter', createTokenMeterRouter(service));
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;

    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/token-meter/live`);
      assert.equal(res.status, 200);
      assert.ok(res.headers.get('cache-control')?.includes('no-store'));
      const body = await res.json() as { todayTotalTokens: number; activeSessions: number; byProvider: Record<string, { todayTokens: number }> };
      assert.equal(body.todayTotalTokens, 12);
      assert.equal(body.activeSessions, 1);
      assert.equal(body.byProvider.gemini.todayTokens, 12);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
