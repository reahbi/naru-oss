import { useEffect, useRef } from 'react';

import { usePaletteOpsRegister } from '@/modules/command-palette';
import { writeSelectedProvider } from '@/shared/selectedProvider';
import { useProjectCommandState, useProjectEffectsState } from '@/modules/project-workspace/context/ProjectsStateContext';
import { revealSessionInSidebar } from '@/modules/sidebar/utils/revealSession';
import type { LLMProvider, ProjectWorkspaceShellProps } from '@/shared/types';
import { playSpeech } from '@/modules/voice-reply';

declare global {
  interface Window {
    /** naru desktop app: open a session in place (deck second press, notification click). */
    __naruOpenSession?: (sessionId: unknown) => boolean;
  }
}

/** Headless controller rendered by ProjectWorkspaceShell to register palette operations and handle service-worker navigation messages. */
export default function ProjectEffects({
  navigate,
}: Pick<ProjectWorkspaceShellProps, 'navigate'>) {
  const {
    openSettings,
    refreshProjectsSilently,
    setActiveTab,
    setSidebarOpen,
  } = useProjectEffectsState();
  const { projects } = useProjectCommandState();
  const projectsRef = useRef(projects);
  projectsRef.current = projects;

  usePaletteOpsRegister({
    openSettings,
    refreshProjects: refreshProjectsSilently,
  });

  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
      return undefined;
    }

    const handleServiceWorkerMessage = (event: MessageEvent) => {
      const message = event.data;
      if (!message || message.type !== 'notification:navigate') {
        return;
      }

      if (typeof message.provider === 'string' && message.provider.trim()) {
        writeSelectedProvider(message.provider as LLMProvider);
      }

      setActiveTab('chat');
      setSidebarOpen(false);

      // naru: navigate once the project list is fresh — a session started
      // elsewhere since the last refresh would otherwise open as an empty chat.
      void refreshProjectsSilently().catch(() => {}).finally(() => {
        if (typeof message.sessionId === 'string' && message.sessionId) {
          navigate(`/session/${message.sessionId}`);
          // naru (M5): "voice reply ready" push — play it.
          if (typeof message.speechId === 'string' && message.speechId) void playSpeech(message.speechId);
          return;
        }
        navigate('/');
      });
    };

    navigator.serviceWorker.addEventListener('message', handleServiceWorkerMessage);

    return () => {
      navigator.serviceWorker.removeEventListener('message', handleServiceWorkerMessage);
    };
  }, [navigate, refreshProjectsSilently, setActiveTab, setSidebarOpen]);

  // naru (M15, deck.md §6.5): the desktop app opens a session here instead of reloading the
  // page (about 1 s → 0.05 s on d3). The chat follows the URL at once; the sidebar's row is
  // scrolled into view, again once the project list is fresh (a session started elsewhere
  // shows up only then). Without this hook (older server, signed out) the app reloads.
  useEffect(() => {
    const open = (sessionId: unknown) => {
      if (typeof sessionId !== 'string' || !sessionId) return false;
      const reveal = () => {
        const project = projectsRef.current.find((candidate) => candidate.sessions?.some((session) => session.id === sessionId));
        revealSessionInSidebar(sessionId, project?.projectId);
      };
      setActiveTab('chat');
      setSidebarOpen(false);
      navigate(`/session/${sessionId}`);
      reveal();
      void refreshProjectsSilently().catch(() => {}).finally(() => window.setTimeout(reveal, 0));
      return true;
    };
    window.__naruOpenSession = open;
    return () => {
      if (window.__naruOpenSession === open) delete window.__naruOpenSession;
    };
  }, [navigate, refreshProjectsSilently, setActiveTab, setSidebarOpen]);

  return null;
}
