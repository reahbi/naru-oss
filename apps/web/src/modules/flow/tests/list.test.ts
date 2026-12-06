import { describe, expect, it } from 'vitest';

import type { FlowDaySession, FlowStatus } from '@/modules/flow/api';
import { buildSections } from '@/modules/flow/FlowList';
import type { RowKind } from '@/modules/flow/layout';

// naru (2026-11-03): the flow view's status / time / topic lists.

const s = (id: string, status: FlowStatus, endedAt: string, extra: Partial<FlowDaySession> = {}): FlowDaySession => ({
  sessionId: id, provider: 'claude', title: id, archived: false, projectPath: '/p', projectId: 'p', projectName: 'p', status, waiting: null,
  turnCount: 1, firstStartedAt: endedAt, lastEndedAt: endedAt, latest: null, next: null, waitingFor: null, ...extra,
});
const labels = { status: (kind: RowKind) => kind as string, hour: (iso: string) => iso.slice(11, 13), newSessions: 'new' };
const rows = [
  s('a', 'idle', '2026-11-03T10:05:00Z'),
  s('b', 'mine', '2026-11-03T09:10:00Z'),
  s('c', 'running', '2026-11-03T10:30:00Z', { computerName: 'RM' }),
  s('d', 'idle', '2026-11-03T09:50:00Z'),
  s('e', 'idle', '2026-11-03T08:40:00Z', { waiting: 'confirm', waitingFor: 'B4로 갈까요?' }),
];

describe('flow list sections', () => {
  it('by status: your turn → to decide → running → waiting, newest first inside', () => {
    expect(buildSections('status', rows, null, labels).map((x) => [x.title, x.sessions.map((r) => r.sessionId)])).toEqual([
      ['mine', ['b']], ['decide', ['e']], ['running', ['c']], ['idle', ['a', 'd']],
    ]);
  });

  it('by time: newest first, one section per hour', () => {
    expect(buildSections('time', rows, null, labels).map((x) => [x.title, x.sessions.map((r) => r.sessionId)])).toEqual([
      ['10', ['c', 'a']], ['09', ['d', 'b']], ['08', ['e']],
    ]);
  });

  it('by topic: the grouping across projects, then sessions it has not seen yet', () => {
    const topics = { topics: [{ name: '배포', line: '앱 배포', sessionIds: ['a', 'c', 'gone'] }, { name: '빈 주제', line: '', sessionIds: ['gone'] }] };
    expect(buildSections('topic', rows, topics, labels).map((x) => [x.title, x.sessions.map((r) => r.sessionId)])).toEqual([
      ['배포', ['c', 'a']], ['new', ['d', 'b', 'e']],
    ]);
    expect(buildSections('topic', rows, null, labels).map((x) => x.title)).toEqual(['new']);
  });
});
