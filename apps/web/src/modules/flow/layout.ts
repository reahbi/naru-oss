import type { FlowDaySession, FlowStatus } from '@/modules/flow/api';

/**
 * naru (M10, docs/specs/flow.md §8.2): the map's model — computer → project →
 * session, sorted by what needs the user first.
 *
 * 2026-11-10 (flow river map; goal: readable content in the middle): the map became a list on a
 * river instead of boxes on a canvas, so this file no longer places nodes. Each
 * project keeps every session that needs the user or is moving (a question or
 * approval, a decision handed back, running, a limit wait, a schedule) open, and
 * folds the quiet rest into one "잔잔한 물 n" line; a project with nothing moving
 * still shows its latest session, so no project goes blank.
 */

/** How a row reads: `decide` is an idle session whose last turn asked something back (the lists' "정할 것"). */
export type RowKind = 'mine' | 'decide' | 'running' | 'limit' | 'scheduled' | 'idle';

export const STATUS_ORDER: Record<FlowStatus, number> = { mine: 0, running: 1, limit: 2, scheduled: 3, idle: 4 };
/** The order rows stand in a project: what waits on the user first, then what moves, then the quiet. */
export const ROW_ORDER: Record<RowKind, number> = { mine: 0, decide: 1, running: 2, limit: 3, scheduled: 4, idle: 5 };

export const LOCAL_COMPUTER = 'local';

export function rowKind(session: FlowDaySession): RowKind {
  if (session.status === 'idle' && session.waiting === 'confirm') return 'decide';
  return session.status;
}

/** A row that waits on the user: a question or approval, or a decision handed back. */
export const needsUser = (session: FlowDaySession) => {
  const kind = rowKind(session);
  return kind === 'mine' || kind === 'decide';
};

/** Rows that stay open in a folded project. */
/**
 * 2026-11-29 (just finished): a quiet row whose last turn finished well a moment ago gets a
 * "끝" ("done") mark, so a boat that just came in reads as done rather than as one more quiet line.
 */
export const FRESH_DONE_MS = 20 * 60_000;

export function isFreshDone(session: FlowDaySession, now = Date.now()): boolean {
  if (session.done || rowKind(session) !== 'idle' || session.latest?.outcome !== 'done') return false;
  const ended = Date.parse(session.latest.endedAt);
  return Number.isFinite(ended) && now - ended >= 0 && now - ended < FRESH_DONE_MS;
}

/** Rows that stay open in a folded project: anything moving or waiting, and a boat that just came in. */
export const isActive = (session: FlowDaySession) => rowKind(session) !== 'idle' || isFreshDone(session);

export type Counts = { sessions: number; mine: number; decide: number; running: number; limit: number; scheduled: number; quiet: number };

const emptyCounts = (): Counts => ({ sessions: 0, mine: 0, decide: 0, running: 0, limit: 0, scheduled: 0, quiet: 0 });

function addTo(counts: Counts, session: FlowDaySession) {
  counts.sessions += 1;
  const kind = rowKind(session);
  if (kind === 'idle') counts.quiet += 1;
  else counts[kind] += 1;
}

export type ProjectGroup = {
  key: string;
  computerId: string;
  projectId: string | null;
  projectPath: string | null;
  name: string;
  sessions: FlowDaySession[];
  visible: FlowDaySession[];
  folded: FlowDaySession[];
  /** How many sessions fold when the project is closed (shown as "잔잔한 물 n" or "접기"). */
  foldable: number;
  open: boolean;
  /** Questions and approvals waiting (the old "내 차례"). */
  mine: number;
  running: number;
  counts: Counts;
  lastEndedAt: string;
};

export type ComputerGroup = {
  id: string;
  name: string;
  isLocal: boolean;
  projects: ProjectGroup[];
  mine: number;
  running: number;
  counts: Counts;
};

export type FlowModel = { computers: ComputerGroup[]; multipleComputers: boolean; counts: Counts };

const byUrgency = (a: FlowDaySession, b: FlowDaySession) =>
  ROW_ORDER[rowKind(a)] - ROW_ORDER[rowKind(b)] || b.lastEndedAt.localeCompare(a.lastEndedAt);

export const projectKey = (computerId: string, projectPath: string | null) => `${computerId}|${projectPath ?? ''}`;

/** Groups a day's sessions into computers and projects and folds the quiet ones (see the file comment). */
export function buildFlowModel(input: {
  sessions: FlowDaySession[];
  /** Projects whose folded sessions are open. */
  expanded: ReadonlySet<string>;
  /** Every project open (the header's quiet count). */
  expandAll?: boolean;
  localName: string;
}): FlowModel {
  const computers = new Map<string, ComputerGroup>();
  const total = emptyCounts();
  for (const session of input.sessions) {
    const computerId = session.computerId ?? LOCAL_COMPUTER;
    let computer = computers.get(computerId);
    if (!computer) {
      computer = { id: computerId, name: session.computerName ?? input.localName, isLocal: computerId === LOCAL_COMPUTER, projects: [], mine: 0, running: 0, counts: emptyCounts() };
      computers.set(computerId, computer);
    }
    const key = projectKey(computerId, session.projectPath);
    let project = computer.projects.find((item) => item.key === key);
    if (!project) {
      project = { key, computerId, projectId: session.projectId, projectPath: session.projectPath, name: session.projectName ?? '—', sessions: [], visible: [], folded: [], foldable: 0, open: false, mine: 0, running: 0, counts: emptyCounts(), lastEndedAt: '' };
      computer.projects.push(project);
    }
    project.sessions.push(session);
    addTo(project.counts, session);
    addTo(computer.counts, session);
    addTo(total, session);
    if (session.status === 'mine') { project.mine += 1; computer.mine += 1; }
    if (session.status === 'running') { project.running += 1; computer.running += 1; }
    if (session.lastEndedAt > project.lastEndedAt) project.lastEndedAt = session.lastEndedAt;
  }

  for (const computer of computers.values()) {
    for (const project of computer.projects) {
      project.sessions.sort(byUrgency);
      const active = project.sessions.filter(isActive);
      // Nothing moving: the latest session still shows what the project was about.
      const shown = active.length ? active : project.sessions.slice(0, 1);
      project.foldable = project.sessions.length - shown.length;
      project.open = (input.expandAll || input.expanded.has(project.key)) && project.foldable > 0;
      project.visible = project.open ? project.sessions : shown;
      project.folded = project.open ? [] : project.sessions.filter((session) => !shown.includes(session));
    }
    computer.projects.sort((a, b) => {
      const urgency = (project: ProjectGroup) => (project.counts.mine + project.counts.decide ? 0 : project.counts.running ? 1 : 2);
      return urgency(a) - urgency(b) || b.lastEndedAt.localeCompare(a.lastEndedAt);
    });
  }

  // Every computer that worked that day stays on the map (2026-11-03: another computer's work had disappeared from it).
  // §8.2: other computers sit right above this one.
  const list = [...computers.values()];
  list.sort((a, b) => Number(a.isLocal) - Number(b.isLocal) || a.name.localeCompare(b.name));
  return { computers: list, multipleComputers: list.length > 1, counts: total };
}
