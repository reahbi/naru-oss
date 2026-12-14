import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import type { TFunction } from 'i18next';

import { findSearchTargetIndex } from '@/modules/chat/utils/searchTargetLocator';
import SidebarArchiveGroups from '@/modules/sidebar/SidebarArchiveGroups';
import SidebarSearchResults from '@/modules/sidebar/SidebarSearchResults';
import { filterProjects } from '@/modules/sidebar/utils/sidebarProjectFormatting';
import { nestWorktreeProjects } from '@/shared/worktreeProjects';
import type { ArchivedSessionListItem, ConversationSearchResults, Project } from '@/shared/types';

afterEach(cleanup);

const t = ((key: string, fallback?: string | Record<string, unknown>) =>
  typeof fallback === 'string' ? fallback : key) as unknown as TFunction;

test('filterProjects matches computerName, section, and multi-word terms', () => {
  const projects: Project[] = [
    {
      projectId: 'p1',
      displayName: 'mainbridge',
      fullPath: '/code/mainbridge',
      computerName: 'MacHub',
      section: 'Core',
    } as Project,
    {
      projectId: 'p2',
      displayName: 'design-app',
      fullPath: 'C:\\work\\design-app',
      computerName: 'WinDesktop',
      section: 'Client',
    } as Project,
  ];

  assert.deepEqual(filterProjects(projects, 'WinDesktop').map((p) => p.projectId), ['p2']);
  assert.deepEqual(filterProjects(projects, 'Core').map((p) => p.projectId), ['p1']);
  assert.deepEqual(filterProjects(projects, 'Win design').map((p) => p.projectId), ['p2']);
});

test('nestWorktreeProjects excludes unmatched worktrees while filtering', () => {
  const parent = { projectId: 'p-main', displayName: 'AlphaRepo', fullPath: '/code/alpha' } as Project;
  const wtMatch = { projectId: 'p-wt1', displayName: 'AlphaRepo · auth', fullPath: '/code/wt1', worktreeOf: { projectId: 'p-main' } } as Project;
  const wtOther = { projectId: 'p-wt2', displayName: 'BetaBranch', fullPath: '/code/wt2', worktreeOf: { projectId: 'p-main' } } as Project;

  const all = [parent, wtMatch, wtOther];
  const visible = [parent, wtMatch];
  const nested = nestWorktreeProjects(all, visible, { isFiltering: true });

  assert.deepEqual(nested.topLevel.map((p) => p.projectId), ['p-main']);
  assert.deepEqual(nested.childrenByParent.get('p-main')?.map((p) => p.projectId), ['p-wt1']);
});

test('SidebarSearchResults renders error alert with retry and dispatches exact snippet click targets', () => {
  const onRetry = vi.fn();
  const onClick = vi.fn();

  const { container, rerender } = render(
    <SidebarSearchResults
      conversationResults={null}
      isSearching={false}
      searchError={true}
      onRetrySearch={onRetry}
      searchProgress={null}
      currentTime={new Date('2026-12-10T12:00:00.000Z')}
      onConversationResultClick={onClick}
      t={t}
    />,
  );

  const errorBox = container.querySelector('[data-naru="search-error"]');
  assert.ok(errorBox, 'renders search error banner instead of silent empty state');
  fireEvent.click(errorBox.querySelector('button')!);
  assert.equal(onRetry.mock.calls.length, 1);

  const results: ConversationSearchResults = {
    query: 'deploy',
    totalMatches: 2,
    titleResults: [],
    results: [{
      projectId: 'proj-1',
      projectName: '/code/app',
      projectDisplayName: 'App',
      computerId: 'pc-win',
      computerName: 'WinDesktop',
      sessions: [{
        sessionId: 'sess-1',
        provider: 'claude',
        sessionSummary: 'Deploy check',
        matches: [
          { role: 'user', snippet: 'first deploy snippet', highlights: [{ start: 6, end: 12 }], timestamp: '2026-12-10T10:00:00.000Z', provider: 'claude' },
          { role: 'assistant', snippet: 'second deploy snippet', highlights: [{ start: 7, end: 13 }], timestamp: '2026-12-10T11:00:00.000Z', provider: 'claude' },
        ],
      }],
    }],
  };

  rerender(
    <SidebarSearchResults
      conversationResults={results}
      isSearching={false}
      searchError={false}
      searchProgress={null}
      currentTime={new Date('2026-12-10T12:00:00.000Z')}
      onConversationResultClick={onClick}
      t={t}
    />,
  );

  assert.ok(container.textContent?.includes('WinDesktop'));
  const secondMatch = container.querySelector('[data-naru-search-match="sess-1:1"]');
  assert.ok(secondMatch);
  fireEvent.click(secondMatch);

  assert.deepEqual(onClick.mock.calls[0], [
    'proj-1',
    'sess-1',
    'claude',
    '2026-12-10T11:00:00.000Z',
    'second deploy snippet',
  ]);
});

test('SidebarArchiveGroups clarifies scoped search banner and suppresses duplicate empty text when content search is active', () => {
  const onClearFocus = vi.fn();
  const sessions: ArchivedSessionListItem[] = [];

  const { container } = render(
    <SidebarArchiveGroups
      sessions={sessions}
      activeProjectIds={new Set(['proj-1'])}
      focusKey="proj-1"
      onClearFocus={onClearFocus}
      isFiltering={true}
      suppressEmptyFocusMessage={true}
      currentTime={new Date('2026-12-10T12:00:00.000Z')}
      onSessionClick={() => {}}
      onRestoreSession={() => {}}
      onDeleteSession={() => {}}
      t={t}
    />,
  );

  assert.ok(container.textContent?.includes('Searching in this project only'));
  assert.equal(container.textContent?.includes('No matching archived items'), false);
  fireEvent.click(container.querySelector('[data-naru-archive-all]')!);
  assert.equal(onClearFocus.mock.calls.length, 1);
});

test('findSearchTargetIndex matches snippets flattened across newlines', () => {
  const idx = findSearchTargetIndex(
    [
      { content: '첫째 줄\n멀티라인 검색 대상 문자열\n셋째 줄', timestamp: '2026-12-10T10:00:00.000Z' } as any,
    ],
    { snippet: '첫째 줄 멀티라인 검색 대상 문자열 셋째 줄' },
  );
  assert.equal(idx, 0);
});
