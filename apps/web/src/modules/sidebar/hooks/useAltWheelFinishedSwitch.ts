import { useEffect, useLayoutEffect, useRef } from 'react';

import type { Project, ProjectSession, SessionWithProvider } from '@/shared/types';
import { revealSessionInSidebar } from '@/modules/sidebar/utils/revealSession';
import { getAllSessions } from '@/modules/sidebar/utils/sidebarProjectFormatting';

/** One wheel notch moves one session; a spinning wheel or a trackpad sends many events for it. */
const SWITCH_COOLDOWN_MS = 140;

type FinishedEntry = { project: Project; session: SessionWithProvider; endedAt: number };

/** The server's "where has it got to" field: `at` is when the session's last turn ended. */
type FlowLike = { status?: string; at?: string | null };

/**
 * Every session whose last turn has ended, most recently ended first — read
 * or not, so unlike the sidebar's "Finished" a session stays in after it has
 * been opened. Sessions in a turn (or waiting on the user) are left out.
 */
export function recentlyFinishedSessions(projects: Project[], busySessionIds: ReadonlySet<string>): FinishedEntry[] {
  const found: FinishedEntry[] = [];
  for (const project of projects) {
    for (const session of getAllSessions(project)) {
      const flow = (session as { flow?: FlowLike }).flow;
      const endedAt = flow?.at ? Date.parse(flow.at) : Number.NaN;
      if (Number.isNaN(endedAt) || flow?.status === 'running' || busySessionIds.has(String(session.id))) continue;
      found.push({ project, session, endedAt });
    }
  }
  return found.sort((a, b) => b.endedAt - a.endedAt);
}

/**
 * The session one step older (`1`) or newer (`-1`) than the one on screen.
 * From a session that is not in the list (still running, or nothing open)
 * either direction lands on the most recent one. No wrap at the ends.
 */
export function findAdjacentFinished(list: FinishedEntry[], currentSessionId: string | null | undefined, direction: 1 | -1): FinishedEntry | null {
  if (list.length === 0) return null;
  const index = list.findIndex((entry) => String(entry.session.id) === String(currentSessionId ?? ''));
  if (index < 0) return list[0];
  return list[index + direction] ?? null;
}

type UseAltWheelFinishedSwitchArgs = {
  projects: Project[];
  selectedSession: ProjectSession | null;
  /** Running or waiting on the user: not finished, whatever their last turn says. */
  busySessionIds: readonly string[];
  isSettingsOpen: boolean;
  onCloseSettings: () => void;
  onSessionSelect: (session: SessionWithProvider, projectId: string) => void;
};

/**
 * naru: Alt + wheel, anywhere in the app, walks the sessions in the order
 * their last turn ended — down for older, up for newer. The sibling of
 * Ctrl + wheel (projects): same capture-phase listener, so the terminal, the
 * editors and the chat's own scrolling never see the event.
 */
export function useAltWheelFinishedSwitch(args: UseAltWheelFinishedSwitchArgs) {
  const latest = useRef(args);
  useLayoutEffect(() => {
    latest.current = args;
  });

  useEffect(() => {
    let lastSwitchAt = Number.NEGATIVE_INFINITY;
    let usedWithAlt = false;

    const onWheel = (event: WheelEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.deltaY === 0) return;
      event.preventDefault();
      event.stopPropagation();
      usedWithAlt = true;

      const now = performance.now();
      if (now - lastSwitchAt < SWITCH_COOLDOWN_MS) return;

      const { projects, selectedSession, busySessionIds, isSettingsOpen, onCloseSettings, onSessionSelect } = latest.current;
      // A confirmation or a viewer on top keeps the choice it is asking for.
      // Settings alone is a place the user can leave, so it closes on the way.
      const openModals = document.querySelectorAll('[aria-modal="true"]').length;
      if (openModals > (isSettingsOpen ? 1 : 0)) return;

      const list = recentlyFinishedSessions(projects, new Set(busySessionIds.map(String)));
      const target = findAdjacentFinished(list, selectedSession?.id ? String(selectedSession.id) : null, event.deltaY > 0 ? 1 : -1);
      if (!target) return;

      lastSwitchAt = now;
      if (isSettingsOpen) onCloseSettings();
      onSessionSelect(target.session, target.project.projectId);
      // The list does not follow a selection on its own: show where this one went.
      revealSessionInSidebar(String(target.session.id), target.project.projectId);
    };
    // On Windows letting go of Alt on its own moves the focus to the browser's
    // menu. After a wheel that was ours, that release is ours too.
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key !== 'Alt' || !usedWithAlt) return;
      usedWithAlt = false;
      event.preventDefault();
    };
    const onBlur = () => {
      usedWithAlt = false;
    };

    window.addEventListener('wheel', onWheel, { capture: true, passive: false });
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('wheel', onWheel, { capture: true });
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', onBlur);
    };
  }, []);
}
