import assert from 'node:assert/strict';

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { TFunction } from 'i18next';
import { afterEach, test } from 'vitest';

import type { Project, SessionWithProvider } from '@/shared/types';
import type { FinishedSession } from '@/modules/sidebar/hooks/useComputerStatus';
import SidebarProjectRail from '@/modules/sidebar/SidebarProjectRail';
import SidebarRecentDone from '@/modules/sidebar/SidebarRecentDone';
import {
  RAIL_ALL,
  orderRailProjects,
  railActivity,
  railInitials,
  railKeyOf,
  raiseProject,
  recentDoneItems,
} from '@/modules/sidebar/utils/projectRail';
import { sortProjects } from '@/modules/sidebar/utils/sidebarProjectFormatting';

const t = ((key: string, options?: { defaultValue?: string; count?: number }) =>
  (options?.defaultValue ?? key).replace('{{count}}', String(options?.count ?? ''))) as unknown as TFunction;

const NOW = new Date('2026-11-27T12:00:00Z');
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

const project = (projectId: string, extra: Partial<Project> = {}): Project => ({
  projectId,
  displayName: projectId,
  fullPath: `/work/${projectId}`,
  isStarred: false,
  sessions: [],
  sessionMeta: { hasMore: false, total: 0 },
  ...extra,
}) as Project;

const session = (id: string, minutes: number, extra: Record<string, unknown> = {}) =>
  ({ id, summary: `title ${id}`, lastActivity: minutesAgo(minutes), __provider: 'claude', ...extra });

const finishedRow = (sessionId: string, projectPath: string, minutes: number, extra: Partial<FinishedSession> = {}): FinishedSession => ({
  sessionId,
  projectPath,
  title: null,
  summary: null,
  provider: 'claude',
  finishedAt: minutesAgo(minutes),
  outcome: 'done',
  state: 'idle',
  ...extra,
});

afterEach(() => cleanup());

test('stars come first in the order they were set; older stars (no time) lead', () => {
  const sorted = sortProjects([
    project('zeta'),
    project('late-star', { isStarred: true, starredAt: '2026-11-27T10:00:00Z' }),
    project('alpha'),
    project('early-star', { isStarred: true, starredAt: '2026-11-01T10:00:00Z' }),
    project('old-star', { isStarred: true, starredAt: null }),
  ], 'name');
  assert.deepEqual(sorted.map((p) => p.projectId), ['old-star', 'early-star', 'late-star', 'alpha', 'zeta']);
});

test('the rail keeps the fixed order and puts lifted projects first, the latest lift on top', () => {
  const sorted = [project('star', { isStarred: true }), project('a'), project('b'), project('c'), project('d')];
  let raised: string[] = [];
  assert.deepEqual(orderRailProjects(sorted, raised).rest.map((p) => p.projectId), ['a', 'b', 'c', 'd']);

  raised = raiseProject(raised, 'd');
  raised = raiseProject(raised, 'c');
  const { starred, rest } = orderRailProjects(sorted, raised);
  assert.deepEqual(starred.map((p) => p.projectId), ['star']);
  assert.deepEqual(rest.map((p) => p.projectId), ['c', 'd', 'a', 'b']);

  // Lifting one already lifted moves it to the top once, without duplicates.
  assert.deepEqual(raiseProject(raised, 'd'), ['d', 'c']);
  // A starred or vanished project in the list is ignored.
  assert.deepEqual(orderRailProjects(sorted, ['star', 'gone', 'b']).rest.map((p) => p.projectId), ['b', 'a', 'c', 'd']);
  assert.equal(raiseProject(Array.from({ length: 30 }, (_, i) => `p${i}`), 'new', 24).length, 24);
});

test('seal initials', () => {
  assert.equal(railInitials('naru-android'), 'NA');
  assert.equal(railInitials('website'), 'We');
  assert.equal(railInitials('photo-sort'), 'PS');
  assert.equal(railInitials('나루 문서'), '나루');
  assert.equal(railInitials(''), '?');
});

test('a worktree project belongs to its repository on the rail', () => {
  const repo = project('repo');
  const tree = project('repo-wt', { worktreeOf: { projectId: 'repo', branch: 'x' } });
  const ids = new Set(['repo']);
  assert.equal(railKeyOf(tree, ids), 'repo');
  assert.equal(railKeyOf(repo, ids), 'repo');
  assert.equal(railKeyOf(project('orphan', { worktreeOf: { projectId: 'missing', branch: null } }), ids), 'orphan');
});

test('rail activity: working dot, waiting, unread count per project (worktrees count for the repository)', () => {
  const repo = project('repo', { sessions: [session('s1', 0)] as never });
  const tree = project('repo-wt', { fullPath: '/work/repo-wt', worktreeOf: { projectId: 'repo', branch: 'x' }, sessions: [session('s2', 0)] as never });
  const other = project('other', { computerId: 'pc-2', computerName: 'd3', sessions: [session('s3', 0)] as never });
  const activity = railActivity(
    [repo, tree, other],
    new Set(['repo', 'other']),
    new Set(['s2']),
    new Set(['s3']),
    [finishedRow('s9', '/work/repo-wt', 3), finishedRow('s8', '/work/other', 3, { computerId: 'pc-2' }), finishedRow('s7', '/work/other', 3)],
  );
  assert.deepEqual(activity.get('repo'), { running: true, waiting: false, unread: 1 });
  // The row without computerId is another folder (this computer's /work/other), not d3's.
  assert.deepEqual(activity.get('other'), { running: false, waiting: true, unread: 1 });
});

test('recently finished: unread and already opened together, newest first, busy and old ones left out', () => {
  const a = project('a', { sessions: [session('read-1', 30), session('busy', 1), session('old', 60 * 30)] as never });
  const b = project('b', { computerId: 'pc-2', computerName: 'RM', fullPath: '/work/b', sessions: [session('unread-1', 50)] as never });
  const items = recentDoneItems({
    projects: [a, b],
    finishedUnread: [finishedRow('unread-1', '/work/b', 5, { computerId: 'pc-2', computerName: 'RM' })],
    busyIds: new Set(['busy']),
    now: NOW,
  });
  assert.deepEqual(items.map((item) => [item.sessionId, item.unread]), [['unread-1', true], ['read-1', false]]);
  assert.equal(items[0].computerName, 'RM');
  assert.equal(items[0].project?.projectId, 'b');
  assert.equal(recentDoneItems({ projects: [a], finishedUnread: [], busyIds: new Set(), now: NOW, limit: 0 }).length, 0);
});

test('Recently finished keeps an opened session, faded, and opening an unread one marks it read', () => {
  const a = project('a', { sessions: [session('read-1', 30), session('unread-1', 40)] as never });
  const read: string[] = [];
  const opened: Array<{ session: SessionWithProvider; projectId: string }> = [];
  render(
    <SidebarRecentDone
      projects={[a]}
      finished={[finishedRow('unread-1', '/work/a', 2)]}
      busySessionIds={new Set()}
      currentTime={NOW}
      selectedSessionId={null}
      onSessionSelect={(s, projectId) => opened.push({ session: s, projectId })}
      onMarkRead={(id) => read.push(id)}
      t={t}
    />,
  );
  const rows = [...document.querySelectorAll('[data-naru="recent-done"] [data-naru-session]')];
  assert.deepEqual(rows.map((row) => row.getAttribute('data-naru-session')), ['unread-1', 'read-1']);
  assert.equal(rows[0].getAttribute('data-naru-recent-unread'), 'true');
  assert.equal(rows[1].getAttribute('data-naru-recent-unread'), null);
  assert.ok(screen.getByText('1 new'));

  fireEvent.click(rows[0]);
  assert.deepEqual(read, ['unread-1']);
  assert.equal(opened[0].projectId, 'a');

  fireEvent.click(rows[1]);
  assert.deepEqual(read, ['unread-1'], 'a read one is just opened');
  assert.equal(String(opened[1].session.id), 'read-1');
});

test('the rail draws All, the stars, a divider, the rest, computer tags, dots and unread counts', () => {
  const selected: string[] = [];
  render(
    <SidebarProjectRail
      starred={[project('website', { isStarred: true })]}
      rest={[project('macro', { computerId: 'pc-2', computerName: 'RM' }), project('notes')]}
      selectedKey="notes"
      activity={new Map([
        ['macro', { running: true, waiting: false, unread: 2 }],
        ['website', { running: false, waiting: true, unread: 0 }],
      ])}
      unreadTotal={2}
      liftedId={null}
      railRef={{ current: null }}
      onSelect={(key) => selected.push(key)}
      onCreateProject={() => {}}
      t={t}
    />,
  );
  const seals = [...document.querySelectorAll('[data-naru-rail]')].map((el) => el.getAttribute('data-naru-rail'));
  assert.deepEqual(seals, [RAIL_ALL, 'website', 'macro', 'notes']);
  const macro = document.querySelector('[data-naru-rail="macro"]') as HTMLElement;
  assert.equal(macro.querySelector('[data-naru="rail-computer"]')?.textContent, 'RM');
  assert.equal(macro.querySelector('[data-naru="rail-unread"]')?.textContent, '2');
  assert.ok(macro.querySelector('[data-naru="rail-working"]'));
  assert.equal(document.querySelector('[data-naru-rail="notes"]')?.getAttribute('aria-current'), 'true');
  assert.ok(document.querySelector('[data-naru-rail="website"] [data-naru="rail-working"]')?.className.includes('amber'));

  fireEvent.click(macro);
  fireEvent.click(document.querySelector(`[data-naru-rail="${RAIL_ALL}"]`) as HTMLElement);
  assert.deepEqual(selected, ['macro', RAIL_ALL]);
});

test('the names rail shows full names under Starred and Projects, with the same marks', () => {
  const selected: string[] = [];
  render(
    <SidebarProjectRail
      starred={[project('website', { isStarred: true })]}
      rest={[project('macro', { computerId: 'pc-2', computerName: 'RM' }), project('notes')]}
      selectedKey="website"
      activity={new Map([['macro', { running: true, waiting: false, unread: 3 }]])}
      unreadTotal={3}
      liftedId={null}
      railRef={{ current: null }}
      variant="names"
      onSelect={(key) => selected.push(key)}
      onCreateProject={() => {}}
      t={t}
    />,
  );
  const rail = document.querySelector('[data-naru="project-rail"]') as HTMLElement;
  assert.equal(rail.getAttribute('data-naru-rail-style'), 'names');
  assert.deepEqual([...rail.querySelectorAll('[data-naru-rail]')].map((el) => el.textContent?.replace(/\s+/g, ' ').trim()), ['All3', 'Wewebsite', 'MamacroRM3', 'Nonotes']);
  assert.ok(screen.getByText('Starred'));
  assert.ok(screen.getByText('Projects'));
  const macro = rail.querySelector('[data-naru-rail="macro"]') as HTMLElement;
  assert.ok(macro.querySelector('[data-naru="rail-working"]'));
  fireEvent.click(macro);
  assert.deepEqual(selected, ['macro']);
});
