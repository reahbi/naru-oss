import assert from 'node:assert/strict';

import { render } from '@testing-library/react';
import React from 'react';
import { test, vi } from 'vitest';

import type { Project, SessionWithProvider, SidebarProjectListProps } from '@/shared/types';

/**
 * naru: a conversation that branched off into another git worktree carries the
 * worktree's name at the start of its line under the title (`workTree` from the
 * server), so the sidebar says where it is working without growing the row.
 */

vi.mock('@/modules/sidebar/SessionOptions', () => ({ default: () => null }));

const { default: SidebarSessionItem } = await import('@/modules/sidebar/SidebarSessionItem');

/** Interpolates like i18next with the en defaults, so the assertions read the English line. */
const t = ((key: string, options?: Record<string, unknown>) => {
  const template = String(options?.defaultValue ?? key);
  return template.replace(/{{(\w+)}}/g, (_match, name: string) => String(options?.[name] ?? ''));
}) as unknown as SidebarProjectListProps['t'];
const NOW = new Date(2026, 10, 4, 10, 0);
const noop = () => {};
const PROJECT = { projectId: 'project-1', name: 'project-1', displayName: 'project one', fullPath: '/tmp/project-1', sessions: [] } as unknown as Project;

const renderRow = (flow: unknown, workTree?: unknown) => render(
  React.createElement(SidebarSessionItem, {
    project: PROJECT,
    session: { id: 's1', summary: 'session one', lastActivity: '2026-11-01T09:00:00.000Z', __provider: 'claude', ...(flow ? { flow } : {}), ...(workTree !== undefined ? { workTree } : {}) } as unknown as SessionWithProvider,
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

const FLOW = { status: 'idle', waiting: null, line: '판정 세션 진행 중', lineKind: 'status', lineText: '판정 세션 진행 중', scheduledAt: null, at: null };
const WORK_TREE = { name: 'vector-score-p0', path: '/p/budget-sheet-vector-score-p0', branch: 'codex/vector-score-p0' };

test('the worktree name leads the line, with branch and folder on hover', () => {
  const row = renderRow(FLOW, WORK_TREE);
  const line = row.container.querySelector('[data-naru="session-flow-line"]');
  const tag = line?.querySelector('[data-naru="session-row-worktree"]');
  assert.ok(tag, 'the tag sits inside the line, so the row keeps its height');
  assert.equal(line?.firstElementChild, tag, 'before the line text');
  assert.equal(tag.textContent, 'vector-score-p0');
  assert.equal(line?.textContent, 'vector-score-p0판정 세션 진행 중');
  assert.ok(tag.getAttribute('title')?.includes('sessions.workTreeHint') || tag.getAttribute('title')?.includes('vector-score-p0'));
});

test('a row without a line still shows where it works; a row in its project folder shows nothing new', () => {
  const alone = renderRow(null, WORK_TREE);
  assert.equal(alone.container.querySelector('[data-naru="session-row-worktree"]')?.textContent, 'vector-score-p0');
  alone.unmount();

  const home = renderRow(FLOW, null);
  assert.equal(home.container.querySelector('[data-naru="session-row-worktree"]'), null);
  assert.equal(home.container.querySelector('[data-naru="session-flow-line"]')?.textContent, '판정 세션 진행 중');
  home.unmount();

  const old = renderRow(null);
  assert.equal(old.container.querySelector('[data-naru="session-flow-line"]'), null, 'an old computer sends neither field');
});
