import { useMemo } from 'react';
import type { ReactNode } from 'react';

import { WorkspaceCommandsContext } from '@/shared/context/WorkspaceCommandsContext';
import { useProjectCommandState } from '@/modules/project-workspace/context/ProjectsStateContext';

/** Rendered by ProjectWorkspaceShell so the sidebar and the chat both reach the workspace's project state. */
export default function WorkspaceCommandsBridge({ children }: { children: ReactNode }) {
  const { projects, selectedProject, handleNewSession, setActiveTab } = useProjectCommandState();
  const value = useMemo(() => ({
    projects,
    selectedProject,
    startNewChat: handleNewSession,
    showChanges: () => setActiveTab('git'),
  }), [handleNewSession, projects, selectedProject, setActiveTab]);
  return <WorkspaceCommandsContext.Provider value={value}>{children}</WorkspaceCommandsContext.Provider>;
}
