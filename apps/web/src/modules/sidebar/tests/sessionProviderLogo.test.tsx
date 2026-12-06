import assert from 'node:assert/strict';

import { cleanup, render } from '@testing-library/react';
import React from 'react';
import { afterEach, test, vi } from 'vitest';

import type { LLMProvider, Project, SessionWithProvider, SidebarProjectListProps } from '@/shared/types';
import type { ComputerStatus, FinishedSession } from '@/modules/sidebar/hooks/useComputerStatus';

vi.mock('@/modules/sidebar/SessionOptions', () => ({ default: () => null }));

const { default: SidebarSessionItem } = await import('@/modules/sidebar/SidebarSessionItem');
const { default: SidebarWorkingNow } = await import('@/modules/sidebar/SidebarWorkingNow');
const { default: SidebarRecentDone } = await import('@/modules/sidebar/SidebarRecentDone');
const { default: SidebarFinished } = await import('@/modules/sidebar/SidebarFinished');

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const t = ((key: string) => key) as unknown as SidebarProjectListProps['t'];
const NOW = new Date('2026-11-22T01:50:00.000Z');
const noop = () => {};
const PROJECT = {
  projectId: 'project-1',
  name: 'project-1',
  displayName: 'mainbridge',
  fullPath: '/tmp/mainbridge',
  sessions: [],
} as unknown as Project;

const PROVIDERS: Array<{ provider: LLMProvider; label: string }> = [
  { provider: 'claude', label: 'Claude' },
  { provider: 'gemini', label: 'Gemini' },
  { provider: 'codex', label: 'Codex' },
  { provider: 'cursor', label: 'Cursor' },
  { provider: 'opencode', label: 'OpenCode' },
];

test('desktop sidebar session rows show the provider logo for Claude and every other provider', () => {
  for (const { provider, label } of PROVIDERS) {
    const { container, unmount } = render(
      React.createElement(SidebarSessionItem, {
        project: PROJECT,
        session: {
          id: `s-${provider}`,
          summary: `${label} session`,
          lastActivity: '2026-11-22T01:40:00.000Z',
          __provider: provider,
        } as unknown as SessionWithProvider,
        selectedSession: null,
        isProcessing: false,
        hasBackgroundWork: false,
        needsAttention: false,
        currentTime: NOW,
        isEditing: false,
        renameDraft: '',
        onRenameDraftChange: noop,
        onStartEditingSession: noop,
        onCancelEditingSession: noop,
        onSaveEditingSession: noop,
        onProjectSelect: noop,
        onSessionSelect: noop,
        onDeleteSession: noop,
        onArchiveSession: noop,
        isSelecting: false,
        isChecked: false,
        onToggleSessionSelected: noop,
        t,
      }),
    );

    const logo = container.querySelector(`svg[role="img"][aria-label="${label}"]`);
    assert.ok(logo, `expected provider logo for ${provider}`);
    assert.ok(logo.getAttribute('class')?.includes('naru-provider-logo'));
    unmount();
  }
});

test('Working now rows show the provider logo for every provider (including raw session.provider)', () => {
  const project = {
    ...PROJECT,
    sessions: PROVIDERS.map(({ provider, label }) => ({
      id: `work-${provider}`,
      summary: `${label} working`,
      lastActivity: NOW.toISOString(),
      provider,
    })),
  } as unknown as Project;
  const status: ComputerStatus = {
    pendingApprovals: 0,
    runningSessions: PROVIDERS.length,
    sessionsAwaitingApproval: [],
    sessionsRunning: PROVIDERS.map(({ provider }) => `work-${provider}`),
    sessionsFinishedUnread: [],
  };

  for (const compact of [true, false]) {
    const { container, unmount } = render(
      React.createElement(SidebarWorkingNow, {
        projects: [project],
        activeSessions: new Set<string>(),
        status,
        selectedSessionId: null,
        currentTime: NOW,
        onSessionSelect: noop,
        compact,
        t,
      }),
    );

    for (const { provider, label } of PROVIDERS) {
      const row = container.querySelector(`[data-naru-session="work-${provider}"]`);
      assert.ok(row, `expected working row for ${provider} (compact=${compact})`);
      const logo = row.querySelector(`svg[role="img"][aria-label="${label}"]`);
      assert.ok(logo, `expected ${label} logo in working row (compact=${compact})`);
      assert.ok(logo.getAttribute('class')?.includes('naru-provider-logo'));
    }
    unmount();
  }
});

test('Recently finished rows show the provider logo for unread and read sessions', () => {
  const readTime = new Date(NOW.getTime() - 10 * 60_000).toISOString();
  const unreadTime = new Date(NOW.getTime() - 2 * 60_000).toISOString();
  const project = {
    ...PROJECT,
    sessions: [
      { id: 'done-gemini', summary: 'Gemini unread', lastActivity: unreadTime, provider: 'gemini' },
      { id: 'done-codex', summary: 'Codex read', lastActivity: readTime, provider: 'codex' },
      { id: 'done-claude', summary: 'Claude read', lastActivity: readTime, provider: 'claude' },
    ],
  } as unknown as Project;
  const finished: FinishedSession[] = [
    {
      sessionId: 'done-gemini',
      projectPath: PROJECT.fullPath,
      title: 'Gemini unread',
      summary: null,
      provider: 'gemini',
      finishedAt: unreadTime,
      outcome: 'done',
      state: 'idle',
    },
    {
      sessionId: 'done-remote-cursor',
      projectPath: PROJECT.fullPath,
      title: 'Cursor remote unread',
      summary: null,
      provider: 'cursor',
      finishedAt: new Date(NOW.getTime() - 60_000).toISOString(),
      outcome: 'done',
      state: 'idle',
    },
  ];

  const { container } = render(
    React.createElement(SidebarRecentDone, {
      projects: [project],
      finished,
      busySessionIds: new Set<string>(),
      currentTime: NOW,
      selectedSessionId: null,
      onSessionSelect: noop,
      onMarkRead: noop,
      t,
    }),
  );

  for (const [sessionId, label] of [
    ['done-remote-cursor', 'Cursor'],
    ['done-gemini', 'Gemini'],
    ['done-codex', 'Codex'],
    ['done-claude', 'Claude'],
  ]) {
    const row = container.querySelector(`[data-naru-session="${sessionId}"]`);
    assert.ok(row, `expected recent-done row for ${sessionId}`);
    const logo = row.querySelector(`svg[role="img"][aria-label="${label}"]`);
    assert.ok(logo, `expected ${label} logo in recent-done row ${sessionId}`);
    assert.ok(logo.getAttribute('class')?.includes('naru-provider-logo'));
  }
});

test('Finished rows show the provider logo for every provider', () => {
  const finished: FinishedSession[] = PROVIDERS.map(({ provider, label }, index) => ({
    sessionId: `fin-${provider}`,
    projectPath: PROJECT.fullPath,
    title: `${label} finished`,
    summary: null,
    provider,
    finishedAt: new Date(NOW.getTime() - (index + 1) * 60_000).toISOString(),
    outcome: 'done',
    state: 'idle',
  }));

  const { container } = render(
    React.createElement(SidebarFinished, {
      projects: [PROJECT],
      finished,
      currentTime: NOW,
      selectedSessionId: null,
      onSessionSelect: noop,
      onMarkRead: noop,
      t,
    }),
  );

  for (const { provider, label } of PROVIDERS) {
    const row = container.querySelector(`[data-naru-session="fin-${provider}"]`);
    assert.ok(row, `expected finished row for ${provider}`);
    const logo = row.querySelector(`svg[role="img"][aria-label="${label}"]`);
    assert.ok(logo, `expected ${label} logo in finished row`);
    assert.ok(logo.getAttribute('class')?.includes('naru-provider-logo'));
  }
});
