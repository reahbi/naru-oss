import assert from 'node:assert/strict';

import { cleanup, render } from '@testing-library/react';
import type { TFunction } from 'i18next';
import { afterEach, test } from 'vitest';

import type { Project, SessionWithProvider } from '@/shared/types';
import SidebarFinished from '@/modules/sidebar/SidebarFinished';
import SidebarWorkingNow from '@/modules/sidebar/SidebarWorkingNow';
import type { ComputerStatus, FinishedSession } from '@/modules/sidebar/hooks/useComputerStatus';

/**
 * naru (2026-11-04): the top "Working now" and "Finished" groups show the same
 * flow line as the project list (the user could not find it there): title, then
 * the line, the project name small beside the title. "To decide" stays orange,
 * the line wraps to two lines with the whole text on hover, and it follows a
 * `session_flow` change (new `projects` props) without a reload.
 */

const t = ((key: string, options?: Record<string, unknown>) => String(options?.defaultValue ?? key)
  .replace(/{{(\w+)}}/g, (_match, name: string) => String(options?.[name] ?? ''))) as unknown as TFunction;
const NOW = new Date(2026, 10, 4, 10, 0);
const LONG = '로그인 화면의 토큰 갱신을 고치고 테스트 열두 개를 다시 돌린 뒤 실패한 두 개의 원인을 찾는 중';

const project = (sessions: Array<Record<string, unknown>>) => ({
  projectId: 'p1',
  name: 'repo',
  fullPath: '/repo',
  displayName: 'naru-scratch',
  sessions: sessions.map((session) => ({ __provider: 'claude', ...session })),
}) as unknown as Project;

const status = (running: string[], awaiting: string[] = []): ComputerStatus => ({
  pendingApprovals: awaiting.length,
  runningSessions: running.length,
  sessionsAwaitingApproval: awaiting,
  sessionsRunning: running,
  sessionsFinishedUnread: [],
});

const working = (projects: Project[], running: string[], awaiting: string[] = []) => (
  <SidebarWorkingNow
    projects={projects}
    activeSessions={new Set()}
    status={status(running, awaiting)}
    selectedSessionId={null}
    currentTime={NOW}
    onSessionSelect={() => {}}
    t={t}
  />
);

const finishedRow = (sessionId: string): FinishedSession => ({
  sessionId,
  projectPath: '/repo',
  title: null,
  summary: '요약 전문',
  provider: 'claude',
  finishedAt: '2026-11-04T00:55:00Z',
  outcome: 'done',
  state: 'idle',
});

const lineOf = (container: HTMLElement, sessionId: string) => container.querySelector(`[data-naru-session="${sessionId}"] [data-naru="session-flow-line"]`);

afterEach(() => cleanup());

test('Working now: title, then the line (two lines, whole text on hover), project beside the title', () => {
  const view = render(working([project([{ id: 'run', summary: '토큰 갱신', flow: { lineKind: 'running', lineText: LONG } }])], ['run']));
  const row = view.container.querySelector('[data-naru-session="run"]') as HTMLElement;
  const line = lineOf(view.container, 'run') as HTMLElement;
  assert.equal(line.textContent, `Working: ${LONG}`);
  assert.ok(line.className.includes('line-clamp-2'));
  assert.equal(line.getAttribute('title'), `Working: ${LONG}`);
  // Title row first, then the line; the project name sits on the title row.
  const titleRow = line.previousElementSibling as HTMLElement;
  assert.deepEqual([...titleRow.children].map((child) => child.textContent), ['토큰 갱신', 'naru-scratch']);
  assert.equal(row.textContent, `토큰 갱신naru-scratchWorking: ${LONG}`);
});

test('Working now: 정할 것 is orange, and the line follows a session_flow change without a reload', () => {
  const before = project([{ id: 'ask', summary: '배포', flow: { lineKind: 'status', lineText: '빌드 끝' } }]);
  const view = render(working([before], ['ask']));
  assert.equal(lineOf(view.container, 'ask')?.textContent, '빌드 끝');

  // useProjectsState replaces only that row's `flow` on `session_flow`.
  const after = project([{ id: 'ask', summary: '배포', flow: { lineKind: 'decide', lineText: 'main에 배포할지' } }]);
  view.rerender(working([after], ['ask']));
  const line = lineOf(view.container, 'ask') as HTMLElement;
  assert.equal(line.textContent, 'To decide: main에 배포할지');
  assert.equal(line.getAttribute('data-flow-tone'), 'decide');
  assert.ok(line.className.includes('text-orange-600'));
});

test('Working now: a session without a line keeps the old two rows (title, project)', () => {
  const view = render(working([project([{ id: 'old', summary: '옛 컴퓨터' }])], ['old']));
  assert.equal(lineOf(view.container, 'old'), null);
  assert.equal(view.container.querySelector('[data-naru-session="old"]')?.textContent, '옛 컴퓨터naru-scratch');
});

test('Finished: title with project and age beside it, then the line; no line keeps the old layout', () => {
  const projects = [project([
    { id: 'done', summary: '끝난 일', flow: { lineKind: 'status', lineText: LONG } },
    { id: 'plain', summary: '줄 없는 일' },
  ])];
  const view = render(
    <SidebarFinished
      projects={projects}
      finished={[finishedRow('done'), finishedRow('plain')]}
      currentTime={new Date('2026-11-04T01:00:00Z')}
      selectedSessionId={null}
      onSessionSelect={() => {}}
      onMarkRead={() => {}}
      t={t}
    />,
  );
  const line = lineOf(view.container, 'done') as HTMLElement;
  assert.equal(line.textContent, LONG);
  assert.ok(line.className.includes('line-clamp-2'));
  assert.equal(line.getAttribute('title'), LONG);
  const titleRow = line.previousElementSibling as HTMLElement;
  assert.equal(titleRow.firstElementChild?.textContent, '끝난 일');
  assert.ok(titleRow.textContent?.includes('naru-scratch') && titleRow.textContent.includes('5m'), 'project and age on the title row');

  assert.equal(lineOf(view.container, 'plain'), null);
  assert.ok(view.container.querySelector('[data-naru-session="plain"]')?.textContent?.startsWith('줄 없는 일naru-scratch'));
});
