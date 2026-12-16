import { useCallback, useSyncExternalStore } from 'react';

import { readUserPreference, subscribeToUserPreferences, writeUserPreference } from '@/shared/userSettings';

/**
 * naru: where the desktop app's quick ask (Alt+Space) sends — a project the
 * user picks in Settings > Work, stored with the other preferences so every
 * device of this computer agrees. Unset means the open project (then the one
 * used last).
 */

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

/** The project the setting points at; null when none is chosen or the chosen one is gone. */
export function resolveQuickAskProject<T extends QuickAskCandidate>(projects: T[], storedProjectId: string | null): T | null {
  if (!storedProjectId) return null;
  return projects.find((project) => project.projectId === storedProjectId) ?? null;
}
