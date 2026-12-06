import assert from 'node:assert/strict';

import { fireEvent, render } from '@testing-library/react';
import React from 'react';
import { beforeEach, test, vi } from 'vitest';

import type { Project, SidebarProjectListProps } from '@/shared/types';
import type { ProjectOrderUpdate } from '@/modules/sidebar/utils/projectReorder';

/**
 * naru: dragging a project to a new place inside its section.
 *
 * The drag runs on pointer events rather than HTML5 drag-and-drop so the same
 * code works with a finger, which is why these tests can drive it at all: jsdom
 * has no drag-and-drop, and no layout either, so the row geometry the drop
 * reads is stubbed below.
 */

const saved: ProjectOrderUpdate[][] = [];
let saveFails = false;

vi.mock('@/modules/sidebar/utils/projectOrderApi', () => ({
  saveProjectOrder: async (updates: ProjectOrderUpdate[]) => {
    saved.push(updates);
    if (saveFails) {
      throw new Error('HTTP 500');
    }
  },
}));

const { default: SidebarProjectList } = await import('@/modules/sidebar/SidebarProjectList');
const { getAllSessions } = await import('@/modules/sidebar/utils/sidebarProjectFormatting');

const ROW_TOP = 100;
const ROW_HEIGHT = 40;
const ROW_INDEX: Record<string, number> = { a: 0, b: 1, c: 2 };

/** Three 40px rows from y=100, so their middles are 120, 160 and 200. */
const stubRowLayout = () => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function measure(this: HTMLElement) {
    const projectId = this.getAttribute('data-naru-project');
    const index = projectId ? ROW_INDEX[projectId] : undefined;
    const top = index === undefined ? 0 : ROW_TOP + index * ROW_HEIGHT;
    const height = index === undefined ? 0 : ROW_HEIGHT;
    return { top, bottom: top + height, height, left: 0, right: 200, width: 200, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
  });
};

const makeProject = (projectId: string, sortOrder: number | null): Project => ({
  projectId,
  name: projectId,
  displayName: projectId,
  fullPath: `/tmp/${projectId}`,
  section: 'Work',
  sortOrder,
  sessions: [],
}) as unknown as Project;

const noop = () => {};
const t = ((key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key) as unknown as SidebarProjectListProps['t'];

const listProps = (projects: Project[], filtered: Project[] = projects): SidebarProjectListProps => ({
  projects,
  filteredProjects: filtered,
  selectedProject: null,
  selectedSession: null,
  isLoading: false,
  loadingProgress: null,
  isProjectExpanded: () => false,
  activeRename: null,
  initialSessionsLoaded: new Set(),
  currentTime: new Date('2026-10-28T10:00:00.000Z'),
  deletingProjects: new Set(),
  tasksEnabled: false,
  mcpServerStatus: null,
  getProjectSessions: getAllSessions,
  onLoadMoreSessions: noop,
  loadingMoreProjects: new Set(),
  activeSessions: new Set<string>(),
  backgroundSessionIds: new Set<string>(),
  attentionSessionIds: new Set<string>(),
  isProjectStarred: () => false,
  onRenameDraftChange: noop,
  onToggleProject: noop,
  onProjectSelect: noop,
  onToggleStarProject: noop,
  onStartEditingProject: noop,
  onCancelEditingProject: noop,
  onSaveProjectName: noop,
  onDeleteProject: noop,
  onSessionSelect: noop,
  onDeleteSession: noop,
  onArchiveSession: noop,
  onNewSession: noop,
  onStartEditingSession: noop,
  onCancelEditingSession: noop,
  onSaveEditingSession: noop,
  sessionSelection: null,
  onSetSessionSelection: noop,
  onToggleSessionSelected: noop,
  onCancelSessionSelection: noop,
  onDeleteSelectedSessions: noop,
  t,
});

/** jsdom has no PointerEvent, and a plain Event drops clientY; React reads both off this. */
const pointerEvent = (type: string, clientY: number): MouseEvent => {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY, button: 0 });
  Object.defineProperty(event, 'pointerId', { value: 7 });
  return event;
};

const renderedOrder = (container: HTMLElement): string[] =>
  [...container.querySelectorAll('[data-naru-project-row]')].map(
    (row) => row.getAttribute('data-naru-project-row') ?? '',
  );

const gripOf = (container: HTMLElement, projectId: string): HTMLElement => {
  const grip = container.querySelector(`[data-naru-project-grip="${projectId}"]`);
  assert.ok(grip, `project ${projectId} has a reorder grip`);
  return grip as HTMLElement;
};

beforeEach(() => {
  saved.length = 0;
  saveFails = false;
  stubRowLayout();
});

test('dragging a project below the last row of its section saves the new order', () => {
  const projects = [makeProject('a', 0), makeProject('b', 1), makeProject('c', 2)];
  const { container } = render(React.createElement(SidebarProjectList, listProps(projects)));

  assert.deepEqual(renderedOrder(container), ['a', 'b', 'c']);

  const grip = gripOf(container, 'a');
  fireEvent(grip, pointerEvent('pointerdown', 120));
  fireEvent(window, pointerEvent('pointermove', 300));

  const draggedRow = container.querySelector('[data-naru-project-row="a"]') as HTMLElement | null;
  assert.equal(draggedRow?.getAttribute('data-naru-dragging'), 'true', 'the dragged row is marked');
  assert.equal(draggedRow?.style.transform, 'translateY(180px)', 'the dragged row follows the pointer');

  fireEvent(window, pointerEvent('pointerup', 300));

  assert.deepEqual(saved, [[
    { projectId: 'b', sortOrder: 0 },
    { projectId: 'c', sortOrder: 1 },
    { projectId: 'a', sortOrder: 2 },
  ]]);
  // The props still hold the old order: the drop is shown until the refetch.
  assert.deepEqual(renderedOrder(container), ['b', 'c', 'a']);
});

test('a drop where the row already was saves nothing', () => {
  const projects = [makeProject('a', 0), makeProject('b', 1), makeProject('c', 2)];
  const { container } = render(React.createElement(SidebarProjectList, listProps(projects)));

  fireEvent(gripOf(container, 'b'), pointerEvent('pointerdown', 160));
  fireEvent(window, pointerEvent('pointermove', 170));

  // Too short a drag to change anything, but the row still moves with the
  // pointer — otherwise a small drag looks like a feature that does not work.
  const row = container.querySelector('[data-naru-project-row="b"]') as HTMLElement | null;
  assert.equal(row?.style.transform, 'translateY(10px)');

  fireEvent(window, pointerEvent('pointerup', 170));

  assert.equal(row?.style.transform, '', 'the lift is dropped when the drag ends');
  assert.deepEqual(saved, []);
  assert.deepEqual(renderedOrder(container), ['a', 'b', 'c']);
});

test('Escape during a drag drops the move', () => {
  const projects = [makeProject('a', 0), makeProject('b', 1), makeProject('c', 2)];
  const { container } = render(React.createElement(SidebarProjectList, listProps(projects)));

  fireEvent(gripOf(container, 'a'), pointerEvent('pointerdown', 120));
  fireEvent(window, pointerEvent('pointermove', 300));
  fireEvent.keyDown(window, { key: 'Escape' });
  fireEvent(window, pointerEvent('pointerup', 300));

  assert.deepEqual(saved, []);
  assert.deepEqual(renderedOrder(container), ['a', 'b', 'c']);
});

test('the arrow keys move a project without a pointer, and only renumber what changed', () => {
  const projects = [makeProject('a', 0), makeProject('b', 1), makeProject('c', 2)];
  const { container } = render(React.createElement(SidebarProjectList, listProps(projects)));

  fireEvent.keyDown(gripOf(container, 'a'), { key: 'ArrowDown' });

  assert.deepEqual(saved, [[
    { projectId: 'b', sortOrder: 0 },
    { projectId: 'a', sortOrder: 1 },
  ]], 'the third row keeps the number it already had');
  assert.deepEqual(renderedOrder(container), ['b', 'a', 'c']);

  fireEvent.keyDown(gripOf(container, 'b'), { key: 'ArrowUp' });
  assert.equal(saved.length, 1, 'the top row cannot move up');
});

test('a failed save gives up the preview instead of showing an order no computer holds', async () => {
  saveFails = true;
  const projects = [makeProject('a', 0), makeProject('b', 1), makeProject('c', 2)];
  const { container } = render(React.createElement(SidebarProjectList, listProps(projects)));

  fireEvent.keyDown(gripOf(container, 'a'), { key: 'ArrowDown' });
  assert.deepEqual(renderedOrder(container), ['b', 'a', 'c']);

  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(renderedOrder(container), ['a', 'b', 'c']);
});

test('no grips while a search filter hides part of the section', () => {
  const projects = [makeProject('a', 0), makeProject('b', 1), makeProject('c', 2)];
  const { container } = render(
    React.createElement(SidebarProjectList, listProps(projects, [projects[0], projects[1]])),
  );

  assert.equal(container.querySelectorAll('[data-naru-project-grip]').length, 0);
});

test('a section with one project has nothing to reorder', () => {
  const projects = [makeProject('a', 0)];
  const { container } = render(React.createElement(SidebarProjectList, listProps(projects)));

  assert.equal(container.querySelectorAll('[data-naru-project-grip]').length, 0);
});
