import { memo } from 'react';

import { QUICK_ASK_EVENT } from '@/modules/command-palette';
import { COMPOSER_VOICE_TOGGLE_EVENT } from '@/modules/chat/composer/VoiceRecordingBar';
import { resolveQuickAskProject, useQuickAskProjectId } from '@/shared/quickAskTarget';
import { closeSettingsIfOpen, useShortcut } from '@/shared/shortcuts';
import { useProjectCommandState } from '@/modules/project-workspace/context/ProjectsStateContext';

/** The chat's message box, wherever the chat is mounted. */
const composerInput = () =>
  [...document.querySelectorAll<HTMLTextAreaElement>('textarea[data-slot="prompt-input-textarea"]')]
    .find((textarea) => textarea.offsetParent !== null) ?? null;

/**
 * naru: the workspace-wide keys that are not about moving between sessions
 * (those live with the sidebar) — a new chat, the message box, Settings and
 * the list of shortcuts. Rendered by ProjectWorkspaceShell; draws nothing.
 */
function WorkspaceShortcuts() {
  const { selectedProject, projects, handleNewSession, openSettings, setActiveTab } = useProjectCommandState();
  const [quickAskProjectId] = useQuickAskProjectId();

  // In the project on screen; from the first screen, where none is, in the
  // project quick ask (Alt+Space) writes to.
  useShortcut('newChat', () => {
    const project = selectedProject ?? resolveQuickAskProject(projects, quickAskProjectId);
    if (project) handleNewSession(project);
  });

  // The message box only takes the cursor while the Chat tab is showing.
  // A timer, not an animation frame: frames stop while the window is covered
  // by another one, and the key is pressed blind as often as not.
  useShortcut('focusComposer', () => {
    setActiveTab('chat');
    const focus = (triesLeft: number) => {
      const input = composerInput();
      if (input) {
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      } else if (triesLeft > 0) {
        window.setTimeout(() => focus(triesLeft - 1), 60);
      }
    };
    window.setTimeout(() => focus(5), 0);
  }, Boolean(selectedProject));

  // Dictate from anywhere in the workspace: switch to Chat if another tab is
  // showing, or open the quick-ask box in voice mode from the first screen.
  // When CommandPalette is open its own `voiceInput` handler sits on top and
  // handles the key first; any other modal keeps focus to itself.
  useShortcut('voiceInput', () => {
    if (document.querySelector('[aria-modal="true"]')) return;
    if (selectedProject) {
      setActiveTab('chat');
      window.dispatchEvent(new CustomEvent(COMPOSER_VOICE_TOGGLE_EVENT));
      return;
    }
    window.dispatchEvent(new CustomEvent(QUICK_ASK_EVENT, { detail: { toggle: false, voice: true } }));
  });

  // The same key shuts it again.
  useShortcut('openSettings', () => {
    if (!closeSettingsIfOpen()) openSettings();
  });

  useShortcut('shortcutsHelp', () => openSettings('shortcuts'));

  return null;
}

export default memo(WorkspaceShortcuts);
