import { useShortcut, useShortcutSettingsState } from '@/shared/shortcuts';
import type { Project, SessionWithProvider } from '@/shared/types';
import type { FinishedSession } from '@/modules/sidebar/hooks/useComputerStatus';
import { toFinishedItem } from '@/modules/sidebar/utils/finishedItems';
import { getSessionProvider } from '@/modules/sidebar/utils/sidebarProjectFormatting';
import { revealSessionInSidebar } from '@/modules/sidebar/utils/revealSession';

type UseSidebarShortcutsArgs = {
  /** The sidebar's "Finished" list, newest first. */
  finished: FinishedSession[];
  /** Sessions waiting for an approval or an answer. */
  awaitingSessionIds: readonly string[];
  projects: Project[];
  selectedSessionId: string | null;
  isSettingsOpen: boolean;
  onCloseSettings: () => void;
  onSessionSelect: (session: SessionWithProvider, projectId: string) => void;
  onMarkRead: (sessionId: string) => void;
  sidebarVisible: boolean;
  onSetSidebarVisible: (visible: boolean) => void;
  onGoHome?: () => void;
};

/**
 * The session after the one on screen among those waiting on the user, in
 * sidebar order and round again from the top: a waiting session stays waiting
 * until it is answered, so the key has to walk past it.
 */
export function nextAwaitingSession(
  projects: Project[],
  awaitingSessionIds: readonly string[],
  selectedSessionId: string | null,
): { session: SessionWithProvider; projectId: string } | null {
  const awaiting = new Set(awaitingSessionIds.map(String));
  if (awaiting.size === 0) return null;
  const found: Array<{ session: SessionWithProvider; projectId: string }> = [];
  for (const project of projects) {
    for (const session of project.sessions ?? []) {
      if (!awaiting.has(String(session.id))) continue;
      found.push({
        session: { ...session, __provider: getSessionProvider(session) } as SessionWithProvider,
        projectId: project.projectId,
      });
    }
  }
  if (found.length === 0) return null;
  const current = found.findIndex((entry) => String(entry.session.id) === selectedSessionId);
  const next = found[(current + 1) % found.length];
  return String(next.session.id) === selectedSessionId ? null : next;
}

/**
 * naru: the keys that move between sessions from anywhere in the app. They
 * live with the sidebar because it knows what finished, what is waiting and
 * how to open a session, and it is mounted even while collapsed.
 */
export function useSidebarShortcuts({
  finished,
  awaitingSessionIds,
  projects,
  selectedSessionId,
  isSettingsOpen,
  onCloseSettings,
  onSessionSelect,
  onMarkRead,
  sidebarVisible,
  onSetSidebarVisible,
  onGoHome,
}: UseSidebarShortcutsArgs) {
  useShortcutSettingsState(isSettingsOpen, onCloseSettings);

  // The top of "Finished", passing over the one on screen. Opening marks it
  // read, so pressing again walks the whole list until nothing is left.
  useShortcut('nextFinished', () => {
    const next = finished.find((row) => row.sessionId !== selectedSessionId);
    if (!next) return;
    const { session, project } = toFinishedItem(next, projects);
    onMarkRead(next.sessionId);
    onSessionSelect(session, project?.projectId ?? '');
    revealSessionInSidebar(next.sessionId, project?.projectId);
  });

  useShortcut('nextNeedsYou', () => {
    const next = nextAwaitingSession(projects, awaitingSessionIds, selectedSessionId);
    if (!next) return;
    onSessionSelect(next.session, next.projectId);
    revealSessionInSidebar(String(next.session.id), next.projectId);
  });

  // Opening a session is a history entry, so these are the browser's Back and
  // Forward; the desktop app has no keys of its own for them.
  useShortcut('sessionBack', () => window.history.back());
  useShortcut('sessionForward', () => window.history.forward());

  useShortcut('toggleSidebar', () => onSetSidebarVisible(!sidebarVisible));
  useShortcut('goHome', () => onGoHome?.(), Boolean(onGoHome));
}
