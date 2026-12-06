import type { Project, SessionWithProvider } from '@/shared/types';
import type { FinishedSession } from '@/modules/sidebar/hooks/useComputerStatus';
import { toFinishedItem } from '@/modules/sidebar/utils/finishedItems';
import { getAllSessions, getSessionTime } from '@/modules/sidebar/utils/sidebarProjectFormatting';

/**
 * naru (2026-11-27): the sidebar's project rail — every computer's projects in
 * one column, starred ones first in the order they were starred, the rest in a
 * fixed order. A project whose work starts or ends while it sits below the fold
 * is lifted once to just under the stars; nothing else moves on its own.
 */

/** The rail's first button: every project as the old list. */
export const RAIL_ALL = '__all__';

/** How many lifted projects are remembered (older lifts fall back to their own place). */
export const RAIL_RAISED_LIMIT = 24;

/** "Recently finished" looks back this far. */
export const RECENT_DONE_WINDOW_MS = 24 * 60 * 60 * 1000;
export const RECENT_DONE_LIMIT = 5;

/** Up to two letters for a project's seal: "naru-android" → "NA", "mainbridge" → "Ma", "나루 문서" → "나루". */
export function railInitials(name: string): string {
  const parts = String(name ?? '')
    .replace(/[^\p{L}\p{N}\s._·-]/gu, ' ')
    .split(/[\s._·-]+/)
    .filter(Boolean);
  if (parts.length === 0) return '?';
  const first = [...parts[0]];
  if (/[ㄱ-힝]/.test(first[0])) return first.slice(0, 2).join('');
  if (parts.length === 1) return `${first[0].toUpperCase()}${first[1] ?? ''}`;
  return `${first[0]}${[...parts[1]][0]}`.toUpperCase();
}

/**
 * The rail's two groups. `projects` is already sorted for the sidebar (stars
 * first, in star order); the unstarred keep that order except the lifted ones,
 * which come first, the latest lift on top.
 */
export function orderRailProjects(projects: readonly Project[], raised: readonly string[]): { starred: Project[]; rest: Project[] } {
  const starred = projects.filter((project) => project.isStarred);
  const unstarred = projects.filter((project) => !project.isStarred);
  const byId = new Map(unstarred.map((project) => [project.projectId, project]));
  const lifted: Project[] = [];
  for (const id of raised) {
    const project = byId.get(id);
    if (project && !lifted.includes(project)) lifted.push(project);
  }
  return { starred, rest: [...lifted, ...unstarred.filter((project) => !lifted.includes(project))] };
}

/** `raised` with `projectId` on top. */
export function raiseProject(raised: readonly string[], projectId: string, limit = RAIL_RAISED_LIMIT): string[] {
  return [projectId, ...raised.filter((id) => id !== projectId)].slice(0, limit);
}

/** The rail entry a project belongs to: a worktree sits under its repository. */
export function railKeyOf(project: Project | null | undefined, topLevelIds: ReadonlySet<string>): string | null {
  if (!project) return null;
  const parent = project.worktreeOf?.projectId;
  if (parent && topLevelIds.has(parent)) return parent;
  return project.projectId;
}

const sameFolder = (project: Project, row: FinishedSession) =>
  project.fullPath === row.projectPath && (project.computerId ?? null) === (row.computerId ?? null);

export type RailActivity = { running: boolean; waiting: boolean; unread: number };

/** Per rail entry: a session working, one waiting on the user, and how many finished unread. */
export function railActivity(
  projects: readonly Project[],
  topLevelIds: ReadonlySet<string>,
  runningIds: ReadonlySet<string>,
  waitingIds: ReadonlySet<string>,
  finishedUnread: readonly FinishedSession[],
): Map<string, RailActivity> {
  const activity = new Map<string, RailActivity>();
  const entry = (key: string) => {
    let found = activity.get(key);
    if (!found) {
      found = { running: false, waiting: false, unread: 0 };
      activity.set(key, found);
    }
    return found;
  };
  for (const project of projects) {
    const key = railKeyOf(project, topLevelIds);
    if (!key) continue;
    for (const session of project.sessions ?? []) {
      const id = String(session.id);
      if (waitingIds.has(id)) entry(key).waiting = true;
      else if (runningIds.has(id)) entry(key).running = true;
    }
  }
  for (const row of finishedUnread) {
    const key = railKeyOf(projects.find((project) => sameFolder(project, row)), topLevelIds);
    if (key) entry(key).unread += 1;
  }
  return activity;
}

/** The rail entry of a session id, or of a finished row's folder. */
export function railKeyBySession(projects: readonly Project[], topLevelIds: ReadonlySet<string>): Map<string, string> {
  const keys = new Map<string, string>();
  for (const project of projects) {
    const key = railKeyOf(project, topLevelIds);
    if (!key) continue;
    for (const session of project.sessions ?? []) keys.set(String(session.id), key);
  }
  return keys;
}

export function railKeyOfFinished(row: FinishedSession, projects: readonly Project[], topLevelIds: ReadonlySet<string>): string | null {
  return railKeyOf(projects.find((project) => sameFolder(project, row)), topLevelIds);
}

export type RecentDoneItem = {
  sessionId: string;
  session: SessionWithProvider;
  project: Project | null;
  /** When its last turn ended (the finished row's time, else the session's last activity). */
  finishedAt: string;
  unread: boolean;
  outcome: 'done' | 'failed' | 'aborted';
  computerName?: string;
  /** Present for an unread one: the server's row, whose summary is the tooltip. */
  row?: FinishedSession;
};

/**
 * "Recently finished": the sessions whose turn ended in the last day, newest
 * first — the unread ones the server reports, and the ones already opened,
 * which the server no longer lists and which are read from the sessions'
 * last activity. Working or waiting sessions are under "Working now" instead.
 */
export function recentDoneItems({
  projects,
  finishedUnread,
  busyIds,
  now,
  limit = RECENT_DONE_LIMIT,
  windowMs = RECENT_DONE_WINDOW_MS,
}: {
  projects: readonly Project[];
  finishedUnread: readonly FinishedSession[];
  busyIds: ReadonlySet<string>;
  now: Date;
  limit?: number;
  windowMs?: number;
}): RecentDoneItem[] {
  const items = new Map<string, RecentDoneItem>();
  for (const row of finishedUnread) {
    if (busyIds.has(row.sessionId)) continue;
    const { project, session } = toFinishedItem(row, projects as Project[]);
    items.set(row.sessionId, {
      sessionId: row.sessionId,
      session,
      project,
      finishedAt: row.finishedAt,
      unread: true,
      outcome: row.outcome,
      computerName: row.computerName ?? project?.computerName,
      row,
    });
  }
  const oldest = now.getTime() - windowMs;
  for (const project of projects) {
    for (const session of getAllSessions(project)) {
      const id = String(session.id);
      if (busyIds.has(id) || items.has(id)) continue;
      const at = getSessionTime(session);
      const time = Date.parse(at);
      if (!Number.isFinite(time) || time < oldest) continue;
      items.set(id, {
        sessionId: id,
        session: { ...session, __projectId: project.projectId } as SessionWithProvider,
        project,
        finishedAt: at,
        unread: false,
        outcome: 'done',
        computerName: project.computerName,
      });
    }
  }
  return [...items.values()]
    .sort((a, b) => (Date.parse(b.finishedAt) || 0) - (Date.parse(a.finishedAt) || 0))
    .slice(0, limit);
}
