import { describe, expect, it } from 'vitest';

import type { FlowDaySession, FlowStatus } from '@/modules/flow/api';
import { buildFlowModel, needsUser, rowKind } from '@/modules/flow/layout';
import { rowLine } from '@/modules/flow/rows';

// naru (M10, specs/flow.md §8.2; 2026-11-10 강 지도): the map's order and folding.

const NOW = Date.parse('2026-11-02T14:00:00.000Z');
const hoursAgo = (hours: number) => new Date(NOW - hours * 3600_000).toISOString();

function session(id: string, status: FlowStatus, quietHours: number, extra: Partial<FlowDaySession> = {}): FlowDaySession {
  return {
    sessionId: id, provider: 'claude', title: id, archived: false, projectPath: '/p/a', projectId: 'pa', projectName: 'a',
    status, waiting: null, turnCount: 1, firstStartedAt: hoursAgo(quietHours + 1), lastEndedAt: hoursAgo(quietHours),
    latest: { index: 0, head: null, preview: `${id} preview`, endedAt: hoursAgo(quietHours), outcome: 'done' }, next: null, waitingFor: null, ...extra,
  };
}

const decide = (id: string, quietHours: number, extra: Partial<FlowDaySession> = {}) => session(id, 'idle', quietHours, { waiting: 'confirm', waitingFor: `${id}: B4로 갈까요?`, ...extra });

describe('flow map model', () => {
  it('reads a finished turn that asked something back as "to decide", and its question as the line', () => {
    const asked = decide('d', 1);
    expect(rowKind(asked)).toBe('decide');
    expect(needsUser(asked)).toBe(true);
    expect(rowLine(asked)).toBe('d: B4로 갈까요?');
    // No summary yet: the reply's preview stands in.
    expect(rowLine(decide('e', 1, { waitingFor: null }))).toBe('e preview');
    // A fragment of markup is not a line: the next readable text stands in.
    expect(rowLine(decide('f', 1, { waitingFor: '"">' }))).toBe('f preview');
    expect(rowKind(session('q', 'idle', 1))).toBe('idle');
    expect(needsUser(session('m', 'mine', 1))).toBe(true);
    expect(needsUser(session('r', 'running', 1))).toBe(false);
  });

  it('orders a project by what needs the user, keeps every moving row open and folds the quiet rest', () => {
    const model = buildFlowModel({
      sessions: [session('old', 'idle', 30), session('idle', 'idle', 1), session('run', 'running', 0.1), decide('ask', 3), session('mine', 'mine', 2), session('plan', 'scheduled', 5)],
      expanded: new Set(), localName: 'Mac',
    });
    const [project] = model.computers[0].projects;
    expect(project.sessions.map((item) => item.sessionId)).toEqual(['mine', 'ask', 'run', 'plan', 'idle', 'old']);
    expect(project.visible.map((item) => item.sessionId)).toEqual(['mine', 'ask', 'run', 'plan']);
    expect(project.folded.map((item) => item.sessionId)).toEqual(['idle', 'old']);
    expect(project.foldable).toBe(2);
    expect(model.counts).toEqual({ sessions: 6, mine: 1, decide: 1, running: 1, limit: 0, scheduled: 1, quiet: 2 });
    expect(model.multipleComputers).toBe(false);

    const open = buildFlowModel({ sessions: project.sessions, expanded: new Set([project.key]), localName: 'Mac' });
    expect(open.computers[0].projects[0].visible).toHaveLength(6);
    expect(open.computers[0].projects[0].open).toBe(true);
    const all = buildFlowModel({ sessions: project.sessions, expanded: new Set(), expandAll: true, localName: 'Mac' });
    expect(all.computers[0].projects[0].folded).toHaveLength(0);
  });

  it('shows the latest session of a project where nothing moves, so no project goes blank', () => {
    const model = buildFlowModel({ sessions: [session('older', 'idle', 6), session('newer', 'idle', 2), session('oldest', 'idle', 9)], expanded: new Set(), localName: 'Mac' });
    const [project] = model.computers[0].projects;
    expect(project.visible.map((item) => item.sessionId)).toEqual(['newer']);
    expect(project.folded.map((item) => item.sessionId)).toEqual(['older', 'oldest']);
  });

  it('keeps another computer on the map above this one, folded like any other', () => {
    const remote = (id: string, status: FlowStatus) => session(id, status, 1, { computerId: 'rm', computerName: 'RM', projectPath: '/r/macro', projectName: 'macro' });
    const quietOnly = buildFlowModel({ sessions: [session('a', 'idle', 1), remote('r1', 'idle'), remote('r0', 'idle')], expanded: new Set(), localName: 'Mac' });
    // A computer with only quiet sessions stays, showing its latest one.
    expect(quietOnly.computers.map((item) => item.name)).toEqual(['RM', 'Mac']);
    const quietProject = quietOnly.computers[0].projects[0];
    expect(quietProject.visible).toHaveLength(1);
    expect(quietProject.foldable).toBe(1);

    const busy = buildFlowModel({
      sessions: [session('a', 'idle', 1), remote('r1', 'running'), remote('r2', 'mine'), remote('r3', 'running'), remote('r5', 'idle')],
      expanded: new Set(), localName: 'Mac',
    });
    expect(busy.multipleComputers).toBe(true);
    const rm = busy.computers[0].projects[0];
    expect(rm.visible.map((item) => item.sessionId)).toEqual(['r2', 'r1', 'r3']);
    expect(rm.foldable).toBe(1);
    expect(busy.computers[0].counts.running).toBe(2);
  });

  it('puts projects that wait on the user first, then moving ones, then the newest', () => {
    const model = buildFlowModel({
      sessions: [
        session('a1', 'idle', 0.5),
        session('b1', 'running', 1, { projectPath: '/p/b', projectName: 'b' }),
        decide('c1', 4, { projectPath: '/p/c', projectName: 'c' }),
      ],
      expanded: new Set(), localName: 'Mac',
    });
    expect(model.computers[0].projects.map((item) => item.name)).toEqual(['c', 'b', 'a']);
  });
});
