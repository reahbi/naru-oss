import assert from 'node:assert/strict';

import { render } from '@testing-library/react';
import React from 'react';
import { beforeEach, test, vi } from 'vitest';

import type { Project, SessionWithProvider, SidebarProjectListProps } from '@/shared/types';

/**
 * The Projects list draws a session's state as a dot on the row's left edge:
 * amber when it needs the user, green when it was touched lately. A session
 * whose turn has ended while the tasks it launched still run takes that slot
 * in the purple of the workflow and agent cards, saying what is still going
 * on — while the spinner and the destructive-action lockout stay reserved for
 * a response in flight.
 */

const recordedOptionsProps: Record<string, unknown>[] = [];

vi.mock('@/modules/sidebar/SessionOptions', () => ({
  default: (props: Record<string, unknown>) => {
    recordedOptionsProps.push(props);
    return null;
  },
}));

const { default: SidebarSessionItem } = await import('@/modules/sidebar/SidebarSessionItem');
const { default: SidebarWorkingNow } = await import('@/modules/sidebar/SidebarWorkingNow');

const t = ((key: string) => key) as unknown as SidebarProjectListProps['t'];
const NOW = new Date('2026-08-21T10:00:00.000Z');
const noop = () => {};

const PROJECT = { projectId: 'project-1', name: 'project-1', displayName: 'project one', fullPath: '/tmp/project-1', sessions: [] } as unknown as Project;
// Touched a minute ago, so the green "recently active" dot would apply.
const SESSION = { id: 's1', summary: 'session one', lastActivity: '2026-08-21T09:59:00.000Z', __provider: 'claude' } as unknown as SessionWithProvider;

const renderRow = (state: { isProcessing: boolean; hasBackgroundWork: boolean; quietFlow?: boolean; session?: SessionWithProvider }) => render(
  React.createElement(SidebarSessionItem, {
    project: PROJECT,
    session: state.session ?? SESSION,
    selectedSession: null,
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
    quietFlow: state.quietFlow,
    t,
    isProcessing: state.isProcessing,
    hasBackgroundWork: state.hasBackgroundWork,
  }),
);

beforeEach(() => {
  recordedOptionsProps.length = 0;
});

test('background work shows a purple status badge instead of idle age and green dot, with nothing spinning', () => {
  const idle = renderRow({ isProcessing: false, hasBackgroundWork: false });
  assert.ok(idle.container.querySelector('[role="status"].bg-green-500'), 'the fixture is a recently touched session');
  assert.ok(idle.container.textContent?.includes('1m'), 'idle row shows its elapsed age');
  idle.unmount();

  const { container } = renderRow({ isProcessing: false, hasBackgroundWork: true });

  const dot = container.querySelector('[role="status"]');
  assert.ok(dot);
  assert.ok(dot.className.includes('bg-purple-500'));
  assert.ok(!dot.className.includes('bg-green-500'));
  assert.equal(dot.getAttribute('aria-label'), 'tooltips.backgroundWorkIndicator');
  assert.ok(container.querySelector('[data-naru="session-background-badge"]'), 'shows the right-hand background work badge');
  assert.ok(!container.textContent?.includes('1m'), 'hides the finished-looking elapsed age while background work runs');
  assert.equal(container.querySelectorAll('.animate-spin').length, 0);
  assert.equal(recordedOptionsProps.at(-1)?.isProcessing, false, 'the row is not locked the way a responding one is');
});

test('quiet rail rows keep their status line or show a background fallback while background work runs', () => {
  const withFlow = {
    ...SESSION,
    flow: { status: 'idle', waiting: null, line: '1.15.0 시험 결과 대기 중', lineKind: 'status', lineText: '1.15.0 시험 결과 대기 중', scheduledAt: null, at: null },
  } as unknown as SessionWithProvider;

  const idleQuiet = renderRow({ isProcessing: false, hasBackgroundWork: false, quietFlow: true, session: withFlow });
  assert.equal(idleQuiet.container.querySelector('[data-naru="session-flow-line"]'), null, 'idle status summary stays quiet in rail mode');
  idleQuiet.unmount();

  const bgQuietWithFlow = renderRow({ isProcessing: false, hasBackgroundWork: true, quietFlow: true, session: withFlow });
  assert.ok(bgQuietWithFlow.container.querySelector('[data-naru="session-flow-line"]'), 'background session keeps its flow line in rail mode');
  bgQuietWithFlow.unmount();

  const bgQuietNoFlow = renderRow({ isProcessing: false, hasBackgroundWork: true, quietFlow: true });
  assert.ok(bgQuietNoFlow.container.querySelector('[data-naru="session-background-line"]'), 'background session without flow line shows a fallback line');
});

test('SidebarWorkingNow distinguishes background-only sessions with the purple dot', () => {
  const sRunning = { id: 'run-1', summary: 'Running turn', lastActivity: '2026-08-21T09:59:00.000Z', __provider: 'claude' };
  const sBg = { id: 'bg-1', summary: 'Background task', lastActivity: '2026-08-21T09:59:00.000Z', __provider: 'claude' };
  const project = { ...PROJECT, sessions: [sRunning, sBg] } as unknown as Project;
  const { container } = render(
    React.createElement(SidebarWorkingNow, {
      projects: [project],
      activeSessions: new Set(['run-1', 'bg-1']),
      backgroundSessionIds: new Set(['bg-1']),
      status: {
        pendingApprovals: 0,
        runningSessions: 1,
        sessionsAwaitingApproval: [],
        sessionsRunning: ['run-1', 'bg-1'],
        sessionsBackground: ['bg-1'],
        sessionsFinishedUnread: [],
      },
      selectedSessionId: null,
      currentTime: NOW,
      onSessionSelect: noop,
      compact: true,
      t,
    }),
  );

  const runRow = container.querySelector('[data-naru-session="run-1"]');
  const bgRow = container.querySelector('[data-naru-session="bg-1"]');
  assert.ok(runRow?.querySelector('.bg-emerald-500'), 'in-flight turn uses the emerald dot');
  assert.ok(bgRow?.querySelector('.bg-purple-500'), 'background-only session uses the purple dot');
});

test('a response in flight still spins and shows no dot', () => {
  const { container } = renderRow({ isProcessing: true, hasBackgroundWork: false });

  assert.equal(container.querySelector('[role="status"]'), null);
  assert.equal(container.querySelectorAll('.animate-spin').length, 1);
  assert.equal(recordedOptionsProps[0].isProcessing, true);
});
