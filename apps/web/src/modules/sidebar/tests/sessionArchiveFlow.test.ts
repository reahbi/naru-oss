import assert from 'node:assert/strict';

import { act, renderHook, waitFor } from '@testing-library/react';
import type { TFunction } from 'i18next';
import { beforeEach, test, vi } from 'vitest';

import type { Project } from '@/shared/types';

/**
 * naru: hiding a session from the sidebar, putting it back, and finding it
 * again once it is hidden.
 *
 * The three are one feature: the one-click hide is only safe because the undo
 * is immediate and the archive stays searchable, so the controller is asserted
 * on all three rather than on the archive call alone.
 */

const deleteSession = vi.fn();
const restoreSession = vi.fn();
const searchConversationsUrl = vi.fn((query: string, limit = 50, scope = 'active') => (
  `/api/providers/search/sessions?q=${query}&limit=${limit}&scope=${scope}`
));

vi.mock('@/shared/api', () => ({
  api: {
    deleteSession: (sessionId: string, hardDelete: boolean) => deleteSession(sessionId, hardDelete),
    restoreSession: (sessionId: string) => restoreSession(sessionId),
    searchConversationsUrl: (query: string, limit?: number, scope?: string) => searchConversationsUrl(query, limit, scope),
    recentConversations: () => Promise.resolve({ ok: true, json: async () => ({ data: { conversations: [], total: 0, hasMore: false } }) }),
    archivedProjects: () => Promise.resolve({ ok: true, json: async () => ({ data: { projects: [] } }) }),
    getArchivedSessions: () => Promise.resolve({ ok: true, json: async () => ({ data: { sessions: [] } }) }),
  },
}));

const { useSidebarController } = await import('@/modules/sidebar/hooks/useSidebarController');

const t = ((key: string, fallback?: string) => fallback ?? key) as unknown as TFunction;

const project: Project = {
  projectId: 'project-1',
  path: '/repo',
  fullPath: '/repo',
  displayName: 'repo',
  isStarred: false,
  sessions: [{ id: 'session-1', summary: 'Bridge chat', __provider: 'claude' }],
  sessionMeta: { hasMore: false, total: 1 },
};

const onSessionDelete = vi.fn();
const onRefresh = vi.fn();

// Stable references: the controller watches `projects` and the session sets,
// and a fresh array per render would re-run its effects without end.
const projects = [project];
const noSessions = new Set<string>();

const renderController = () => renderHook(() => useSidebarController({
  projects,
  selectedProject: null,
  selectedSession: null,
  activeSessions: noSessions,
  backgroundSessionIds: noSessions,
  isLoading: false,
  isMobile: false,
  t,
  onRefresh,
  onProjectSelect: vi.fn(),
  onSessionSelect: vi.fn(),
  onSessionDelete,
  setCurrentProject: vi.fn(),
  setSidebarVisible: vi.fn(),
  sidebarVisible: true,
}));

class StubEventSource {
  static urls: string[] = [];
  url: string;
  constructor(url: string) {
    this.url = url;
    StubEventSource.urls.push(url);
  }
  addEventListener() {}
  close() {}
}

beforeEach(() => {
  localStorage.clear();
  deleteSession.mockReset();
  restoreSession.mockReset();
  searchConversationsUrl.mockClear();
  onSessionDelete.mockReset();
  onRefresh.mockReset();
  StubEventSource.urls = [];
  deleteSession.mockResolvedValue({ ok: true, text: async () => '' });
  restoreSession.mockResolvedValue({ ok: true, text: async () => '' });
  vi.stubGlobal('EventSource', StubEventSource);
});

test('hiding a session archives it and offers to put it back', async () => {
  const { result } = renderController();

  await act(async () => {
    await result.current.archiveSessionNow('session-1', 'Bridge chat');
  });

  // Soft delete: the row, the transcript and the provider's history all stay.
  assert.deepEqual(deleteSession.mock.calls, [['session-1', false]]);
  assert.deepEqual(onSessionDelete.mock.calls, [['session-1', { archived: true }]]);
  assert.deepEqual(result.current.archiveUndo, { sessionId: 'session-1', sessionTitle: 'Bridge chat' });

  await act(async () => {
    await result.current.undoArchiveSession();
  });

  assert.deepEqual(restoreSession.mock.calls, [['session-1']]);
  assert.equal(result.current.archiveUndo, null);
});

test('a failed archive leaves no undo offer and reloads the list', async () => {
  deleteSession.mockResolvedValue({ ok: false, status: 500, text: async () => 'boom' });
  const alert = vi.fn();
  vi.stubGlobal('alert', alert);
  const { result } = renderController();

  await act(async () => {
    await result.current.archiveSessionNow('session-1', 'Bridge chat');
  });

  assert.equal(result.current.archiveUndo, null);
  assert.equal(onRefresh.mock.calls.length, 1);
  assert.equal(alert.mock.calls.length, 1);
});

test('the Archive tab searches the hidden sessions, the Conversations tab the active ones', async () => {
  const { result } = renderController();

  act(() => {
    result.current.setSearchMode('archived');
    result.current.setSearchFilter('deploy');
  });

  await waitFor(() => {
    assert.equal(StubEventSource.urls.length, 1);
  });
  assert.deepEqual(searchConversationsUrl.mock.calls.at(-1), ['deploy', 50, 'archived']);

  act(() => {
    result.current.setSearchMode('conversations');
  });

  await waitFor(() => {
    assert.equal(StubEventSource.urls.length, 2);
  });
  assert.deepEqual(searchConversationsUrl.mock.calls.at(-1), ['deploy', 50, 'active']);
});
