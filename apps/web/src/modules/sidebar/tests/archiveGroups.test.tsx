import assert from 'node:assert/strict';

import { act, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { test, vi } from 'vitest';

import type { ArchivedSessionListItem, SidebarProjectListProps } from '@/shared/types';
import SidebarArchiveGroups from '@/modules/sidebar/SidebarArchiveGroups';
import { archiveMonthLabel, resolveArchiveFocusKey } from '@/modules/sidebar/utils/archiveGroups';
import { LOCAL_COMPUTER_ID } from '@/shared/naruComputer';

/**
 * naru: the Archive tab folds its sessions per project; the project row's
 * archive button opens it on one project alone.
 */

const t = ((key: string, ...rest: unknown[]) => {
  const options = rest.find((value): value is Record<string, unknown> => typeof value === 'object' && value !== null);
  return options?.count !== undefined ? `${key}:${options.count}` : key;
}) as unknown as SidebarProjectListProps['t'];

const NOW = new Date('2026-11-13T10:00:00.000Z');

const session = (id: string, projectId: string | null, at: string, name = projectId ?? 'tmp'): ArchivedSessionListItem => ({
  sessionId: id,
  provider: 'claude',
  projectId,
  projectPath: projectId ? `/work/${projectId}` : '/private/tmp/x',
  projectDisplayName: name,
  sessionTitle: `title ${id}`,
  createdAt: at,
  updatedAt: at,
  lastActivity: at,
  isProjectArchived: false,
});

// Newest first, as the server sends them.
const SESSIONS = [
  session('t1', null, '2026-11-12T09:00:00.000Z'),
  session('a1', 'bookshop', '2026-11-06T09:00:00.000Z'),
  session('m1', 'mainbridge', '2026-11-05T09:00:00.000Z'),
  session('a2', 'bookshop', '2026-10-27T09:00:00.000Z'),
  session('a3', 'bookshop', '2026-09-20T09:00:00.000Z'),
];

const renderGroups = (overrides: Record<string, unknown> = {}) => {
  const handlers = { onSessionClick: vi.fn(), onRestoreSession: vi.fn(), onDeleteSession: vi.fn(), onClearFocus: vi.fn() };
  const view = render(React.createElement(SidebarArchiveGroups, {
    sessions: SESSIONS,
    activeProjectIds: new Set(['bookshop', 'mainbridge']),
    focusKey: null,
    isFiltering: false,
    currentTime: NOW,
    t,
    ...handlers,
    ...overrides,
  }));
  return { ...view, handlers };
};

const groupKeys = (container: HTMLElement) =>
  [...container.querySelectorAll('[data-naru-archive-group]')].map((node) => node.getAttribute('data-naru-archive-group'));

test('every project is one folded group, projects before other folders', () => {
  const { container } = renderGroups();
  assert.deepEqual(groupKeys(container), ['bookshop', 'mainbridge', '/private/tmp/x']);
  assert.ok(container.querySelector('[data-naru-archive-folders]'));
  assert.equal(screen.queryByText('title a1'), null);
});

test('opening a group lists its sessions newest first under month headings', async () => {
  const { container, handlers } = renderGroups();
  await act(async () => {
    fireEvent.click(container.querySelector('[data-naru-archive-group="bookshop"] button')!);
  });
  const titles = [...container.querySelectorAll('[data-naru-archive-group="bookshop"] p.truncate.text-xs')].map((node) => node.textContent);
  assert.deepEqual(titles, ['title a1', 'title a2', 'title a3']);
  const months = container.querySelectorAll('[data-naru-archive-group="bookshop"] [data-naru-archive-month]');
  assert.equal(months.length, 3);
  assert.equal(screen.queryByText('title m1'), null);

  fireEvent.click(screen.getByText('title a2'));
  assert.equal(handlers.onSessionClick.mock.calls[0][0].sessionId, 'a2');
  fireEvent.click(screen.getByLabelText('archived.restore: title a3'));
  assert.deepEqual(handlers.onRestoreSession.mock.calls[0], ['a3']);
});

test('the project button\'s focus shows that project alone, open, with a way back', () => {
  const { container, handlers } = renderGroups({ focusKey: 'bookshop' });
  assert.deepEqual(groupKeys(container), ['bookshop']);
  assert.ok(screen.getByText('title a1'));
  fireEvent.click(container.querySelector('[data-naru-archive-all]')!);
  assert.equal(handlers.onClearFocus.mock.calls.length, 1);
});

test('a search opens every matching group', () => {
  renderGroups({ isFiltering: true });
  assert.ok(screen.getByText('title a1'));
  assert.ok(screen.getByText('title m1'));
  assert.ok(screen.getByText('title t1'));
});

test('a long group shows thirty rows and offers the rest', async () => {
  const many = Array.from({ length: 45 }, (_, index) =>
    session(`s${index}`, 'bookshop', new Date(Date.UTC(2026, 10, 12) - index * 3_600_000).toISOString()));
  const { container } = renderGroups({ sessions: many, focusKey: 'bookshop' });
  assert.equal(container.querySelectorAll('[data-naru-archive-group="bookshop"] p.truncate.text-xs').length, 30);
  await act(async () => {
    fireEvent.click(screen.getByText('archived.showMore:15'));
  });
  assert.equal(container.querySelectorAll('[data-naru-archive-group="bookshop"] p.truncate.text-xs').length, 45);
});

test('month headings name the year only when it is not this one', () => {
  assert.equal(archiveMonthLabel('2026-10-20T09:00:00.000Z', NOW, 'ko'), '10월');
  assert.equal(archiveMonthLabel('2025-12-20T09:00:00.000Z', NOW, 'ko'), '2025년 12월');
  assert.equal(archiveMonthLabel(null, NOW, 'ko'), '');
});

test('resolveArchiveFocusKey follows the left project rail on desktop, selectedProject on mobile, and skips remote projects', () => {
  const localRail = { projectId: 'bookshop' };
  const localSelected = { projectId: 'mainbridge', computerId: LOCAL_COMPUTER_ID };
  const remoteRail = { projectId: 'remote:pc-2:tools', computerId: 'pc-2' };

  assert.equal(resolveArchiveFocusKey({ isMobile: false, railProject: localRail, selectedProject: null }), 'bookshop');
  assert.equal(resolveArchiveFocusKey({ isMobile: false, railProject: localRail, selectedProject: localSelected }), 'bookshop');
  assert.equal(resolveArchiveFocusKey({ isMobile: false, railProject: null, selectedProject: localSelected }), null);
  assert.equal(resolveArchiveFocusKey({ isMobile: false, railProject: remoteRail, selectedProject: localSelected }), null);
  assert.equal(resolveArchiveFocusKey({ isMobile: true, railProject: localRail, selectedProject: localSelected }), 'mainbridge');
  assert.equal(resolveArchiveFocusKey({ isMobile: true, railProject: localRail, selectedProject: remoteRail }), null);
});
