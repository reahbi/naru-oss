import type { ArchivedSessionListItem, Project } from '@/shared/types';
import { LOCAL_COMPUTER_ID } from '@/shared/naruComputer';

/**
 * naru: which project's archive opens focused when entering the Archive tab
 * directly (rather than from a specific project row's archive button).
 * On desktop the left project rail decides which project is being looked at
 * even before a session inside it is clicked; mobile has no rail so it falls
 * back to the open session's project. Remote-computer projects have no rows
 * in this computer's archive, so they open the full list instead.
 */
export function resolveArchiveFocusKey(options: {
  isMobile: boolean;
  railProject: Pick<Project, 'projectId' | 'computerId'> | null;
  selectedProject: Pick<Project, 'projectId' | 'computerId'> | null;
}): string | null {
  const candidate = options.isMobile ? options.selectedProject : options.railProject;
  if (!candidate) return null;
  if (candidate.computerId && candidate.computerId !== LOCAL_COMPUTER_ID) return null;
  return candidate.projectId;
}

/** naru: the Archive tab's per-project groups (SidebarArchiveGroups). */
export type ArchivedSessionGroup = {
  key: string;
  projectId: string | null;
  projectDisplayName: string;
  projectPath: string | null;
  computerName?: string;
  sessions: ArchivedSessionListItem[];
  latestActivity: string | null;
};

/** The archive group a session belongs to: its project, or its folder when no project row exists. */
export const archiveGroupKey = (session: Pick<ArchivedSessionListItem, 'projectId' | 'projectPath' | 'sessionId' | 'computerId'>) => {
  if (session.projectId) return session.projectId;
  if (session.projectPath) {
    return session.computerId && session.computerId !== LOCAL_COMPUTER_ID
      ? `${session.computerId}:${session.projectPath}`
      : session.projectPath;
  }
  return `session:${session.sessionId}`;
};

/** Groups the archive by project, keeping each group's sessions in the order they came (newest first). */
export function groupArchivedSessionsByProject(sessions: ArchivedSessionListItem[]): ArchivedSessionGroup[] {
  const groups = new Map<string, ArchivedSessionGroup>();

  for (const session of sessions) {
    const key = archiveGroupKey(session);
    const existingGroup = groups.get(key);

    if (existingGroup) {
      existingGroup.sessions.push(session);
      if (!existingGroup.latestActivity || (session.lastActivity && session.lastActivity > existingGroup.latestActivity)) {
        existingGroup.latestActivity = session.lastActivity;
      }
      continue;
    }

    groups.set(key, {
      key,
      projectId: session.projectId,
      projectDisplayName: session.projectDisplayName,
      projectPath: session.projectPath,
      computerName: session.computerName,
      sessions: [session],
      latestActivity: session.lastActivity,
    });
  }

  return [...groups.values()].sort((groupA, groupB) => {
    const a = groupA.latestActivity ?? '';
    const b = groupB.latestActivity ?? '';
    return b.localeCompare(a);
  });
}

/** "November" this year, "December 2025" before it, in the screen's language. */
export function archiveMonthLabel(dateString: string | null, currentTime: Date, language: string): string {
  if (!dateString) return '';
  const date = new Date(dateString);
  if (Number.isNaN(date.getTime())) return '';
  const sameYear = date.getFullYear() === currentTime.getFullYear();
  return new Intl.DateTimeFormat(language || undefined, sameYear ? { month: 'long' } : { year: 'numeric', month: 'long' }).format(date);
}
