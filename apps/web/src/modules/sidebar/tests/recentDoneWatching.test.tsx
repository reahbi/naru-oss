import { cleanup, render, waitFor } from '@testing-library/react';
import type { TFunction } from 'i18next';
import { afterEach, expect, test, vi } from 'vitest';

import type { Project } from '@/shared/types';
import SidebarRecentDone from '@/modules/sidebar/SidebarRecentDone';
import { SessionProtectionProvider, useBusySessionIdSet } from '@/shared/context/SessionProtectionContext';

// naru (2026-12-16): the running-sessions poll lists a session that only keeps a watch armed
// (the artifact comment watch) under `watching`, not `sessions`.
vi.mock('@/shared/api', () => ({
  api: {
    runningSessions: async () => new Response(JSON.stringify({
      success: true,
      data: {
        sessions: [],
        watching: [{
          sessionId: 'watching-1',
          provider: 'claude',
          tasks: [{ taskId: 'w', toolUseId: 'toolu_publish', taskType: 'monitor_ws', description: 'live updates for artifact https://claude.ai/artifact/x (auto-armed on publish)', startedAt: 1 }],
        }],
      },
    })),
  },
}));

afterEach(cleanup);

const t = ((key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key) as unknown as TFunction;
const NOW = new Date();
const project = {
  projectId: 'a',
  displayName: 'a',
  fullPath: '/work/a',
  isStarred: false,
  sessions: [
    { id: 'watching-1', summary: 'published a page', lastActivity: new Date(NOW.getTime() - 60_000).toISOString(), __provider: 'claude' },
    { id: 'plain-1', summary: 'plain', lastActivity: new Date(NOW.getTime() - 120_000).toISOString(), __provider: 'claude' },
  ],
  sessionMeta: { hasMore: false, total: 2 },
} as unknown as Project;

function RecentDone() {
  const busy = useBusySessionIdSet();
  return (
    <SidebarRecentDone
      projects={[project]}
      finished={[]}
      busySessionIds={busy}
      currentTime={NOW}
      selectedSessionId={null}
      onSessionSelect={() => {}}
      onMarkRead={() => {}}
      t={t}
    />
  );
}

test('a session only keeping a watch is under "Recently finished" with a watching mark', async () => {
  render(<SessionProtectionProvider><RecentDone /></SessionProtectionProvider>);

  await waitFor(() => {
    expect(document.querySelector('[data-naru-session="watching-1"] [data-naru="recent-done-watching"]')).toBeTruthy();
  });
  const rows = [...document.querySelectorAll('[data-naru="recent-done"] [data-naru-session]')].map((row) => row.getAttribute('data-naru-session'));
  expect(rows).toEqual(['watching-1', 'plain-1']);
  expect(document.querySelector('[data-naru-session="plain-1"] [data-naru="recent-done-watching"]')).toBeNull();
});
