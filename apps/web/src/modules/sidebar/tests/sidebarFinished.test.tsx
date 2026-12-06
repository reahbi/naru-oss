import assert from 'node:assert/strict';

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { TFunction } from 'i18next';
import { afterEach, test } from 'vitest';

import type { Project, SessionWithProvider } from '@/shared/types';
import SidebarFinished from '@/modules/sidebar/SidebarFinished';
import type { FinishedSession } from '@/modules/sidebar/hooks/useComputerStatus';

const t = ((key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key) as unknown as TFunction;

const PROJECT = {
  projectId: 'p1',
  name: 'repo',
  fullPath: '/repo',
  displayName: 'repo',
  isStarred: false,
  sessions: [{ id: 's-known', summary: 'Known session title', __provider: 'claude' }],
  sessionMeta: { hasMore: false, total: 1 },
} as unknown as Project;

const row = (sessionId: string, extra: Partial<FinishedSession> = {}): FinishedSession => ({
  sessionId,
  projectPath: '/repo',
  title: null,
  summary: null,
  provider: 'claude',
  finishedAt: '2026-10-27T10:00:00Z',
  outcome: 'done',
  state: 'idle',
  ...extra,
});

const setup = (finished: FinishedSession[], selectedSessionId: string | null = null) => {
  const read: string[] = [];
  const opened: Array<{ session: SessionWithProvider; projectId: string }> = [];
  const view = render(
    <SidebarFinished
      projects={[PROJECT]}
      finished={finished}
      currentTime={new Date('2026-10-27T10:05:00Z')}
      selectedSessionId={selectedSessionId}
      onSessionSelect={(session, projectId) => opened.push({ session, projectId })}
      onMarkRead={(sessionId) => read.push(sessionId)}
      t={t}
    />,
  );
  return { read, opened, view };
};

afterEach(() => {
  cleanup();
  localStorage.clear();
});

test('nothing finished: no group at all', () => {
  const { view } = setup([]);
  assert.equal(view.container.innerHTML, '');
});

test('rows use the loaded session title, else the server title; review and failure are marked', () => {
  setup([
    row('s-known'),
    row('s-remote', { title: 'Made on Windows', outcome: 'failed', computerName: 'DESKTOP', computerId: 'w1', projectPath: 'C:\\Users\\x\\naru' }),
    row('s-review', { title: 'Proposed done', state: 'review' }),
  ]);
  assert.ok(screen.getByText('Known session title'));
  assert.ok(screen.getByText('Made on Windows'));
  assert.ok(screen.getByText('naru'), 'unknown project falls back to the folder name');
  assert.ok(screen.getByText('DESKTOP'));
  assert.ok(screen.getByText('To review'));
  assert.equal(screen.getByText('3').textContent, '3');
});

test('opening a row marks it read and selects the session in its project', () => {
  const { read, opened } = setup([row('s-known')]);
  fireEvent.click(screen.getByText('Known session title'));
  assert.deepEqual(read, ['s-known']);
  assert.equal(opened[0].projectId, 'p1');
  assert.equal(String(opened[0].session.id), 's-known');
});

test('the check button and "mark all" only mark read', () => {
  const { read, opened } = setup([row('a', { title: 'A' }), row('b', { title: 'B' })]);
  fireEvent.click(screen.getAllByLabelText('Mark as read')[0]);
  assert.deepEqual(read, ['a']);
  fireEvent.click(screen.getByLabelText('Mark all as read'));
  assert.deepEqual(read, ['a', 'a', 'b']);
  assert.equal(opened.length, 0);
});

test('the session on screen is read as soon as it shows up in Finished', () => {
  const { read } = setup([row('s-known')], 's-known');
  assert.deepEqual(read, ['s-known']);
});

test('the group folds and remembers it', () => {
  setup([row('s-known')]);
  fireEvent.click(screen.getByText('Finished'));
  assert.equal(screen.queryByText('Known session title'), null);
  cleanup();
  setup([row('s-known')]);
  assert.equal(screen.queryByText('Known session title'), null, 'still folded after a remount');
});
