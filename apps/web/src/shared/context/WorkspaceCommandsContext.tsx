import { createContext, useContext } from 'react';

import type { Project } from '@/shared/types';

export type WorkspaceCommands = {
  projects: Project[];
  /** The project open now, which a new schedule starts on. */
  selectedProject: Project | null;
  /** Opens a new conversation in a project. */
  startNewChat: (project: Project) => void;
  /** Shows the source-control tab. */
  showChanges: () => void;
};

/**
 * naru: what the chat needs from the workspace around it, so it does not reach
 * into the project-workspace module. Null when a screen renders the chat alone.
 */
export const WorkspaceCommandsContext = createContext<WorkspaceCommands | null>(null);

export function useWorkspaceCommands(): WorkspaceCommands | null {
  return useContext(WorkspaceCommandsContext);
}
