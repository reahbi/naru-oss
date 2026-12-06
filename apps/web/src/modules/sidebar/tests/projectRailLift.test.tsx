import assert from 'node:assert/strict';

import { act, cleanup, render } from '@testing-library/react';
import type { TFunction } from 'i18next';
import { afterEach, beforeEach, test } from 'vitest';

import type { Project } from '@/shared/types';
import type { FinishedSession } from '@/modules/sidebar/hooks/useComputerStatus';
import SidebarProjectRail from '@/modules/sidebar/SidebarProjectRail';
import { useProjectRail } from '@/modules/sidebar/hooks/useProjectRail';

const t = ((key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key) as unknown as TFunction;

const project = (projectId: string, sessionIds: string[], extra: Partial<Project> = {}): Project => ({
  projectId,
  displayName: projectId,
  fullPath: `/work/${projectId}`,
  isStarred: false,
  sessions: sessionIds.map((id) => ({ id, summary: id, lastActivity: '2026-11-27T10:00:00Z' })),
  sessionMeta: { hasMore: false, total: sessionIds.length },
  ...extra,
}) as Project;

const PROJECTS = [
  project('star', ['s-star'], { isStarred: true }),
  project('a', ['s-a']),
  project('b', ['s-b']),
  project('tax', ['s-tax']),
];

type Status = { sessionsRunning: string[]; sessionsAwaitingApproval: string[]; sessionsFinishedUnread: FinishedSession[] };
const IDLE: Status = { sessionsRunning: [], sessionsAwaitingApproval: [], sessionsFinishedUnread: [] };

/** The rail is 200px tall; a seal is "visible" when its index puts it inside that. */
const SEAL_PX = 60;
let originalRect: typeof Element.prototype.getBoundingClientRect;
beforeEach(() => {
  localStorage.clear();
  originalRect = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function rect(this: Element) {
    if (this.getAttribute('data-naru') === 'project-rail') return { top: 0, bottom: 200, left: 0, right: 58, width: 58, height: 200, x: 0, y: 0, toJSON() {} } as DOMRect;
    const seals = [...document.querySelectorAll('[data-naru-rail]')];
    const index = seals.indexOf(this);
    const top = index * SEAL_PX;
    return { top, bottom: top + SEAL_PX - 4, left: 0, right: 58, width: 58, height: SEAL_PX - 4, x: 0, y: top, toJSON() {} } as DOMRect;
  };
});
afterEach(() => {
  Element.prototype.getBoundingClientRect = originalRect;
  cleanup();
});

function Harness({ status }: { status: Status }) {
  const rail = useProjectRail({
    projects: PROJECTS,
    sortedProjects: PROJECTS,
    selectedProject: null,
    selectedSessionId: null,
    activeSessions: new Set(),
    status,
    enabled: true,
  });
  return (
    <SidebarProjectRail
      starred={rail.starred}
      rest={rail.rest}
      selectedKey={rail.selectedKey}
      activity={rail.activity}
      unreadTotal={rail.unreadTotal}
      liftedId={rail.liftedId}
      railRef={rail.railRef}
      onSelect={rail.select}
      onCreateProject={() => {}}
      t={t}
    />
  );
}

const order = () => [...document.querySelectorAll('[data-naru-rail]')].map((el) => el.getAttribute('data-naru-rail'));

test('work in a project below the fold lifts it once to under the stars; one in view stays put', () => {
  // Seals: All(0) star(60) a(120) b(180, cut off at 200) tax(240, hidden).
  const view = render(<Harness status={IDLE} />);
  assert.deepEqual(order().slice(1), ['star', 'a', 'b', 'tax']);

  // "a" is in view: it starts working and does not move.
  act(() => view.rerender(<Harness status={{ ...IDLE, sessionsRunning: ['s-a'] }} />));
  assert.deepEqual(order().slice(1), ['star', 'a', 'b', 'tax']);

  // "tax" is out of view: it starts working and comes up under the stars, glowing.
  act(() => view.rerender(<Harness status={{ ...IDLE, sessionsRunning: ['s-a', 's-tax'] }} />));
  assert.deepEqual(order().slice(1), ['star', 'tax', 'a', 'b']);
  assert.ok(document.querySelector('[data-naru-rail="tax"] span')?.className.includes('ring-sky-500'));

  // When it finishes it is in view now, so it does not move again.
  act(() => view.rerender(<Harness status={{
    ...IDLE,
    sessionsRunning: ['s-a'],
    sessionsFinishedUnread: [{ sessionId: 's-tax', projectPath: '/work/tax', title: null, summary: null, provider: 'claude', finishedAt: '2026-11-27T11:00:00Z', outcome: 'done', state: 'idle' }],
  }} />));
  assert.deepEqual(order().slice(1), ['star', 'tax', 'a', 'b']);

  // The lift is remembered for the next start (per browser).
  assert.deepEqual(JSON.parse(localStorage.getItem([...Object.keys(localStorage)].find((key) => key.includes('projectRailRaised')) ?? '') ?? '[]'), ['tax']);
});

test('starred projects are never lifted, and nothing moves on the first look', () => {
  const view = render(<Harness status={{ ...IDLE, sessionsRunning: ['s-tax'] }} />);
  // Already running when the sidebar opened: not a new event.
  assert.deepEqual(order().slice(1), ['star', 'a', 'b', 'tax']);
  act(() => view.rerender(<Harness status={{ ...IDLE, sessionsRunning: ['s-tax', 's-star'] }} />));
  assert.deepEqual(order().slice(1), ['star', 'a', 'b', 'tax']);
});

test('the panel follows the opened session; a rail click holds until the next session opens', async () => {
  const { renderHook } = await import('@testing-library/react');
  const tree = project('a-wt', ['s-wt'], { worktreeOf: { projectId: 'a', branch: 'x' } });
  const all = [...PROJECTS, tree];
  const { result, rerender } = renderHook(
    ({ selected, sessionId }: { selected: Project | null; sessionId: string | null }) => useProjectRail({
      projects: all,
      sortedProjects: all,
      selectedProject: selected,
      selectedSessionId: sessionId,
      activeSessions: new Set(),
      status: IDLE,
      enabled: false,
    }),
    { initialProps: { selected: null as Project | null, sessionId: null as string | null } },
  );
  assert.equal(result.current.selectedKey, '__all__');

  rerender({ selected: PROJECTS[2], sessionId: 's-b' });
  assert.equal(result.current.selectedKey, 'b');
  assert.equal(result.current.railProject?.projectId, 'b');

  act(() => result.current.select('tax'));
  assert.equal(result.current.selectedKey, 'tax');
  rerender({ selected: PROJECTS[2], sessionId: 's-b' });
  assert.equal(result.current.selectedKey, 'tax', 'a re-render keeps the click');

  // A worktree session shows its repository.
  rerender({ selected: tree, sessionId: 's-wt' });
  assert.equal(result.current.selectedKey, 'a');
});
