import type { CodexSpeed } from '@shared/codexSpeed';
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ChangeEvent,
  ClipboardEvent,
  Dispatch,
  FormEvent,
  KeyboardEvent,
  MouseEvent,
  SetStateAction,
  TouchEvent,
} from 'react';
import { useDropzone } from 'react-dropzone';
import { useTranslation } from 'react-i18next';

import { api, ApiRequestError } from '@/shared/api';
import {
  MAX_ATTACHMENT_COUNT,
  MAX_ATTACHMENT_SIZE_BYTES,
  MAX_ATTACHMENT_SIZE_LABEL,
  PROVIDER_PERMISSION_PREFERENCE_KEYS,
} from '@/shared/constants';
import { readUserPreference, subscribeToUserPreferences, writeUserPreference } from '@/shared/userSettings';
import { PROJECTS_CHANGED_EVENT } from '@/shared/naruComputer';
import { useUiPreferenceOr } from '@/shared/context/UiPreferencesContext';
import {
  canStartInWorktree,
  getStartInWorktree,
  getStartInWorktreeName,
  getStartInWorktreeOverride,
  resetStartInWorktree,
} from '@/shared/startInWorktree';
import { filesFromDropEvent } from '@/shared/droppedFiles';
import { providerCanSteer } from '@/shared/utils';
import type { CommandModalPayload, CostCommandData, HelpCommandData, MarkSessionProcessing, ModelCommandData, QueuedDraft, StatusCommandData,QueuedSendOptions,ChatAttachment,ChatMessage,PendingPermissionRequest,PermissionMode,SessionEstablishedContext,Project,ProjectSession,LLMProvider,SlashCommand } from '@/shared/types';
import { grantClaudeToolPermission } from '@/modules/chat/utils/chatPermissions';
// naru (specs/file-transfer.md P3): shrinks oversized images before sending
// them and reports upload progress.
import { uploadAttachmentFiles } from '@/modules/chat/utils/attachmentUpload';
import {
  appendQueuedMessage,
  clearQueuedMessage,
  hydrateChatDrafts,
  readDraftFiles,
  readDraftText,
  readQueuedMessage,
  SESSION_RUN_STARTED_EVENT,
  subscribeToChatDrafts,
  writeDraftFiles,
  writeDraftText,
  writeQueuedMessage,
} from '@/shared/chatDrafts';
import { escapeRegExp } from '@/modules/chat/utils/chatFormatting';
import { useFileMentions } from '@/modules/chat/hooks/useFileMentions';
import { useInputHistory } from '@/modules/chat/hooks/useInputHistory';
import { useSlashCommands } from '@/modules/chat/hooks/useSlashCommands';
import { COMPOSER_ADD_EVENT, type ComposerAddDetail } from '@/shared/composerEvents';
import { COMPOSER_SEND_EVENT, takeComposerExtras, type ComposerExtras } from '@/shared/composerExtras';
import { autoCompactSendOption } from '@/shared/autoCompactOverrides';

type UseChatComposerStateArgs = {
  selectedProject: Project | null;
  selectedSession: ProjectSession | null;
  currentSessionId: string | null;
  provider: LLMProvider;
  permissionMode: PermissionMode | string;
  cyclePermissionMode: () => void;
  resolvePermissionModeForProvider: (provider: LLMProvider, requestedMode: PermissionMode | string) => PermissionMode;
  /**
   * Model every send and command carries: the open session's model when there
   * is one, otherwise the user's per-provider selection. Undefined while the
   * screen does not know it yet; the server then picks the chat's recorded
   * model or the Settings default.
   */
  currentProviderModel: string | undefined;
  currentProviderEffort: string;
  currentCodexSpeed?: CodexSpeed;
  currentClaudeFast?: boolean;
  isLoading: boolean;
  canAbortSession: boolean;
  tokenBudget: Record<string, unknown> | null;
  sendMessage: (message: unknown) => void;
  sendByCtrlEnter?: boolean;
  onSessionProcessing?: MarkSessionProcessing;
  /**
   * Invoked with the freshly allocated session id when the user sends the
   * first message of a brand-new conversation. The backend allocates the id
   * via POST /api/providers/sessions BEFORE the websocket send, so the id is
   * stable for the conversation's whole lifetime — the consumer navigates to
   * /session/:id and records it as the current session.
   */
  onSessionEstablished?: (sessionId: string, context: SessionEstablishedContext) => void;
  onFileOpen?: (filePath: string, diffInfo?: unknown) => void;
  onShowSettings?: () => void;
  scrollToBottom: () => void;
  addMessage: (msg: ChatMessage) => void;
  setIsUserScrolledUp: (isScrolledUp: boolean) => void;
  setPendingPermissionRequests: Dispatch<SetStateAction<PendingPermissionRequest[]>>;
  /** naru (T7-1): quiet next-step hint accepted with `→` in an empty composer. */
  promptHint?: string | null;
};

type MentionableFile = {
  name: string;
  path: string;
};

/** One outstanding `chat.steer` send, queued per-session in `pendingSteerRef`. */
type PendingSteer = {
  sessionId: string;
  content: string;
  attachments: File[];
  uploadedAttachments: unknown[];
  options: QueuedSendOptions;
};

type CommandExecutionResult = {
  type: 'builtin' | 'custom';
  action?: string;
  data?: any;
  content?: string;
  hasBashCommands?: boolean;
  hasFileIncludes?: boolean;
};





type SubmitOptions = {
  /**
   * Send the text as a chat message even when it starts with "/" (or is
   * "help"). Set only for the re-submit of a custom command's expanded body:
   * like the Claude Code CLI, that body is never read as a command again, so a
   * body that opens with its own or another command's name cannot loop or
   * run that command instead of being sent.
   */
  skipCommandInterception?: boolean;
  /**
   * How to send while a turn is running (upstream #1449): after the turn,
   * after the next tool call (steer), or now (interrupt). Defaults to 'queue'.
   */
  mode?: ComposerSendMode;
};

const createFakeSubmitEvent = () => {
  return { preventDefault: () => undefined } as unknown as FormEvent<HTMLFormElement>;
};

/**
 * How the composer's Send action behaves while a turn is already in flight.
 * `queue` (the pre-existing behaviour) waits for the turn to finish; `steer`
 * folds the message into the running turn at its next tool boundary via
 * `chat.steer`; `interrupt` aborts the running turn and starts a new one via
 * `chat.send` with `options.interrupt: true`. Idle sends are unaffected by
 * this and always behave like `queue`'s direct-send fallback.
 */
export type ComposerSendMode = 'queue' | 'steer' | 'interrupt';

/**
 * naru (one-settings): kept with the user's other settings (`composerSendMode`),
 * so the choice made on one computer's screen is the one every computer's
 * screen uses. It used to be a localStorage key of its own, which made it
 * differ per computer the app was showing.
 */
const readStoredSendMode = (): ComposerSendMode => {
  const raw = readUserPreference<unknown>('composerSendMode', 'queue');
  return raw === 'steer' || raw === 'interrupt' ? raw : 'queue';
};

const writeStoredSendMode = (mode: ComposerSendMode): void => {
  writeUserPreference('composerSendMode', mode);
};

// Matches server `isImageAttachmentDescriptor`: SVG is routed as a file
// attachment so client optimistic counts stay aligned with transcript rows.
const isImageAttachment = (attachment: ChatAttachment) => {
  if (attachment.mimeType === 'image/svg+xml') return false;
  if (attachment.mimeType?.startsWith('image/')) return true;
  return /\.(gif|jpe?g|png|webp)$/i.test(attachment.path || attachment.name || '');
};


const restoreQueuedDraft = (sessionKey: string): QueuedDraft | null => {
  const saved = readQueuedMessage(sessionKey);
  return saved
    ? {
        content: saved.content,
        attachments: [],
        uploadedAttachments: saved.attachments ?? saved.images,
        options: saved.options,
      }
    : null;
};

// Whether the card already shows this stored queued message. Send options are
// not compared: the card does not show them.
const showsQueuedMessage = (card: QueuedDraft, stored: QueuedDraft): boolean => (
  card.content === stored.content
  && JSON.stringify(card.uploadedAttachments ?? []) === JSON.stringify(stored.uploadedAttachments ?? [])
);

// Whether a stored queued message is the card's message with more added after
// it (by this tab or another one), rather than a different message: only then
// do the card's browser files still belong to it. A card holds browser files
// only for attachments it uploaded, and every upload gets its own descriptor,
// so the stored message must start with the card's descriptors.
const extendsQueuedMessage = (card: QueuedDraft, stored: QueuedDraft): boolean => {
  const cardUploads = card.uploadedAttachments ?? [];
  const storedUploads = stored.uploadedAttachments ?? [];
  return JSON.stringify(storedUploads.slice(0, cardUploads.length)) === JSON.stringify(cardUploads);
};

const getNotificationSessionSummary = (
  selectedSession: ProjectSession | null,
  fallbackInput: string,
): string | null => {
  const sessionSummary = selectedSession?.summary || selectedSession?.name || selectedSession?.title;
  if (typeof sessionSummary === 'string' && sessionSummary.trim()) {
    const normalized = sessionSummary.replace(/\s+/g, ' ').trim();
    return normalized.length > 80 ? `${normalized.slice(0, 77)}...` : normalized;
  }

  const normalizedFallback = fallbackInput.replace(/\s+/g, ' ').trim();
  if (!normalizedFallback) {
    return null;
  }

  return normalizedFallback.length > 80 ? `${normalizedFallback.slice(0, 77)}...` : normalizedFallback;
};

/**
 * Enter that CONFIRMS an IME candidate must not also submit.
 *
 * `event.isComposing` alone is not enough: Safari fires `compositionend` BEFORE the confirming
 * Enter's `keydown`, so the flag is already `false` by the time the handler runs. Chrome and
 * Firefox fire it after, which is why the naive guard looks correct on those two and the bug
 * reads as Safari-only. A tight window after `compositionend` covers it — that sequence is
 * synchronous (microseconds), while a human pressing Enter a second time takes >= 100ms and
 * never lands inside it.
 */
const SAFARI_IME_RACE_WINDOW_MS = 30;

export function useChatComposerState({
  selectedProject,
  selectedSession,
  currentSessionId,
  provider,
  permissionMode,
  cyclePermissionMode,
  resolvePermissionModeForProvider,
  currentProviderModel,
  currentProviderEffort,
  currentCodexSpeed,
  currentClaudeFast,
  isLoading,
  canAbortSession,
  tokenBudget,
  sendMessage,
  sendByCtrlEnter,
  onSessionProcessing,
  onSessionEstablished,
  onFileOpen,
  onShowSettings,
  scrollToBottom,
  addMessage,
  setIsUserScrolledUp,
  setPendingPermissionRequests,
  promptHint = null,
}: UseChatComposerStateArgs) {
  const { t } = useTranslation('chat');
  // Only `claude` supports `chat.steer` server-side (see providerCanSteer).
  // Gates every steer entry point below: the persisted/keyboard send mode,
  // handleSubmit's own steer branch, and the composer/queued-card UI passed
  // back to the caller.
  const canSteer = providerCanSteer(provider);
  // The composer text together with the chat scope it belongs to. They are one
  // state rather than a value plus a ref because they have to move in lockstep:
  // on a session switch there is one commit where the scope has already changed
  // while the text has not, and anything that persisted the text in that commit
  // would write the previous session's message into the new session's draft.
  // A ref cannot express this — React evaluates a state updater eagerly, so a
  // ref set inside one is already ahead by the time the effects run.
  //
  // Restored synchronously from the draft mirror so a reload shows what was
  // being typed on the first paint rather than after the drafts request lands.
  /**
   * The already-sent message the composer is currently replacing, or null.
   *
   * Holds the anchor rather than the message, because that is all the send
   * needs and it keeps a stale message object from being captured while the
   * transcript refreshes underneath the composer.
   */
  const [editingAnchorId, setEditingAnchorId] = useState<string | null>(null);

  const [inputState, setInputState] = useState<{ scope: string | null; value: string }>(() => {
    if (typeof window === 'undefined') {
      return { scope: null, value: '' };
    }
    const initialScope = selectedSession?.id || currentSessionId
      || (selectedProject ? `project:${selectedProject.projectId}` : null);
    return {
      scope: initialScope,
      value: initialScope ? readDraftText(initialScope) : '',
    };
  });
  const input = inputState.value;
  // naru (2026-12-14): staged attachments (files / screenshots) travel with their
  // draft scope just like text, so moving to another project or session keeps
  // what was staged here and never bleeds it into the new conversation.
  const [attachedFilesState, setAttachedFilesState] = useState<{ scope: string | null; files: File[] }>(() => {
    if (typeof window === 'undefined') {
      return { scope: null, files: [] };
    }
    const initialScope = selectedSession?.id || currentSessionId
      || (selectedProject ? `project:${selectedProject.projectId}` : null);
    return {
      scope: initialScope,
      files: initialScope ? readDraftFiles(initialScope) : [],
    };
  });
  const attachedFiles = attachedFilesState.files;
  const setAttachedFiles = useCallback(
    (next: File[] | ((previous: File[]) => File[])) => {
      const scope = draftScopeRef.current;
      setAttachedFilesState((previous) => {
        const base = previous.scope === scope ? previous.files : (scope ? readDraftFiles(scope) : []);
        const files = typeof next === 'function' ? next(base) : next;
        if (scope) {
          writeDraftFiles(scope, files);
        }
        return { scope, files };
      });
    },
    [],
  );
  const [fileErrors, setFileErrors] = useState<Map<string, string>>(new Map());
  // naru (specs/file-transfer.md P3): 0..100 while attachments are going up,
  // null when nothing is uploading. A phone photo used to go up with no sign
  // that anything was happening until it finished or failed.
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  // Wrapped so every exit — success, failure, early return — clears the bar.
  const uploadWithProgress = useCallback(async (files: File[], computerId?: string): Promise<unknown[]> => {
    try {
      return await uploadAttachmentFiles(files, computerId, setUploadProgress);
    } finally {
      setUploadProgress(null);
    }
  }, []);
  const [isTextareaExpanded, setIsTextareaExpanded] = useState(false);
  const [commandModalPayload, setCommandModalPayload] = useState<CommandModalPayload | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const inputHighlightRef = useRef<HTMLDivElement>(null);
  const textareaLineHeightRef = useRef<number | null>(null);
  const lastAutosizedInputRef = useRef<string | null>(null);
  const defaultStartInWorktree = useUiPreferenceOr('defaultStartInWorktree', false);
  const permissionModeOverrideRef = useRef<PermissionMode | null>(null);
  const skipWorktreeOverrideRef = useRef(false);
  const handleSubmitRef = useRef<
    ((
      event: FormEvent<HTMLFormElement> | MouseEvent | TouchEvent | KeyboardEvent<HTMLTextAreaElement>,
      queuedSubmission?: QueuedDraft,
      submitOptions?: SubmitOptions,
    ) => Promise<void>) | null
  >(null);
  const inputValueRef = useRef(input);
  // naru (M17 §15.4): what this send takes along besides the composer (the side view's memo batch).
  const extrasRef = useRef<ComposerExtras | null>(null);
  const selectedProjectId = selectedProject?.projectId;
  // Prefer the stable backend-allocated id (selectedSession.id) but fall back
  // to currentSessionId for a just-established session that hasn't been
  // handed back to the parent's `selectedSession` prop yet.
  const sessionKey = selectedSession?.id || currentSessionId || null;
  // The chat scope a draft belongs to: the open session, or the project for a
  // chat that has not been sent yet and so has no session id. Drafts used to be
  // keyed by project alone, so every session in a project shared one draft.
  const draftScope = sessionKey ?? (selectedProjectId ? `project:${selectedProjectId}` : null);
  const draftScopeRef = useRef(draftScope);
  draftScopeRef.current = draftScope;
  // Composition is tracked on `window` in the capture phase rather than on the textarea, so a
  // composition that starts in one field and ends after focus moves still closes cleanly.
  const isComposingRef = useRef(false);
  const lastCompositionEndAtRef = useRef(0);

  useEffect(() => {
    const onStart = () => {
      isComposingRef.current = true;
    };
    const onEnd = () => {
      isComposingRef.current = false;
      lastCompositionEndAtRef.current = performance.now();
    };
    // `blur` does not bubble, but a capture-phase listener on `window` still sees it on the way
    // down — otherwise a composition abandoned by clicking away would stay open forever.
    const onBlur = () => {
      isComposingRef.current = false;
    };
    window.addEventListener('compositionstart', onStart, true);
    window.addEventListener('compositionend', onEnd, true);
    window.addEventListener('blur', onBlur, true);
    return () => {
      window.removeEventListener('compositionstart', onStart, true);
      window.removeEventListener('compositionend', onEnd, true);
      window.removeEventListener('blur', onBlur, true);
    };
  }, []);

  const setInput = useCallback<Dispatch<SetStateAction<string>>>((next) => {
    setInputState((previous) => ({
      scope: draftScopeRef.current,
      value: typeof next === 'function' ? next(previous.value) : next,
    }));
  }, []);
  const sessionKeyRef = useRef(sessionKey);
  sessionKeyRef.current = sessionKey;

  // Recall writes go through the same pair of stores a send reads: the state
  // (for the render) and inputValueRef (so an immediate Enter submits the
  // recalled text, not a stale value).
  const setInputFromHistory = useCallback((value: string) => {
    setInput(value);
    inputValueRef.current = value;
  }, [setInput]);
  const { recordSentMessage, handleHistoryKeyDown } = useInputHistory({
    setInput: setInputFromHistory,
    textareaRef,
    scope: draftScope,
  });

  const [queuedDraft, setQueuedDraft] = useState<QueuedDraft | null>(() => {
    if (typeof window === 'undefined' || !sessionKey) {
      return null;
    }
    return restoreQueuedDraft(sessionKey);
  });
  // Which session the in-memory `queuedDraft` belongs to, so editing or
  // deleting the card clears that session's queued message. On a session
  // switch there is one commit where `sessionKey` already points at the new
  // session while `queuedDraft` still holds the old session's draft.
  const queuedDraftSessionRef = useRef<string | null>(sessionKey);
  // Mirrors `queuedDraft` for handleSteerRejected's merge below, which needs
  // its current in-memory File[] list but must not itself change identity on
  // every queue/edit/clear — it is a dependency of the websocket subscription
  // effect in useChatRealtimeHandlers, and `queuedDraft` changes far more
  // often than that effect should tear down and resubscribe.
  const queuedDraftRef = useRef(queuedDraft);
  useEffect(() => {
    queuedDraftRef.current = queuedDraft;
  }, [queuedDraft]);

  // The last mode the user picked (keyboard shortcut or split-button menu),
  // shown as the split button's primary action and persisted across reloads.
  const [rawSendMode, setSendModeState] = useState<ComposerSendMode>(() => readStoredSendMode());
  const setSendMode = useCallback((mode: ComposerSendMode) => {
    setSendModeState(mode);
    writeStoredSendMode(mode);
  }, []);
  // Follows a choice made on another computer's screen (or before the settings loaded).
  useEffect(() => subscribeToUserPreferences(() => setSendModeState(readStoredSendMode())), []);
  // A `steer` choice persisted from a session on a different provider (or
  // from before this provider lost steer support) must not carry over to one
  // that can't fold messages into a running turn — every attempt there would
  // get STEER_UNSUPPORTED. Falls back to `queue`; `interrupt` is unaffected,
  // since aborting-and-resending works for every provider.
  const sendMode = !canSteer && rawSendMode === 'steer' ? 'queue' : rawSendMode;

  // A `chat.steer` sent but not yet acked or rejected by the server. Each
  // session keeps its own FIFO queue (not a single slot) because a second
  // steer can be sent for the same session before the first one's ack or
  // rejection comes back; `chat_steered`/`STEER_UNSUPPORTED`/`RUN_IN_PROGRESS`
  // always resolve the OLDEST outstanding steer for that session, mirroring
  // the order the server folds them in.
  const pendingSteerRef = useRef<Map<string, PendingSteer[]>>(new Map());

  const handleBuiltInCommand = useCallback(
    (result: CommandExecutionResult) => {
      const { action, data } = result;
      switch (action) {
        case 'help':
          setCommandModalPayload({
            kind: 'help',
            data: (data || {}) as HelpCommandData,
          });
          break;

        case 'models':
          setCommandModalPayload({
            kind: 'models',
            data: (data || {}) as ModelCommandData,
          });
          break;

        case 'cost': {
          setCommandModalPayload({
            kind: 'cost',
            data: (data || {}) as CostCommandData,
          });
          break;
        }

        case 'status': {
          setCommandModalPayload({
            kind: 'status',
            data: (data || {}) as StatusCommandData,
          });
          break;
        }

        case 'memory':
          if (data.error) {
            addMessage({
              type: 'assistant',
              content: `Warning: ${data.message}`,
              timestamp: Date.now(),
            });
          } else {
            addMessage({
              type: 'assistant',
              content: `${data.message}\n\nPath: \`${data.path}\``,
              timestamp: Date.now(),
            });
            if (data.exists && onFileOpen) {
              onFileOpen(data.path);
            }
          }
          break;

        case 'config':
          onShowSettings?.();
          break;

        default:
          console.warn('Unknown built-in command action:', action);
      }
    },
    [onFileOpen, onShowSettings, addMessage],
  );

  const closeCommandModal = useCallback(() => {
    setCommandModalPayload(null);
  }, []);

  const handleCustomCommand = useCallback(async (result: CommandExecutionResult) => {
    const { content, hasBashCommands } = result;

    if (hasBashCommands) {
      const confirmed = window.confirm(
        'This command contains bash commands that will be executed. Do you want to proceed?',
      );
      if (!confirmed) {
        addMessage({
          type: 'assistant',
          content: 'Command execution cancelled',
          timestamp: Date.now(),
        });
        return;
      }
    }

    const commandContent = content || '';
    setInput(commandContent);
    inputValueRef.current = commandContent;

    // Defer submit to next tick so the command text is reflected in UI before dispatching.
    // The expanded body is the message itself: it skips slash-command interception.
    setTimeout(() => {
      if (handleSubmitRef.current) {
        handleSubmitRef.current(createFakeSubmitEvent(), undefined, { skipCommandInterception: true });
      }
    }, 0);
  }, [addMessage]);

  const executeCommand = useCallback(
    async (command: SlashCommand, rawInput?: string, options?: { preserveInput?: boolean }) => {
      if (!command || !selectedProject) {
        return;
      }

      try {
        const effectiveInput = rawInput ?? input;
        // Everything typed after the command name is its argument text, line
        // breaks included (`[\s\S]`, unlike `.`), trimmed as the Claude Code CLI
        // does. `$ARGUMENTS` gets it verbatim; `$1`, `$2`, … get its tokens.
        // The name must open the input and end at whitespace or the end: a pick
        // from the slash menu passes the whole composer, where the name may
        // appear later or inside a longer word ("see /echo2 …" has no arguments).
        const commandMatch = effectiveInput
          .trimStart()
          .match(new RegExp(`^${escapeRegExp(command.name)}(?=\\s|$)([\\s\\S]*)`));
        const rawArgs = commandMatch ? commandMatch[1].trim() : '';
        const args = rawArgs ? rawArgs.split(/\s+/) : [];

        // The `/api/commands/execute` context sends `projectId` now instead of
        // a folder-derived project name; the path is still included verbatim.
        const context = {
          projectPath: selectedProject.fullPath || selectedProject.path,
          projectId: selectedProject.projectId,
          sessionId: currentSessionId || selectedSession?.id || null,
          provider,
          model: currentProviderModel,
          tokenUsage: tokenBudget,
        };

        const response = await api.commands.execute({
          commandName: command.name,
          commandPath: command.path,
          args,
          rawArgs,
          context,
        });

        if (!response.ok) {
          let errorMessage = `Failed to execute command (${response.status})`;
          try {
            const errorData = await response.json();
            errorMessage = errorData?.message || errorData?.error || errorMessage;
          } catch {
            // Ignore JSON parse failures and use fallback message.
          }
          throw new Error(errorMessage);
        }

        const result = (await response.json()) as CommandExecutionResult;
        if (result.type === 'builtin') {
          handleBuiltInCommand(result);
          if (!options?.preserveInput) {
            setInput('');
            inputValueRef.current = '';
          }
        } else if (result.type === 'custom') {
          await handleCustomCommand(result);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error';
        console.error('Error executing command:', error);
        addMessage({
          type: 'assistant',
          content: `Error executing command: ${message}`,
          timestamp: Date.now(),
        });
      }
    },
    [
      currentProviderModel,
      currentSessionId,
      handleBuiltInCommand,
      handleCustomCommand,
      input,
      provider,
      selectedProject,
      selectedSession?.id,
      addMessage,
      tokenBudget,
    ],
  );

  const showCostModal = useCallback(() => {
    executeCommand(
      {
        name: '/cost',
        description: 'Display token usage information',
        namespace: 'builtin',
        metadata: { type: 'builtin' },
      } as SlashCommand,
      '/cost',
      { preserveInput: true },
    );
  }, [executeCommand]);

  const {
    slashCommands,
    slashCommandsCount,
    filteredCommands,
    frequentCommands,
    commandQuery,
    showCommandMenu,
    selectedCommandIndex,
    resetCommandMenuState,
    handleCommandSelect,
    handleToggleCommandMenu,
    handleCommandInputChange,
    handleCommandMenuKeyDown,
  } = useSlashCommands({
    selectedProject,
    provider,
    input,
    setInput,
    textareaRef,
    onExecuteCommand: executeCommand,
  });

  const {
    showFileDropdown,
    filteredFiles,
    selectedFileIndex,
    renderInputWithMentions,
    selectFile,
    setCursorPosition,
    handleFileMentionsKeyDown,
  } = useFileMentions({
    selectedProject,
    input,
    setInput,
    textareaRef,
  });

  const syncInputOverlayScroll = useCallback((target: HTMLTextAreaElement) => {
    if (!inputHighlightRef.current || !target) {
      return;
    }
    inputHighlightRef.current.scrollTop = target.scrollTop;
    inputHighlightRef.current.scrollLeft = target.scrollLeft;
  }, []);

  const resizeTextarea = useCallback((target: HTMLTextAreaElement) => {
    target.style.height = 'auto';
    const nextHeight = Math.max(22, target.scrollHeight);
    target.style.height = `${nextHeight}px`;

    let lineHeight = textareaLineHeightRef.current;
    if (!lineHeight) {
      lineHeight = parseInt(window.getComputedStyle(target).lineHeight);
      textareaLineHeightRef.current = Number.isFinite(lineHeight) ? lineHeight : 24;
    }

    const expanded = nextHeight > (textareaLineHeightRef.current || 24) * 2;
    setIsTextareaExpanded((previous) => previous === expanded ? previous : expanded);
    lastAutosizedInputRef.current = target.value;
  }, []);

  /**
   * naru (specs/file-transfer.md P3): the one gate every attachment passes, for
   * the composer on a phone and in the naru app alike.
   *
   * `useDropzone` used to hold `maxSize`/`maxFiles`, and react-dropzone reports
   * what those refuse through `onDropRejected` — which nothing here listened to.
   * A file over the limit was therefore dropped before this function saw it: no
   * chip, no message, no log, so picking a debug APK on the phone looked exactly
   * like pressing nothing at all. The dropzone now hands over everything it is
   * given and this function decides and explains, the way the file tree's upload
   * already did.
   *
   * Refusals go in `fileErrors` keyed by name; the composer shows the ones with
   * no attachment chip to sit on. Each pick replaces the previous refusals, so a
   * stale complaint never outlives the attempt that caused it.
   */
  const handleAttachmentFiles = useCallback((files: File[]) => {
    const refusals = new Map<string, string>();
    const accepted: File[] = [];

    files.forEach((file) => {
      try {
        if (!file || typeof file !== 'object') {
          console.warn('Invalid file object:', file);
          return;
        }

        if (file.size > MAX_ATTACHMENT_SIZE_BYTES) {
          refusals.set(file.name || 'Unknown file', `Larger than ${MAX_ATTACHMENT_SIZE_LABEL}`);
          return;
        }

        accepted.push(file);
      } catch (error) {
        console.error('Error validating file:', error, file);
      }
    });

    // Truncating in silence was the same bug in miniature: say which files the
    // count refused rather than letting them disappear off the end.
    const room = Math.max(0, MAX_ATTACHMENT_COUNT - attachedFiles.length);
    accepted.slice(room).forEach((file) => {
      refusals.set(file.name || 'Unknown file', `Over the limit of ${MAX_ATTACHMENT_COUNT} attachments`);
    });

    setFileErrors(refusals);

    const staged = accepted.slice(0, room);
    if (staged.length > 0) {
      setAttachedFiles((previous) => [...previous, ...staged]);
    }
  }, [attachedFiles.length]);

  const handlePaste = useCallback(
    (event: ClipboardEvent<HTMLTextAreaElement>) => {
      const items = Array.from(event.clipboardData.items);

      items.forEach((item) => {
        if (!item.type.startsWith('image/')) {
          return;
        }
        const file = item.getAsFile();
        if (file) {
          handleAttachmentFiles([file]);
        }
      });

      if (items.length === 0 && event.clipboardData.files.length > 0) {
        const files = Array.from(event.clipboardData.files);
        const imageFiles = files.filter((file) => file.type.startsWith('image/'));
        if (imageFiles.length > 0) {
          handleAttachmentFiles(imageFiles);
        }
      }
    },
    [handleAttachmentFiles],
  );

  // naru (M17 §15.4): a memo saved in the desktop browser pane lands in this conversation's
  // composer (text below the draft, its picture as an attachment) and goes with the next message.
  useEffect(() => {
    const onAdd = (event: Event) => {
      const detail = (event as CustomEvent<ComposerAddDetail>).detail;
      if (!detail || !sessionKey || detail.sessionId !== sessionKey) return;
      if (detail.text) {
        const base = inputValueRef.current.replace(/\s+$/, '');
        const next = base ? `${base}\n\n${detail.text}` : detail.text;
        setInput(next);
        inputValueRef.current = next;
      }
      if (detail.files?.length) handleAttachmentFiles(detail.files);
    };
    window.addEventListener(COMPOSER_ADD_EVENT, onAdd);
    return () => window.removeEventListener(COMPOSER_ADD_EVENT, onAdd);
  }, [sessionKey, handleAttachmentFiles, setInput]);

  // No `maxSize`/`maxFiles` here on purpose: anything they refuse is reported
  // only through `onDropRejected`, and `onDrop` would never hear of it. See
  // handleAttachmentFiles, which is the gate instead.
  const { getRootProps, getInputProps, isDragActive, open } = useDropzone({
    onDrop: handleAttachmentFiles,
    noClick: true,
    noKeyboard: true,
    // naru: useWindowFileDrop owns the page-wide drop instead. react-dropzone's
    // own document guard swallows every drop outside the composer box, so a
    // file dropped on the conversation was silently thrown away.
    preventDropOnDocument: false,
    // naru: read DataTransfer.files, not File System Access handles, which the
    // desktop app's permission policy refuses (see filesFromDropEvent).
    getFilesFromEvent: filesFromDropEvent,
  });

  // Snapshot of everything `chat.send` needs beyond the text itself. Built at
  // send time for immediate sends and at queue time for queued ones, so a
  // queued message keeps the provider settings it was composed under even if
  // it is later dispatched outside this composer (app-level auto-send).
  const buildSendOptions = useCallback((currentInput: string): QueuedSendOptions => {
    // naru: read here so the quick ask's mode reaches the very send it was set for.
    const getToolsSettings = () => readUserPreference(
      PROVIDER_PERMISSION_PREFERENCE_KEYS[provider],
      {
        allowedTools: [],
        disallowedTools: [],
        skipPermissions: false,
      },
    );

    // A copy: the preference object is the stored one.
    const toolsSettings = { ...getToolsSettings() };
    // naru (codex-parity G15): the "skip permission prompts" switch lives on
    // the Claude tab and is shared by the three chat AIs.
    if (provider === 'codex' || provider === 'gemini') {
      const shared = readUserPreference<{ skipPermissions?: boolean }>(
        PROVIDER_PERMISSION_PREFERENCE_KEYS.claude,
        {},
      );
      toolsSettings.skipPermissions = Boolean(shared?.skipPermissions);
    }

    return {
      model: currentProviderModel,
      effort: currentProviderEffort,
      ...(provider === 'codex' && currentCodexSpeed ? { codexSpeed: currentCodexSpeed } : {}),
      ...(provider === 'claude' && typeof currentClaudeFast === 'boolean' ? { claudeFast: currentClaudeFast } : {}),
      // naru (2026-12-07): where this model compacts, picked in the context meter's panel.
      autoCompactAt: autoCompactSendOption(provider, currentProviderModel),
      permissionMode: resolvePermissionModeForProvider(provider, permissionModeOverrideRef.current ?? permissionMode),
      toolsSettings,
      skipPermissions: toolsSettings?.skipPermissions || false,
      sessionSummary: getNotificationSessionSummary(selectedSession, currentInput),
    };
  }, [
    currentProviderEffort,
    currentCodexSpeed,
    currentClaudeFast,
    currentProviderModel,
    permissionMode,
    provider,
    resolvePermissionModeForProvider,
    selectedSession,
  ]);

  // Persist a message to send "when this finishes" and show it as the queued
  // card. Used while a turn is in flight and when the user chooses to queue
  // behind background work. Attachments must already be uploaded.
  //
  // A session has one queued turn. A message queued while another is still
  // waiting is added after it rather than replacing it, so a burst of
  // follow-ups all reach the provider, in order, as that turn. The server
  // does the append against what it has stored, and the card shows what it
  // returns: exactly what will be sent.
  //
  // The composer empties when the message is taken, as it does for a direct
  // send, not when the server answers: what the user types during that round
  // trip is the next follow-up and must not be erased with this one. If the
  // server refuses the message, it goes back into the composer, in front of
  // anything typed since, and the composer says so, rather than showing a card
  // nothing will send.
  const queueMessage = useCallback(
    async (durableDraft: QueuedDraft, queuedSessionKey: string | null) => {
      const queuedFromOpenComposer = !queuedSessionKey || sessionKeyRef.current === queuedSessionKey;
      if (queuedFromOpenComposer) {
        setInput('');
        inputValueRef.current = '';
        setAttachedFiles([]);
        setFileErrors(new Map());
        resetCommandMenuState();
        setIsTextareaExpanded(false);
        if (textareaRef.current) {
          textareaRef.current.style.height = 'auto';
        }
        if (draftScopeRef.current) {
          writeDraftText(draftScopeRef.current, '');
        }
      } else if (queuedSessionKey && readDraftText(queuedSessionKey) === durableDraft.content) {
        // The user changed sessions during the upload. The composer they left
        // still holds the text as its draft: clear it, or going back and
        // pressing Enter would queue the same message a second time.
        writeDraftText(queuedSessionKey, '');
      }

      let queuedCard = durableDraft;
      let appendedToEarlierMessage = false;
      if (queuedSessionKey) {
        try {
          const { queuedMessage, appended } = await appendQueuedMessage(queuedSessionKey, {
            content: durableDraft.content,
            options: durableDraft.options,
            attachments: durableDraft.uploadedAttachments,
          });
          appendedToEarlierMessage = appended;
          queuedCard = {
            content: queuedMessage.content,
            attachments: durableDraft.attachments,
            uploadedAttachments: queuedMessage.attachments,
            options: queuedMessage.options,
          };
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Unknown error';
          console.error('Failed to queue message:', error);
          addMessage({
            type: 'error',
            // A slash command is refused by design, and the reason is said in
            // the user's language; any other failure shows the server's text.
            content: error instanceof ApiRequestError && error.code === 'QUEUED_MESSAGE_NOT_COMBINABLE'
              ? t('input.queue.notCombinable')
              : `Failed to queue message: ${message}`,
            timestamp: new Date(),
          });
          const withTypedSince = (typedSince: string) => (
            [durableDraft.content, typedSince].filter((part) => part.trim()).join('\n\n')
          );
          if (sessionKeyRef.current === queuedSessionKey) {
            const restored = withTypedSince(inputValueRef.current);
            setInput(restored);
            inputValueRef.current = restored;
            if (queuedFromOpenComposer) {
              setAttachedFiles((current) => [...durableDraft.attachments, ...current]);
            }
            if (draftScopeRef.current) {
              writeDraftText(draftScopeRef.current, restored);
            }
          } else {
            // Browser files cannot follow it into a composer that is not open.
            writeDraftText(queuedSessionKey, withTypedSince(readDraftText(queuedSessionKey)));
          }
          return;
        }
      }

      // Recorded under the session the message was queued FOR, and before
      // the session-switch return below — the queued text must be
      // recallable even when it dispatches without this composer.
      recordSentMessage(durableDraft.content, queuedSessionKey);

      // The server owns dispatch after persistence. If the user changed
      // sessions meanwhile, the durable record is already enough; do not
      // attach its UI card to the newly opened composer.
      if (queuedSessionKey && sessionKeyRef.current !== queuedSessionKey) {
        return;
      }

      queuedDraftSessionRef.current = queuedSessionKey;
      // The browser files of the messages queued before this one stay with
      // the card, so editing it brings all of them back into the composer;
      // not when the earlier one was already sent and this one queued alone.
      setQueuedDraft((previous) => ({
        ...queuedCard,
        attachments: appendedToEarlierMessage && previous && extendsQueuedMessage(previous, queuedCard)
          ? [...previous.attachments, ...queuedCard.attachments]
          : queuedCard.attachments,
      }));
    },
    [addMessage, recordSentMessage, resetCommandMenuState, setInput, t],
  );

  const submitMessage = useCallback(
    async (
      event: FormEvent<HTMLFormElement> | MouseEvent | TouchEvent | KeyboardEvent<HTMLTextAreaElement>,
      queuedSubmission?: QueuedDraft,
      submitOptions?: SubmitOptions,
    ) => {
      event.preventDefault();
      const requestedMode: ComposerSendMode = submitOptions?.mode ?? 'queue';
      // A `steer` request against a provider that can't fold into a running
      // turn (see `canSteer`) falls back to the ordinary queue path instead
      // of firing a `chat.steer` the server always rejects — this is the
      // same fallback the composer's own mode picker/shortcuts apply before
      // ever calling handleSubmit, kept here too since a caller can also
      // pass `{ mode: 'steer' }` directly (e.g. a replayed queued submission).
      const mode: ComposerSendMode = requestedMode === 'steer' && !canSteer ? 'queue' : requestedMode;
      // naru (M17 §15.4): the memo batch rides along with a send from the composer, not a
      // replayed queued draft (that one already holds whatever went with it).
      const extras = queuedSubmission ? null : extrasRef.current;
      const typedInput = queuedSubmission?.content ?? inputValueRef.current;
      const typedAttachments = queuedSubmission?.attachments ?? attachedFiles;
      const currentInput = extras ? extras.text : typedInput;
      const currentAttachments = extras ? [...typedAttachments, ...extras.files] : typedAttachments;
      const previouslyUploadedAttachments = queuedSubmission?.uploadedAttachments ?? [];

      // `sendQueuedDraft` clears the persisted queued draft BEFORE calling
      // handleSubmit (so a second "Send now" click can't fire twice against
      // the same text while this call is still in flight) — which means any
      // early return below that received a `queuedSubmission` must put it
      // back, or the draft just vanishes. Reuses the same persistence calls
      // the ordinary queue path uses (~L863 below).
      const restoreQueuedSubmission = (submission: QueuedDraft) => {
        const targetKey = queuedDraftSessionRef.current ?? sessionKey;
        if (!targetKey) {
          return;
        }
        writeQueuedMessage(targetKey, {
          content: submission.content,
          options: submission.options,
          attachments: submission.uploadedAttachments,
        });
        // Same guard the ordinary queue path uses below: only attach the
        // restored draft to this composer's own UI state when it is still
        // showing the session the draft belongs to.
        if (sessionKeyRef.current === targetKey) {
          queuedDraftSessionRef.current = targetKey;
          setQueuedDraft(submission);
        }
      };

      if (
        (
          !currentInput.trim()
          && currentAttachments.length === 0
          && previouslyUploadedAttachments.length === 0
        )
        || !selectedProject
      ) {
        if (queuedSubmission) {
          restoreQueuedSubmission(queuedSubmission);
        }
        return;
      }

      // A turn is already in flight: fold the message into it (steer), stop it
      // and start a new one (interrupt falls through to the direct-send path
      // below instead), or stash it for after (queue — the pre-existing
      // behaviour). An explicit `steer` on an existing session always sends
      // `chat.steer` even if local `isLoading` briefly disagrees with the
      // server: the server folds it when busy and falls back to an ordinary run
      // when idle, avoiding a spurious `chat.send` RUN_IN_PROGRESS error.
      if ((isLoading || mode === 'steer') && mode !== 'interrupt') {
        if (mode === 'steer') {
          const steerSessionId = sessionKey;
          if (steerSessionId) {
            const steerOptions = queuedSubmission?.options ?? buildSendOptions(currentInput);
            let steerUploadedAttachments = previouslyUploadedAttachments;
            const needsSteerUpload = steerUploadedAttachments.length === 0 && currentAttachments.length > 0;

            // Clear the composer now, before the upload below, not after it —
            // otherwise a second steer submitted while the first one's
            // attachments are still uploading fires against the same text and
            // files a second time. Restored below only if the upload fails.
            //
            // Only when this steer came FROM the live composer: a steer
            // replayed from a queued draft (`queuedSubmission` set, via
            // `sendQueuedDraft('steer')`) never put its content in the
            // composer in the first place, so clearing here would wipe
            // whatever the user is currently typing instead.
            if (!queuedSubmission) {
              setInput('');
              inputValueRef.current = '';
              setAttachedFiles([]);
              setFileErrors(new Map());
              setIsTextareaExpanded(false);
              if (textareaRef.current) {
                textareaRef.current.style.height = 'auto';
              }
              if (draftScopeRef.current) {
                writeDraftText(draftScopeRef.current, '');
              }
            }

            if (needsSteerUpload) {
              try {
                steerUploadedAttachments = await uploadWithProgress(currentAttachments, selectedProject?.computerId);
              } catch (error) {
                const message = error instanceof Error ? error.message : 'Unknown error';
                console.error('Steer file upload failed:', error);
                // Put the composer back the way the user left it instead of
                // silently dropping their text and attachments.
                if (queuedSubmission) {
                  restoreQueuedSubmission(queuedSubmission);
                } else {
                  setInput(typedInput);
                  inputValueRef.current = typedInput;
                  setAttachedFiles(typedAttachments);
                }
                addMessage({
                  type: 'error',
                  content: `Failed to upload files: ${message}`,
                  timestamp: new Date(),
                });
                return;
              }
            }

            // Remembered until the server acks (`chat_steered`, dropped) or
            // rejects (`STEER_UNSUPPORTED`/`RUN_IN_PROGRESS`, silently
            // re-queued) — see handleSteerAcked/handleSteerRejected below.
            // Appended, not overwritten: a second steer can be sent for this
            // session before the first one's ack/rejection comes back.
            const pendingSteer: PendingSteer = {
              sessionId: steerSessionId,
              content: currentInput,
              attachments: currentAttachments,
              uploadedAttachments: steerUploadedAttachments,
              options: steerOptions,
            };
            const existingPendingSteers = pendingSteerRef.current.get(steerSessionId) ?? [];
            pendingSteerRef.current.set(steerSessionId, [...existingPendingSteers, pendingSteer]);

            sendMessage({
              type: 'chat.steer',
              sessionId: steerSessionId,
              content: currentInput,
              options: {
                ...steerOptions,
                attachments: steerUploadedAttachments,
              },
            });
            if (extras) extras.delivered = true;

            recordSentMessage(currentInput, steerSessionId);
            resetCommandMenuState();
            return;
          }
          if (isLoading) {
            return;
          }
        } else if (isLoading) {
          // A run can restart in the tiny gap between scheduling and flushing a
          // queued submission. Put the same durable draft back without uploading
          // its files again.
          if (queuedSubmission) {
            queuedDraftSessionRef.current = sessionKey;
            setQueuedDraft(queuedSubmission);
            return;
          }

          const queuedOptions = buildSendOptions(currentInput);
          const queuedSessionKey = sessionKey;
          let uploadedAttachments: unknown[] = [];
          try {
            uploadedAttachments = await uploadWithProgress(currentAttachments, selectedProject?.computerId);
          } catch (error) {
            const message = error instanceof Error ? error.message : 'Unknown error';
            console.error('Queued file upload failed:', error);
            addMessage({
              type: 'error',
              content: `Failed to upload files: ${message}`,
              timestamp: new Date(),
            });
            return;
          }

          await queueMessage({
            content: currentInput,
            attachments: currentAttachments,
            uploadedAttachments,
            options: queuedOptions,
          }, queuedSessionKey);
          if (extras) extras.delivered = true;
          return;
        }
      }

      // Intercept slash commands only when "/" is the first input character.
      // Also accept exact "help" as a convenience alias for users who expect CLI-style help.
      // Skipped entirely for a replayed `queuedSubmission`: it was composed
      // and queued as a plain chat message while a turn was busy, so
      // reinterpreting it as a command now — instead of sending it, or
      // losing it if nothing matched cleanly — would surprise whoever queued
      // it. Falls through to the ordinary send path below unchanged.
      const commandInput = currentInput.trimEnd();
      const isHelpAlias = commandInput.trim().toLowerCase() === 'help';
      if (!submitOptions?.skipCommandInterception && !queuedSubmission && (commandInput.startsWith('/') || isHelpAlias)) {
        // The name ends at the first whitespace of any kind, so "/cmd" followed
        // by a line break still runs /cmd (the Claude Code CLI splits the same way).
        const firstWhitespace = commandInput.search(/\s/);
        const commandName = isHelpAlias
          ? '/help'
          : firstWhitespace > 0 ? commandInput.slice(0, firstWhitespace) : commandInput;
        const matchedCommand =
          slashCommands.find((cmd: SlashCommand) => cmd.name === commandName) ||
          (commandName === '/help'
            ? ({
                name: '/help',
                description: 'Show help documentation for Claude Code',
                namespace: 'builtin',
                metadata: { type: 'builtin' },
              } as SlashCommand)
            : undefined);
        if (matchedCommand && matchedCommand.type !== 'skill') {
          executeCommand(matchedCommand, isHelpAlias ? '/help' : commandInput);
          recordSentMessage(currentInput);
          setInput('');
          inputValueRef.current = '';
          setAttachedFiles([]);
          setFileErrors(new Map());
          resetCommandMenuState();
          setIsTextareaExpanded(false);
          if (textareaRef.current) {
            textareaRef.current.style.height = 'auto';
          }
          return;
        }
      }

      const messageContent = currentInput;

      let uploadedAttachments = previouslyUploadedAttachments;
      if (uploadedAttachments.length === 0 && currentAttachments.length > 0) {
        try {
          uploadedAttachments = await uploadWithProgress(currentAttachments, selectedProject?.computerId);
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Unknown error';
          console.error('File upload failed:', error);
          addMessage({
            type: 'error',
            content: `Failed to upload files: ${message}`,
            timestamp: new Date(),
          });
          return;
        }
      }

      let resolvedProjectPath = selectedProject.fullPath || selectedProject.path || '';
      // The project the new session is registered under: the selected one, or
      // the worktree made for it just below.
      let sessionProject = selectedProject;
      const sessionSummary = getNotificationSessionSummary(selectedSession, currentInput);

      // The conversation always has a stable backend-allocated session id
      // BEFORE the first websocket send: brand-new chats allocate one here
      // via the session gateway. There is no client-visible session-id
      // handoff later — this id stays valid for the conversation's lifetime.
      let targetSessionId = selectedSession?.id || currentSessionId || null;
      if (!targetSessionId) {
        let createdSessionName = sessionSummary;
        // naru: with "work in a worktree" switched on (or enabled by default in
        // Settings › Chat), the conversation gets a git worktree of its own first
        // and is created inside it. Quick-Ask (`skipWorktree`) and read-only plan
        // mode do not auto-create a worktree unless explicitly toggled on.
        const effectiveModeForWorktree = permissionModeOverrideRef.current
          ?? resolvePermissionModeForProvider(provider, permissionMode);
        const wantsWorktree = !skipWorktreeOverrideRef.current
          && getStartInWorktree(defaultStartInWorktree)
          && (effectiveModeForWorktree !== 'plan' || getStartInWorktreeOverride() === true);
        if (wantsWorktree && canStartInWorktree(selectedProject, provider)) {
          try {
            const response = await api.worktrees.start(
              selectedProject.projectId,
              messageContent,
              getStartInWorktreeName().trim() || undefined,
            );
            const body = await response.json().catch(() => null);
            const worktreeProject = body?.data?.project;
            if (!response.ok || !worktreeProject?.projectId || !worktreeProject?.fullPath) {
              // The one failure the person can fix themselves: the name is taken.
              const nameTaken = ['BRANCH_ALREADY_CHECKED_OUT', 'WORKTREE_FOLDER_EXISTS'].includes(body?.error?.code);
              throw new Error(nameTaken
                ? t('worktree.nameTaken', { defaultValue: 'a worktree with this name already exists. Give it another name.' })
                : body?.error?.message || `HTTP ${response.status}`);
            }
            sessionProject = {
              ...worktreeProject,
              isGitRoot: true,
              worktreeOf: {
                projectId: selectedProject.projectId,
                branch: typeof body.data.branch === 'string' ? body.data.branch : null,
              },
              computerId: selectedProject.computerId,
              computerName: selectedProject.computerName,
            };
            resolvedProjectPath = worktreeProject.fullPath;
            resetStartInWorktree();
          } catch (error) {
            const message = error instanceof Error ? error.message : 'Unknown error';
            console.error('Worktree creation failed:', error);
            addMessage({
              type: 'error',
              content: t('worktree.startFailed', {
                message,
                defaultValue: 'Could not create a worktree for this conversation: {{message}}',
              }),
              timestamp: new Date(),
            });
            return;
          }
        }
        try {
          const response = await api.providers.createSession({
            // First, so the hub's routing meets it before any id in the text.
            ...(sessionProject !== selectedProject ? { repositoryProjectId: selectedProject.projectId } : {}),
            provider,
            projectPath: resolvedProjectPath,
            initialMessage: messageContent,
          });
          if (!response.ok) {
            throw new Error(`Failed to create session (${response.status})`);
          }
          const body = await response.json();
          targetSessionId = body?.data?.sessionId || null;
          // A blank server name would leave the session unlabeled, so the local
          // summary stays the fallback unless a real name comes back.
          const returnedSessionName = typeof body?.data?.sessionName === 'string'
            ? body.data.sessionName.trim()
            : '';
          if (returnedSessionName) {
            createdSessionName = returnedSessionName;
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Unknown error';
          console.error('Session creation failed:', error);
          addMessage({
            type: 'error',
            content: `Failed to start a new session: ${message}`,
            timestamp: new Date(),
          });
          return;
        }

        if (!targetSessionId) {
          addMessage({
            type: 'error',
            content: 'Failed to start a new session: no session id returned.',
            timestamp: new Date(),
          });
          return;
        }

        onSessionEstablished?.(targetSessionId, {
          provider,
          project: sessionProject,
          summary: createdSessionName,
        });
        if (sessionProject !== selectedProject) {
          // The server's project list now has one more row; the sidebar's copy
          // was only a stand-in.
          window.dispatchEvent(new CustomEvent(PROJECTS_CHANGED_EVENT));
        }
      }

          // naru: background work outliving its turn needs no prompt here. The
      // server hands a message sent during that hold to the same CLI process
      // as a new turn (continueHeldRun), so the work keeps going and still
      // reports into the conversation.

      const attachmentRecords = uploadedAttachments as ChatAttachment[];
      const userMessage: ChatMessage = {
        type: 'user',
        content: currentInput,
        images: attachmentRecords.filter(isImageAttachment),
        files: attachmentRecords.filter((attachment) => !isImageAttachment(attachment)),
        timestamp: new Date(),
        // Tags this echo as the replacement, so the truncation the server
        // broadcasts a moment later cuts the turns being replaced without
        // taking the message the user just sent with them.
        ...(editingAnchorId ? { replacesAnchorId: editingAnchorId } : {}),
      };

      addMessage(userMessage);
      // Mark this request as processing in the per-session activity map (the
      // single source of truth the indicator derives from). The id is always
      // concrete at this point — no pending placeholder exists anymore.
      onSessionProcessing?.(targetSessionId, {
        statusText: null,
        canInterrupt: true,
      });

      setIsUserScrolledUp(false);
      setTimeout(() => scrollToBottom(), 100);

      // One message shape for every provider. The backend resolves the
      // provider, project path, and provider-native resume id from the
      // session row; `options` only carries composer-level preferences.
      sendMessage({
        // Replacing an already-sent message is its own frame: it changes the
        // shape of the conversation, so it gets validated separately and can
        // report why it was refused.
        type: editingAnchorId ? 'chat.edit-send' : 'chat.send',
        sessionId: targetSessionId,
        ...(editingAnchorId ? { anchorId: editingAnchorId } : {}),
        content: messageContent,
        options: {
          ...(queuedSubmission?.options ?? buildSendOptions(messageContent)),
          attachments: uploadedAttachments,
          ...(mode === 'interrupt' ? { interrupt: true } : {}),
        },
      });
      if (extras) extras.delivered = true;
      setEditingAnchorId(null);

      // Recorded under the (possibly just-allocated) session id, so the first
      // message of a new chat lands in the history of the session the user is
      // navigated to. Queued drafts were recorded when they were queued; the
      // consecutive-duplicate check keeps this second call a no-op.
      recordSentMessage(currentInput, targetSessionId);
      setInput('');
      inputValueRef.current = '';
      resetCommandMenuState();
      setAttachedFiles([]);
      setFileErrors(new Map());
      setIsTextareaExpanded(false);

      if (textareaRef.current) {
        textareaRef.current.style.height = 'auto';
      }

      if (draftScopeRef.current) {
        writeDraftText(draftScopeRef.current, '');
      }
    },
    [
      selectedSession,
      attachedFiles,
      buildSendOptions,
      canSteer,
      currentSessionId,
      editingAnchorId,
      executeCommand,
      isLoading,
      onSessionProcessing,
      onSessionEstablished,
      provider,
      queueMessage,
      recordSentMessage,
      resetCommandMenuState,
      scrollToBottom,
      selectedProject,
      sendMessage,
      sessionKey,
      addMessage,
      setIsUserScrolledUp,
      slashCommands,
      t,
    ],
  );

  // Chat scopes with a submit still awaiting its upload or, for a brand-new
  // chat, its session id. The composer does not change until that returns (the
  // text stays, send stays enabled), so on a slow server the user submits
  // again — and each extra submit of a new chat allocated its own session and
  // sent it the same first message.
  const submittingScopesRef = useRef(new Set<string>());

  const handleSubmit = useCallback(
    async (
      event: FormEvent<HTMLFormElement> | MouseEvent | TouchEvent | KeyboardEvent<HTMLTextAreaElement>,
      queuedSubmission?: QueuedDraft,
      submitOptions?: SubmitOptions,
    ) => {
      const scope = draftScopeRef.current ?? '';
      if (submittingScopesRef.current.has(scope)) {
        // Still cancel the event: an ignored form submit must not reload the page.
        event.preventDefault();
        return;
      }
      submittingScopesRef.current.add(scope);
      // naru (M17 §15.4): the memo batch leaves its tray as the send starts, so a second
      // send cannot take it twice; it goes back if this send stops short. Not with a
      // slash command, whose text must stay the command.
      const typed = inputValueRef.current;
      const extras = queuedSubmission || typed.trimStart().startsWith('/')
        ? null
        : takeComposerExtras(sessionKeyRef.current, typed);
      extrasRef.current = extras;
      try {
        await submitMessage(event, queuedSubmission, submitOptions);
      } finally {
        extrasRef.current = null;
        if (extras) {
          if (extras.delivered) extras.done();
          else extras.restore();
        }
        submittingScopesRef.current.delete(scope);
      }
    },
    [submitMessage],
  );

  useEffect(() => {
    handleSubmitRef.current = handleSubmit;
  }, [handleSubmit]);

  // naru (M17 §15.4): [모두 보내기] in the side view sends this conversation's composer now,
  // with whatever is typed and the memo batch; during a turn it queues like Enter does.
  useEffect(() => {
    const onSend = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId: string }>).detail;
      if (!detail || !sessionKey || detail.sessionId !== sessionKey) return;
      void handleSubmitRef.current?.(createFakeSubmitEvent());
    };
    window.addEventListener(COMPOSER_SEND_EVENT, onSend);
    return () => window.removeEventListener(COMPOSER_SEND_EVENT, onSend);
  }, [sessionKey]);

  const reconcileQueuedCardRef = useRef<(() => void) | null>(null);

  // The VPS dispatcher owns sending. While the card is visible, periodically
  // reconcile it with the server, so the UI notices when the server claims it
  // or another tab adds to it.
  useEffect(() => {
    if (!sessionKey || !queuedDraft) {
      return;
    }
    let cancelled = false;
    const reconcile = async () => {
      await hydrateChatDrafts();
      if (!cancelled && !readQueuedMessage(sessionKey)) {
        queuedDraftSessionRef.current = sessionKey;
        setQueuedDraft(null);
      }
      // Another tab may have added to the queued message; the card shows what
      // will be sent, so it follows the server's copy.
      const stored = cancelled ? null : restoreQueuedDraft(sessionKey);
      if (stored) {
        setQueuedDraft((card) => {
          if (!card || showsQueuedMessage(card, stored)) {
            return card;
          }
          // This tab's browser files stay with its part of the message, so
          // editing the card still brings them back into the composer.
          return extendsQueuedMessage(card, stored) ? { ...stored, attachments: card.attachments } : stored;
        });
      }
    };
    const timer = setInterval(() => void reconcile(), 5_000);
    // A hidden tab's timers are throttled (to about once a minute after a few
    // minutes), so its card can be far behind; catch up as soon as it is shown.
    const reconcileWhenShown = () => {
      if (document.visibilityState === 'visible') {
        void reconcile();
      }
    };
    document.addEventListener('visibilitychange', reconcileWhenShown);
    // naru (2026-11-29): the dispatcher sending the card's message starts a
    // turn this tab did not send, and the server says so at once. Waiting for
    // the poll left the card up while its message was already running.
    const reconcileWhenRunStarts = (event: Event) => {
      if ((event as CustomEvent<{ sessionId?: string }>).detail?.sessionId === sessionKey) {
        void reconcile();
      }
    };
    window.addEventListener(SESSION_RUN_STARTED_EVENT, reconcileWhenRunStarts);
    reconcileQueuedCardRef.current = () => void reconcile();
    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', reconcileWhenShown);
      window.removeEventListener(SESSION_RUN_STARTED_EVENT, reconcileWhenRunStarts);
      reconcileQueuedCardRef.current = null;
    };
  }, [queuedDraft, sessionKey]);

  // A turn starting or ending is when the dispatcher takes the card's message
  // (a turn that continues a held process sends no run-started notice).
  useEffect(() => {
    reconcileQueuedCardRef.current?.();
  }, [isLoading]);

  // Editing or deleting the card takes the message off the server's queue at
  // once, before the dispatcher's next poll can send it.
  const editQueuedDraft = useCallback(() => {
    if (!queuedDraft) {
      return;
    }
    if (queuedDraftSessionRef.current) {
      clearQueuedMessage(queuedDraftSessionRef.current);
    }
    setQueuedDraft(null);
    setInput(queuedDraft.content);
    inputValueRef.current = queuedDraft.content;
    setAttachedFiles(queuedDraft.attachments);
    textareaRef.current?.focus();
  }, [queuedDraft]);

  const deleteQueuedDraft = useCallback(() => {
    if (queuedDraftSessionRef.current) {
      clearQueuedMessage(queuedDraftSessionRef.current);
    }
    setQueuedDraft(null);
  }, []);

  /**
   * Dispatches the already-queued draft immediately, by steering it into the
   * running turn or interrupting that turn to send it now. Clears the queue
   * (locally and on the server) FIRST, so the server's own dispatcher never
   * races this and double-sends the same text once the turn ends.
   */
  const sendQueuedDraft = useCallback(async (mode: 'steer' | 'interrupt') => {
    const draft = queuedDraft;
    if (!draft) {
      return;
    }
    const targetKey = queuedDraftSessionRef.current ?? sessionKey;
    // handleSubmit drops a submit while this composer is still sending (e.g.
    // a live-composer send whose attachments are uploading) without ever
    // reaching the restore path, so the draft must not be cleared then.
    const isSubmitting = () => submittingScopesRef.current.has(draftScopeRef.current ?? '');
    if (isSubmitting()) {
      return;
    }

    setQueuedDraft(null);
    if (targetKey) {
      const clearPromise = clearQueuedMessage(targetKey);
      // For `interrupt`, wait briefly for the server queue delete to land before
      // starting the replacement run so the server dispatcher cannot race it.
      // `steer` keeps synchronous dispatch (a running turn will not wake the
      // idle dispatcher while the delete is in flight).
      if (mode === 'interrupt') {
        await Promise.race([
          clearPromise,
          new Promise((resolve) => setTimeout(resolve, 1500)),
        ]);
      }
    }
    void handleSubmit(createFakeSubmitEvent(), draft, { mode });
  }, [queuedDraft, sessionKey, handleSubmit]);

  /**
   * Pops the oldest outstanding steer for `sessionId` off its FIFO queue and
   * returns it, or `null` when none is pending. Shared by the ack and
   * rejection handlers, which both resolve exactly one queued steer per
   * server response — never the whole queue at once, since only one steer at
   * a time is actually in flight to the server.
   */
  const shiftPendingSteer = useCallback((sessionId: string): PendingSteer | null => {
    const queue = pendingSteerRef.current.get(sessionId);
    if (!queue || queue.length === 0) {
      return null;
    }
    const [oldest, ...rest] = queue;
    if (rest.length > 0) {
      pendingSteerRef.current.set(sessionId, rest);
    } else {
      pendingSteerRef.current.delete(sessionId);
    }
    return oldest;
  }, []);

  /**
   * `chat_steered` ack: either a real fold (a `uuid` — the running turn
   * absorbed the message, nothing left to reconcile) or the server's
   * fallback (`fallback: true`, no `uuid` — nothing was running, so it
   * dispatched an ordinary run instead; see chat-websocket.service.ts's
   * `handleChatSteer`). Either way the bubble itself is NOT added here: the
   * server echoes the same message back on the run stream in both cases
   * (`steered: true` for a fold, `steered: false` for the fallback's own
   * run — see handleChatSteer), and `useChatRealtimeHandlers` renders it
   * from there like any other run message. The fallback case still needs
   * something a real fold doesn't: nothing marked this session processing
   * yet (a fold rides an already-processing session; the fallback started a
   * turn on what was, until now, an idle one), so the Stop button/spinner
   * would otherwise never show for it.
   */
  const handleSteerAcked = useCallback((sessionId: string, _uuid?: string, fallback?: boolean) => {
    shiftPendingSteer(sessionId);
    if (fallback) {
      onSessionProcessing?.(sessionId, { statusText: null, canInterrupt: true });
    }
  }, [shiftPendingSteer, onSessionProcessing]);

  /**
   * A session's turn ended — drop whatever `chat.steer` it still has
   * outstanding. The turn a pending steer was pushed at cannot fold it (or
   * fall back for it) after the fact, so a late ack/rejection arriving for
   * it must not be allowed to act on a session that has already moved on to
   * a different turn.
   */
  const handleSteerSettled = useCallback((sessionId: string) => {
    pendingSteerRef.current.delete(sessionId);
  }, []);

  /**
   * `STEER_UNSUPPORTED` or `RUN_IN_PROGRESS`: the server could not fold the
   * message into the running turn. Silently falls back to an ordinary queued
   * draft — no error row, and the session is NOT marked idle, because its
   * turn is still running.
   *
   * Only true when a pending steer for this session was actually consumed.
   * An ordinary `chat.send` refused with the same `RUN_IN_PROGRESS` code
   * (second tab, stale idle state, no steer in flight) must NOT be silently
   * swallowed — the caller falls through to its normal error-row + idle
   * handling when this returns false.
   */
  const handleSteerRejected = useCallback((sessionId: string, _code?: string): boolean => {
    const pending = shiftPendingSteer(sessionId);
    if (!pending) {
      return false;
    }

    // The queue is one slot per session (writeQueuedMessage/setQueuedDraft
    // replace it) — a message already sitting there (queued while this steer
    // was in flight, or left behind by an earlier rejected steer for the
    // same session; see pendingSteerRef's FIFO note above `shiftPendingSteer`)
    // must be merged into, not overwritten, or it silently vanishes.
    // `readQueuedMessage` reads the same synchronous in-memory store
    // `writeQueuedMessage` writes below, so it is authoritative regardless of
    // whether this session's queued draft is currently mounted in this
    // composer.
    const existingStored = readQueuedMessage(sessionId);
    // Any stored message counts, attachments-only included: only the text
    // join needs text on both sides.
    const existingContent = existingStored;
    const hasExistingContent = existingContent !== null;
    const mergedContent = existingContent?.content?.trim()
      ? `${existingContent.content}\n\n${pending.content}`
      : pending.content;
    // The earlier queued message's options (model/effort/permission mode/…)
    // win: it was composed first, so re-picking the later steer's options
    // would silently change what the earlier text sends under.
    const mergedOptions = existingContent
      ? existingContent.options ?? pending.options
      : pending.options;
    const mergedUploadedAttachments = existingContent
      ? [...(existingContent.attachments ?? []), ...pending.uploadedAttachments]
      : pending.uploadedAttachments;

    writeQueuedMessage(sessionId, {
      content: mergedContent,
      options: mergedOptions,
      attachments: mergedUploadedAttachments,
    });
    // Only attach the re-queued draft to this composer's own UI state when
    // it is still showing the session the steer was rejected for — the same
    // guard the ordinary queue path uses (see the `sessionKeyRef.current !==
    // queuedSessionKey` check above) to avoid a session switch racing the
    // rejection and stamping the wrong session's composer.
    if (sessionKeyRef.current === sessionId) {
      // In-memory File objects, merged in the same order: the previously
      // queued draft's own File list — only meaningful when it's this same
      // mounted session's queuedDraft — followed by this steer's.
      const priorFiles = hasExistingContent && queuedDraftSessionRef.current === sessionId
        ? queuedDraftRef.current?.attachments ?? []
        : [];
      queuedDraftSessionRef.current = sessionId;
      setQueuedDraft({
        content: mergedContent,
        attachments: [...priorFiles, ...pending.attachments],
        uploadedAttachments: mergedUploadedAttachments,
        options: mergedOptions,
      });
    }
    return true;
  }, [shiftPendingSteer]);

  // A voice transcript either fills the input (to edit before sending) or, when the
  // user tapped "stop and send", is submitted straight away. Mirror the value into
  // inputValueRef synchronously so handleSubmit reads the new text, not the stale state.
  // naru: desktop voice input is dictation-only — spoken summary turns belong to the
  // Android app and voice secretary, so desktop sends never set `naruVoiceTurn`.
  const handleVoiceTranscript = useCallback((text: string, send?: boolean) => {
    const base = inputValueRef.current.trim();
    const next = base ? `${base} ${text}` : text;
    setInput(next);
    inputValueRef.current = next;
    if (send) handleSubmitRef.current?.(createFakeSubmitEvent());
  }, [setInput]);

  // naru: the desktop quick-ask box (Alt+Space) hands its text to a new chat
  // and sends it straight away, replacing whatever draft the composer held.
  // `permissionMode` applies to this send only (the composer's own choice and
  // the per-provider default are left alone).
  const submitComposerText = useCallback(async (
    text: string,
    options?: { permissionMode?: PermissionMode; skipWorktree?: boolean },
  ) => {
    setInput(text);
    inputValueRef.current = text;
    permissionModeOverrideRef.current = options?.permissionMode ?? null;
    skipWorktreeOverrideRef.current = Boolean(options?.skipWorktree);
    try {
      await handleSubmitRef.current?.(createFakeSubmitEvent());
    } finally {
      permissionModeOverrideRef.current = null;
      skipWorktreeOverrideRef.current = false;
    }
  }, [setInput]);

  // naru: one-click "Compact conversation now" from the context meter panel.
  // Passes an explicit draft so any unsent text in the composer stays intact.
  const compactNow = useCallback(() => {
    void handleSubmitRef.current?.(createFakeSubmitEvent(), {
      content: '/compact',
      attachments: [],
    });
  }, []);

  // naru: clear any one-shot worktree chip override or typed name whenever the
  // composer moves to another project or session so state never leaks across.
  useEffect(() => {
    resetStartInWorktree();
  }, [selectedProjectId, sessionKey]);

  useEffect(() => {
    inputValueRef.current = input;
  }, [input]);

  // Swap in the open scope's draft, and pick up one that arrives from another
  // device with the hydrated drafts.
  useEffect(() => {
    if (!draftScope) {
      setAttachedFilesState((previous) => (previous.scope === null && previous.files.length === 0 ? previous : { scope: null, files: [] }));
      return;
    }

    const restoredFiles = readDraftFiles(draftScope);
    setAttachedFilesState((previous) => (
      previous.scope === draftScope && previous.files === restoredFiles
        ? previous
        : { scope: draftScope, files: restoredFiles }
    ));
    setFileErrors(new Map());

    const restoreDraft = () => {
      const savedInput = readDraftText(draftScope);
      setInputState((previous) => {
        if (previous.scope === draftScope && previous.value === savedInput) {
          return previous;
        }
        inputValueRef.current = savedInput;
        return { scope: draftScope, value: savedInput };
      });
    };

    restoreDraft();
    return subscribeToChatDrafts(restoreDraft);
  }, [draftScope]);

  // Only persist text that was typed for the scope it is about to be written
  // to; see the inputState declaration for why the scope travels with the text.
  useEffect(() => {
    if (!draftScope || inputState.scope !== draftScope) {
      return;
    }
    writeDraftText(draftScope, inputState.value);
  }, [inputState, draftScope]);

  // The card is never written back to storage: the server owns the queued
  // message, and this page's copy of it may already be out of date (sent, or
  // added to from another tab). Queueing appends on the server; editing and
  // deleting clear it there.

  // Switching sessions swaps in that session's queued draft. Browser File
  // objects are local to the mounted composer, while their already-uploaded
  // descriptors restore from storage and remain sendable.
  useEffect(() => {
    queuedDraftSessionRef.current = sessionKey;
    if (!sessionKey) {
      setQueuedDraft(null);
      return;
    }
    setQueuedDraft(restoreQueuedDraft(sessionKey));
  }, [sessionKey]);

  useEffect(() => {
    if (!textareaRef.current) {
      return;
    }
    if (lastAutosizedInputRef.current === input) {
      return;
    }
    // Re-run for restored drafts and programmatic input changes. User typing is
    // already resized in onInput, so this avoids doing the same forced layout twice.
    resizeTextarea(textareaRef.current);
  }, [input, resizeTextarea]);

  useEffect(() => {
    if (!textareaRef.current || input.trim()) {
      return;
    }
    textareaRef.current.style.height = 'auto';
    setIsTextareaExpanded(false);
  }, [input]);

  const handleInputChange = useCallback(
    (event: ChangeEvent<HTMLTextAreaElement>) => {
      const newValue = event.target.value;
      const cursorPos = event.target.selectionStart;

      setInput(newValue);
      inputValueRef.current = newValue;
      setCursorPosition(cursorPos);

      if (!newValue.trim()) {
        event.target.style.height = 'auto';
        setIsTextareaExpanded(false);
        resetCommandMenuState();
        return;
      }

      handleCommandInputChange(newValue, cursorPos);
    },
    [handleCommandInputChange, resetCommandMenuState, setCursorPosition],
  );

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if (handleCommandMenuKeyDown(event)) {
        return;
      }

      if (handleFileMentionsKeyDown(event)) {
        return;
      }

      if (handleHistoryKeyDown(event)) {
        return;
      }

      if (
        event.key === 'Tab'
        && event.shiftKey
        && !event.ctrlKey
        && !event.metaKey
        && !event.altKey
        && !showFileDropdown
        && !showCommandMenu
      ) {
        event.preventDefault();
        cyclePermissionMode();
        return;
      }

      // naru (T7-1): accept next-step prompt hint with `→` in an empty composer
      // (Shift+Tab stays bound to permission-mode cycling).
      if (
        event.key === 'ArrowRight'
        && !event.ctrlKey
        && !event.metaKey
        && !event.altKey
        && !event.shiftKey
        && !inputValueRef.current
        && promptHint
        && !showFileDropdown
        && !showCommandMenu
        && !event.nativeEvent.isComposing
        && !isComposingRef.current
      ) {
        event.preventDefault();
        setInput(promptHint);
        inputValueRef.current = promptHint;
        return;
      }

      if (event.key === 'Enter') {
        const endedJustNow =
          performance.now() - lastCompositionEndAtRef.current < SAFARI_IME_RACE_WINDOW_MS;
        if (event.nativeEvent.isComposing || isComposingRef.current || endedJustNow) {
          return;
        }

        // While a turn is in flight the modifier combo picks the send mode
        // instead of just submitting: Enter alone always stays "after turn"
        // (the pre-existing queue behaviour); which combo maps to steer vs.
        // interrupt swaps once `sendByCtrlEnter` claims plain Ctrl+Enter as
        // the idle send key. Shift+Enter (no other modifier) is left alone in
        // both cases so it still inserts a newline.
        if (isLoading) {
          // A shortcut that maps to 'steer' on a provider that can't fold
          // into a running turn (see `canSteer`) falls back to 'queue'
          // instead — handleSubmit would silently do the same, but
          // resolving here too keeps the persisted last-used mode itself
          // from being stamped 'steer' for a provider that will never honor
          // it.
          const resolveMode = (requested: ComposerSendMode): ComposerSendMode =>
            requested === 'steer' && !canSteer ? 'queue' : requested;

          if (!sendByCtrlEnter) {
            if (event.ctrlKey || event.metaKey) {
              event.preventDefault();
              const mode = resolveMode(event.shiftKey ? 'interrupt' : 'steer');
              setSendMode(mode);
              handleSubmit(event, undefined, { mode });
              return;
            }
            if (!event.shiftKey) {
              event.preventDefault();
              setSendMode('queue');
              handleSubmit(event, undefined, { mode: 'queue' });
            }
            return;
          }

          if ((event.ctrlKey || event.metaKey) && event.altKey && !event.shiftKey) {
            event.preventDefault();
            setSendMode('interrupt');
            handleSubmit(event, undefined, { mode: 'interrupt' });
            return;
          }
          if ((event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey) {
            event.preventDefault();
            const mode = resolveMode('steer');
            setSendMode(mode);
            handleSubmit(event, undefined, { mode });
            return;
          }
          if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey) {
            event.preventDefault();
            setSendMode('queue');
            handleSubmit(event, undefined, { mode: 'queue' });
          }
          return;
        }

        if ((event.ctrlKey || event.metaKey) && !event.shiftKey) {
          event.preventDefault();
          handleSubmit(event);
        } else if (!event.shiftKey && !event.ctrlKey && !event.metaKey && !sendByCtrlEnter) {
          event.preventDefault();
          handleSubmit(event);
        }
      }
    },
    [
      canSteer,
      cyclePermissionMode,
      handleCommandMenuKeyDown,
      handleFileMentionsKeyDown,
      handleHistoryKeyDown,
      handleSubmit,
      isLoading,
      promptHint,
      sendByCtrlEnter,
      setInput,
      setSendMode,
      showCommandMenu,
      showFileDropdown,
    ],
  );

  const acceptPromptHint = useCallback(() => {
    if (!promptHint) return;
    setInput(promptHint);
    inputValueRef.current = promptHint;
    window.requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      if (!textarea) return;
      textarea.focus();
      const end = promptHint.length;
      textarea.setSelectionRange(end, end);
    });
  }, [promptHint, setInput]);

  const handleTextareaClick = useCallback(
    (event: MouseEvent<HTMLTextAreaElement>) => {
      setCursorPosition(event.currentTarget.selectionStart);
    },
    [setCursorPosition],
  );

  const handleTextareaInput = useCallback(
    (event: FormEvent<HTMLTextAreaElement>) => {
      const target = event.currentTarget;
      resizeTextarea(target);
      setCursorPosition(target.selectionStart);
      syncInputOverlayScroll(target);
    },
    [resizeTextarea, setCursorPosition, syncInputOverlayScroll],
  );

  const handleClearInput = useCallback(() => {
    setInput('');
    inputValueRef.current = '';
    resetCommandMenuState();
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.focus();
    }
    setIsTextareaExpanded(false);
  }, [resetCommandMenuState]);

  const handleAbortSession = useCallback(() => {
    if (!canAbortSession) {
      return;
    }

    const targetSessionId = selectedSession?.id || currentSessionId || null;
    if (!targetSessionId) {
      console.warn('Abort requested but no session ID is available.');
      return;
    }

    // The backend resolves the provider from the session row, so no provider
    // field is needed here.
    sendMessage({
      type: 'chat.abort',
      sessionId: targetSessionId,
    });
  }, [canAbortSession, currentSessionId, selectedSession?.id, sendMessage]);

  const handleGrantToolPermission = useCallback(
    (suggestion: { entry: string; toolName: string }) => {
      if (!suggestion || provider !== 'claude') {
        return { success: false };
      }
      return grantClaudeToolPermission(suggestion.entry);
    },
    [provider],
  );

  const handlePermissionDecision = useCallback(
    (
      requestIds: string | string[],
      decision: { allow?: boolean; message?: string; rememberEntry?: string | null; updatedInput?: unknown },
    ) => {
      const ids = Array.isArray(requestIds) ? requestIds : [requestIds];
      const validIds = ids.filter(Boolean);
      if (validIds.length === 0) {
        return;
      }

      validIds.forEach((requestId) => {
        sendMessage({
          type: 'chat.permission-response',
          requestId,
          allow: Boolean(decision?.allow),
          updatedInput: decision?.updatedInput,
          message: decision?.message,
          rememberEntry: decision?.rememberEntry,
        });
      });

      setPendingPermissionRequests((previous) =>
        previous.filter((request) => !validIds.includes(request.requestId)),
      );
    },
    [sendMessage, setPendingPermissionRequests],
  );

  const [isInputFocused, setIsInputFocused] = useState(false);

  const handleInputFocusChange = useCallback(
    (focused: boolean) => {
      setIsInputFocused(focused);
    },
    [],
  );

  /** Loads an already-sent message back into the composer to be replaced. */
  const beginEditMessage = useCallback((message: ChatMessage) => {
    if (!message.transcriptAnchorId) return;
    setEditingAnchorId(message.transcriptAnchorId);
    setInput(message.content || '');
    inputValueRef.current = message.content || '';
    textareaRef.current?.focus();
  }, [setInput]);

  const cancelEditMessage = useCallback(() => {
    setEditingAnchorId(null);
    setInput('');
    inputValueRef.current = '';
  }, [setInput]);

  return {
    input,
    setInput,
    editingAnchorId,
    beginEditMessage,
    cancelEditMessage,
    acceptPromptHint,
    textareaRef,
    inputHighlightRef,
    isTextareaExpanded,
    slashCommandsCount,
    filteredCommands,
    frequentCommands,
    commandQuery,
    showCommandMenu,
    selectedCommandIndex,
    resetCommandMenuState,
    handleCommandSelect,
    handleToggleCommandMenu,
    showFileDropdown,
    filteredFiles: filteredFiles as MentionableFile[],
    selectedFileIndex,
    renderInputWithMentions,
    selectFile,
    attachedFiles,
    setAttachedFiles,
    uploadProgress,
    fileErrors,
    getRootProps,
    getInputProps,
    isDragActive,
    addAttachmentFiles: handleAttachmentFiles,
    openAttachmentPicker: open,
    handleSubmit,
    queuedDraft,
    editQueuedDraft,
    deleteQueuedDraft,
    sendQueuedDraft,
    sendMode,
    setSendMode,
    canSteer,
    handleSteerAcked,
    handleSteerRejected,
    handleSteerSettled,
    handleVoiceTranscript,
    submitComposerText,
    compactNow,
    handleInputChange,
    handleKeyDown,
    handlePaste,
    handleTextareaClick,
    handleTextareaInput,
    syncInputOverlayScroll,
    handleClearInput,
    handleAbortSession,
    handlePermissionDecision,
    handleGrantToolPermission,
    handleInputFocusChange,
    isInputFocused,
    commandModalPayload,
    closeCommandModal,
    showCostModal,
  };
}
