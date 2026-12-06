import { useEffect, useLayoutEffect, useRef } from 'react';

import type { Project, ProjectSession, SessionWithProvider } from '@/shared/types';
import { getAllSessions, projectSectionName } from '@/modules/sidebar/utils/sidebarProjectFormatting';
import { readCollapsedSections } from '@/modules/sidebar/utils/sidebarStoredPreferences';

/** One wheel notch moves one project; a spinning wheel or a trackpad sends many events for it. */
const SWITCH_COOLDOWN_MS = 140;

type ProjectTopSession = { project: Project; session: SessionWithProvider };

/**
 * The top session of the nearest project in that direction, in sidebar order.
 * Projects with no session and projects inside a folded section are passed over.
 * With no current project the walk starts from the matching end of the list.
 */
export function findAdjacentProjectTopSession(
  projects: Project[],
  currentProjectId: string | null | undefined,
  direction: 1 | -1,
  collapsedSections: ReadonlySet<string>,
): ProjectTopSession | null {
  const currentIndex = projects.findIndex((project) => project.projectId === currentProjectId);
  let index = currentIndex >= 0 ? currentIndex + direction : direction > 0 ? 0 : projects.length - 1;
  for (; index >= 0 && index < projects.length; index += direction) {
    const project = projects[index];
    // A starred project sits above the sections, so folding one does not hide it.
    if (!project.isStarred && collapsedSections.has(projectSectionName(project))) continue;
    const session = getAllSessions(project)[0];
    if (session) return { project, session };
  }
  return null;
}

type UseCtrlWheelProjectSwitchArgs = {
  projects: Project[];
  selectedProject: Project | null;
  selectedSession: ProjectSession | null;
  isSettingsOpen: boolean;
  onCloseSettings: () => void;
  onSessionSelect: (session: SessionWithProvider, projectId: string) => void;
};

/**
 * naru: Ctrl + wheel, anywhere in the app, opens the top session of the
 * previous/next project on this computer. Listens on the window in the capture
 * phase so the terminal, the editors and the chat's own scrolling never see the
 * event, and so the browser's Ctrl+wheel page zoom does not run.
 */
export function useCtrlWheelProjectSwitch(args: UseCtrlWheelProjectSwitchArgs) {
  const latest = useRef(args);
  useLayoutEffect(() => {
    latest.current = args;
  });
  const revealProjectId = useRef<string | null>(null);
  const selectedProjectId = args.selectedProject?.projectId;

  useEffect(() => {
    let controlHeld = false;
    let lastSwitchAt = Number.NEGATIVE_INFINITY;

    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Control') controlHeld = event.type === 'keydown';
    };
    const onBlur = () => {
      controlHeld = false;
    };
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.deltaY === 0) return;
      // Chromium reports a trackpad pinch as Ctrl + wheel with no key pressed.
      // An unfocused window never saw the key go down, so its Ctrl is taken as real.
      if (!controlHeld && document.hasFocus()) return;
      event.preventDefault();
      event.stopPropagation();

      const now = performance.now();
      if (now - lastSwitchAt < SWITCH_COOLDOWN_MS) return;

      const { projects, selectedProject, selectedSession, isSettingsOpen, onCloseSettings, onSessionSelect } = latest.current;
      // A confirmation or a viewer on top keeps the choice it is asking for.
      // Settings alone is a place the user can leave, so it closes on the way.
      const openModals = document.querySelectorAll('[aria-modal="true"]').length;
      if (openModals > (isSettingsOpen ? 1 : 0)) return;

      // The session's own project first: the selected project follows the route
      // a moment later, and the next notch may arrive before it does.
      const target = findAdjacentProjectTopSession(
        projects,
        selectedSession?.__projectId ?? selectedProject?.projectId,
        event.deltaY > 0 ? 1 : -1,
        readCollapsedSections(),
      );
      if (!target) return;

      lastSwitchAt = now;
      if (isSettingsOpen) onCloseSettings();
      revealProjectId.current = target.project.projectId;
      onSessionSelect(target.session, target.project.projectId);
    };

    window.addEventListener('wheel', onWheel, { capture: true, passive: false });
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKey, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('wheel', onWheel, { capture: true });
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', onKey, true);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  // A long list would leave the project just opened out of sight. Waits for a
  // frame because selecting a project also unfolds it.
  useEffect(() => {
    if (!selectedProjectId || revealProjectId.current !== selectedProjectId) return undefined;
    revealProjectId.current = null;
    const frame = requestAnimationFrame(() => {
      const row = [...document.querySelectorAll<HTMLElement>('[data-naru-project-row]')]
        .find((element) => element.dataset.naruProjectRow === selectedProjectId);
      row?.scrollIntoView({ block: 'start' });
    });
    return () => cancelAnimationFrame(frame);
  }, [selectedProjectId]);
}
