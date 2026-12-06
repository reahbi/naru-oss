import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { Project } from '@/shared/types';
import { nestWorktreeProjects } from '@/shared/worktreeProjects';
import type { ComputerStatus } from '@/modules/sidebar/hooks/useComputerStatus';
import {
  RAIL_ALL,
  orderRailProjects,
  railActivity,
  railKeyBySession,
  railKeyOf,
  railKeyOfFinished,
  raiseProject,
} from '@/modules/sidebar/utils/projectRail';
import {
  readProjectRailRaised,
  readProjectRailSelected,
  writeProjectRailRaised,
  writeProjectRailSelected,
} from '@/modules/sidebar/utils/sidebarStoredPreferences';

/** How long a lifted project's seal glows. */
const LIFT_GLOW_MS = 2400;

type UseProjectRailArgs = {
  /** Every project the sidebar knows (worktrees included). */
  projects: Project[];
  /** The same, sorted for the sidebar: stars first in star order, then the fixed order. */
  sortedProjects: Project[];
  selectedProject: Project | null;
  selectedSessionId: string | null;
  activeSessions: ReadonlySet<string>;
  status: Pick<ComputerStatus, 'sessionsRunning' | 'sessionsAwaitingApproval' | 'sessionsFinishedUnread'>;
  /** False while the rail is not on screen (search, another tab): nothing is lifted then. */
  enabled: boolean;
};

/**
 * naru (2026-11-27): the project rail's state. The panel follows the session
 * you open (its project, or the repository of its worktree) and a rail click
 * shows another project without opening anything. When a session starts or
 * finishes in an unstarred project whose seal is out of the rail's view, that
 * project is lifted once to just under the stars; one already in view stays.
 */
export function useProjectRail({
  projects,
  sortedProjects,
  selectedProject,
  selectedSessionId,
  activeSessions,
  status,
  enabled,
}: UseProjectRailArgs) {
  const topLevel = useMemo(() => nestWorktreeProjects(projects, sortedProjects).topLevel, [projects, sortedProjects]);
  const topLevelIds = useMemo(() => new Set(topLevel.map((project) => project.projectId)), [topLevel]);

  const [raised, setRaised] = useState<string[]>(readProjectRailRaised);
  const raisedRef = useRef(raised);
  const { starred, rest } = useMemo(() => orderRailProjects(topLevel, raised), [topLevel, raised]);

  // The panel goes where the opened session lives, each time one is opened; a
  // rail click shows another project until the next session is opened.
  const followKey = railKeyOf(selectedProject, topLevelIds);
  const selectionToken = `${selectedSessionId ?? ''}|${followKey ?? ''}`;
  const [remembered] = useState<string | null>(readProjectRailSelected);
  const [picked, setPicked] = useState<{ key: string; token: string } | null>(null);
  const select = useCallback((key: string) => {
    setPicked({ key, token: selectionToken });
    writeProjectRailSelected(key);
  }, [selectionToken]);
  const wantedKey = picked && picked.token === selectionToken
    ? picked.key
    : followKey ?? picked?.key ?? remembered ?? RAIL_ALL;

  const runningIds = useMemo(
    () => new Set([...activeSessions, ...status.sessionsRunning]),
    [activeSessions, status.sessionsRunning],
  );
  const waitingIds = useMemo(() => new Set(status.sessionsAwaitingApproval), [status.sessionsAwaitingApproval]);
  const busyIds = useMemo(() => new Set([...runningIds, ...waitingIds]), [runningIds, waitingIds]);
  const activity = useMemo(
    () => railActivity(projects, topLevelIds, runningIds, waitingIds, status.sessionsFinishedUnread),
    [projects, runningIds, status.sessionsFinishedUnread, topLevelIds, waitingIds],
  );

  const railRef = useRef<HTMLElement>(null);
  const [liftedId, setLiftedId] = useState<string | null>(null);
  const seen = useRef<{ busy: Set<string>; finished: Set<string> } | null>(null);
  const finishedUnread = status.sessionsFinishedUnread;
  useEffect(() => {
    const finishedKey = (row: (typeof finishedUnread)[number]) => `${row.computerId ?? ''}:${row.sessionId}:${row.finishedAt}`;
    const finished = new Set(finishedUnread.map(finishedKey));
    const previous = seen.current;
    seen.current = { busy: busyIds, finished };
    const rail = railRef.current;
    if (!previous || !enabled || !rail) return;

    const startedIds = [...busyIds].filter((id) => !previous.busy.has(id));
    const endedRows = finishedUnread.filter((row) => !previous.finished.has(finishedKey(row)));
    if (startedIds.length === 0 && endedRows.length === 0) return;
    const keyBySession = railKeyBySession(projects, topLevelIds);
    const touched = [
      ...startedIds.map((id) => keyBySession.get(id)),
      ...endedRows.map((row) => railKeyOfFinished(row, projects, topLevelIds)),
    ].filter((key): key is string => Boolean(key));
    if (touched.length === 0) return;

    const box = rail.getBoundingClientRect();
    let next = raisedRef.current;
    let lifted: string | null = null;
    for (const key of touched) {
      const project = topLevel.find((candidate) => candidate.projectId === key);
      if (!project || project.isStarred) continue;
      const seal = [...rail.querySelectorAll('[data-naru-rail]')].find((element) => element.getAttribute('data-naru-rail') === key);
      if (!seal) continue;
      const rect = seal.getBoundingClientRect();
      if (rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1) continue;
      next = raiseProject(next, key);
      lifted = key;
    }
    if (!lifted) return;
    raisedRef.current = next;
    setRaised(next);
    writeProjectRailRaised(next);
    setLiftedId(lifted);
    // Under the stars is near the top: bring it into view if the rail was scrolled down.
    rail.scrollTo?.({ top: 0, behavior: 'smooth' });
  }, [busyIds, enabled, finishedUnread, projects, topLevel, topLevelIds]);

  useEffect(() => {
    if (!liftedId) return undefined;
    const timer = window.setTimeout(() => setLiftedId(null), LIFT_GLOW_MS);
    return () => window.clearTimeout(timer);
  }, [liftedId]);

  const railProject = wantedKey === RAIL_ALL ? null : topLevel.find((project) => project.projectId === wantedKey) ?? null;

  return {
    starred,
    rest,
    /** RAIL_ALL also when the remembered project is gone. */
    selectedKey: railProject ? wantedKey : RAIL_ALL,
    railProject,
    select,
    activity,
    busyIds,
    unreadTotal: status.sessionsFinishedUnread.length,
    liftedId,
    railRef,
  };
}
