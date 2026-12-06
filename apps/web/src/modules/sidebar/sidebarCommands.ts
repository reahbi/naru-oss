import { createContext, useContext } from 'react';

import type { Project } from '@/shared/types';

/**
 * naru (2026-12-01): what a window opened from inside the sidebar (the computer
 * button's "Add a computer") needs to start a chat — the projects and how to open
 * a new chat in one — without passing them down through every header component.
 */
export type SidebarCommands = {
  projects: Project[];
  selectedProject: Project | null;
  onNewSession: (project: Project) => void;
};

export const SidebarCommandsContext = createContext<SidebarCommands | null>(null);

/** Null outside the sidebar (a component tested on its own). */
export function useSidebarCommands(): SidebarCommands | null {
  return useContext(SidebarCommandsContext);
}
