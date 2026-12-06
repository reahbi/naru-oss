import type { Project, SessionWithProvider } from '@/shared/types';
import type { FinishedSession } from '@/modules/sidebar/hooks/useComputerStatus';

export type FinishedItem = { row: FinishedSession; project: Project | null; session: SessionWithProvider };

/**
 * naru: a "Finished" row as something the sidebar can open — its project (same
 * folder on the same computer) and the session as the project list knows it,
 * or a bare one when that session's page is not loaded.
 */
export function toFinishedItem(row: FinishedSession, projects: Project[]): FinishedItem {
  const project = projects.find((candidate) => candidate.fullPath === row.projectPath && (candidate.computerId ?? null) === (row.computerId ?? null)) ?? null;
  const known = project?.sessions?.find((session) => String(session.id) === row.sessionId);
  const knownProvider = known?.__provider ?? known?.provider;
  const session = {
    ...(known ?? { id: row.sessionId, summary: row.title ?? undefined }),
    __provider: (typeof knownProvider === 'string' && knownProvider.trim()
      ? knownProvider
      : row.provider) as SessionWithProvider['__provider'],
    __projectId: project?.projectId,
  } as SessionWithProvider;
  return { row, project, session };
}
