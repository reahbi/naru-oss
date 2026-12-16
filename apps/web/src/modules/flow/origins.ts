import { useMemo } from 'react';

import { useWorkspaceCommands } from '@/shared/context/WorkspaceCommandsContext';
import type { Project } from '@/shared/types';
import { sameWorktreePath, worktreeLabel } from '@/shared/worktreeProjects';
import { useMailbox } from '@/modules/mailbox';
import type { FlowDaySession } from '@/modules/flow/api';

/**
 * naru (2026-11-29, the flow shows where work came from): a row says when its session works in a git
 * worktree (and in which project, so [원본에 합치기] can be offered) and when it began from
 * the mailbox — a customer's question, or a rule that started it by itself. Both come
 * from lists the screen already holds (the projects, the hub's mailbox), so the flow API
 * stays as it is.
 */
export type SessionOrigin = {
  worktree: { name: string; project: Project } | null;
  mailbox: { label: string; title: string; auto: boolean } | null;
};

const NONE: SessionOrigin = { worktree: null, mailbox: null };

type OriginInput = Pick<FlowDaySession, 'sessionId' | 'projectPath'> & { workPath?: string | null };

export function originOf(session: OriginInput, projects: Project[], mailboxItems: Array<{ sessionId: string | null; label: string | null; kind: string | null; title: string; ruleId?: string | null }>): SessionOrigin {
  const folder = session.workPath ?? session.projectPath;
  const project = folder ? projects.find((item) => sameWorktreePath(item.fullPath, folder)) : undefined;
  const repository = project?.worktreeOf ? projects.find((item) => item.projectId === project.worktreeOf?.projectId) : undefined;
  const item = mailboxItems.find((entry) => entry.sessionId === session.sessionId);
  if (!project?.worktreeOf && !item) return NONE;
  return {
    worktree: project?.worktreeOf ? { name: repository ? worktreeLabel(project, repository) : project.displayName ?? '', project } : null,
    mailbox: item ? { label: item.label || item.kind || '', title: item.title, auto: Boolean(item.ruleId) } : null,
  };
}

export function useSessionOrigin(session: OriginInput | null | undefined): SessionOrigin {
  const projects = useWorkspaceCommands()?.projects;
  const mailbox = useMailbox();
  return useMemo(
    () => (session ? originOf(session, projects ?? [], mailbox?.items ?? []) : NONE),
    [session?.sessionId, session?.projectPath, session?.workPath, projects, mailbox?.items], // eslint-disable-line react-hooks/exhaustive-deps
  );
}

/**
 * Files a worktree session under its repository's project, as the sidebar nests worktrees
 * inside the repository: the map shows one "가게 홈페이지" with the worktree row marked,
 * not a second project named after the worktree.
 */
export function homeWorktreeSessions(sessions: FlowDaySession[], projects: Project[]): FlowDaySession[] {
  if (!projects.some((project) => project.worktreeOf)) return sessions;
  return sessions.map((session) => {
    if (!session.projectPath || session.workPath) return session;
    const project = projects.find((item) => sameWorktreePath(item.fullPath, session.projectPath));
    const repository = project?.worktreeOf ? projects.find((item) => item.projectId === project.worktreeOf?.projectId) : undefined;
    if (!repository) return session;
    return { ...session, workPath: session.projectPath, projectPath: repository.fullPath, projectId: repository.projectId, projectName: repository.displayName ?? session.projectName };
  });
}
