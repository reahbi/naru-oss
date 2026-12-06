import assert from 'node:assert/strict';
import { test } from 'vitest';

import { RECENT_WINDOW_MS, withinWindow, type RecentActiveSession } from '@/modules/project-workspace/hooks/useRecentActiveSessions';

const row = (sessionId: string, lastActivity: string | null): RecentActiveSession => ({
  sessionId, provider: 'claude', projectId: null, projectDisplayName: 'p', sessionTitle: sessionId, lastActivity,
});

test('keeps only sessions active within the last day, in the order given', () => {
  const now = Date.parse('2026-11-10T12:00:00Z');
  const rows = [
    row('fresh', '2026-11-10T11:59:00Z'),
    row('edge', new Date(now - RECENT_WINDOW_MS).toISOString()),
    row('old', '2026-11-09T11:59:00Z'),
    row('none', null),
    row('bad', 'not a date'),
  ];
  assert.deepEqual(withinWindow(rows, now).map((r) => r.sessionId), ['fresh', 'edge']);
});
