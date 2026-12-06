import { useCallback, useSyncExternalStore } from 'react';

import { readUserPreference, subscribeToUserPreferences, writeUserPreference } from '@/shared/userSettings';

/**
 * naru: where the desktop app's quick ask (Alt+Space) sends — a project the
 * user picks in Settings > Work, stored with the other preferences so every
 * device of this computer agrees. Unset means the project named "search" on
 * this computer, the user's place for general questions; when that is missing
 * too, the open project (then the one used last).
 */
export const QUICK_ASK_DEFAULT_PROJECT_NAME = 'search';

type QuickAskPreference = { projectId?: unknown };

export type QuickAskCandidate = {
  projectId: string;
  displayName?: string;
  name?: string;
  fullPath?: string;
  computerId?: string;
};

export function readQuickAskProjectId(): string | null {
  const stored = readUserPreference<QuickAskPreference>('quickAsk', {});
  return typeof stored?.projectId === 'string' && stored.projectId ? stored.projectId : null;
}

export function writeQuickAskProjectId(projectId: string | null): void {
  writeUserPreference('quickAsk', { projectId: projectId || null });
}

/** The stored project id (null = the default), kept current across tabs and devices. */
export function useQuickAskProjectId(): [string | null, (projectId: string | null) => void] {
  const projectId = useSyncExternalStore(subscribeToUserPreferences, readQuickAskProjectId, readQuickAskProjectId);
  const setProjectId = useCallback((next: string | null) => writeQuickAskProjectId(next), []);
  return [projectId, setProjectId];
}

const lastPathPart = (fullPath: string | undefined) => (fullPath ?? '').split(/[\\/]/).filter(Boolean).pop() ?? '';

/** This computer's project named "search" (by its name or its folder). */
export function isDefaultQuickAskProject(project: QuickAskCandidate): boolean {
  if (project.computerId) return false;
  const wanted = QUICK_ASK_DEFAULT_PROJECT_NAME;
  return [project.displayName, project.name, lastPathPart(project.fullPath)]
    .some((value) => typeof value === 'string' && value.toLowerCase() === wanted);
}

/** The project the setting points at: the stored one, else this computer's "search", else none. */
export function resolveQuickAskProject<T extends QuickAskCandidate>(projects: T[], storedProjectId: string | null): T | null {
  if (storedProjectId) {
    const stored = projects.find((project) => project.projectId === storedProjectId);
    if (stored) return stored;
  }
  return projects.find(isDefaultQuickAskProject) ?? null;
}
