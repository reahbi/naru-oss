import type { CodexSpeed } from '@shared/codexSpeed';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowDownIcon, MessageCircleQuestion } from 'lucide-react';

import { QUICK_ASK_PERMISSION_MODE, takePendingQuickAsk, usePaletteOpsRegister } from '@/modules/command-palette';
import {
  registerActiveChatSnapshotReceiver,
  snapshotPayloadToFile,
  takePendingWindowSnapshot,
  WINDOW_SNAPSHOT_EVENT,
  type WindowSnapshotPayload,
} from '@/modules/command-palette/windowSnapshot';
import { useWebSocket } from '@/shared/context/WebSocketContext';
import PermissionContext from '@/modules/chat/context/PermissionContext';
import { MarkdownWorkspaceContext } from '@/modules/chat/context/MarkdownWorkspaceContext';
import { TranscriptSessionContext } from '@/modules/chat/context/TranscriptSessionContext';
import { api } from '@/shared/api';
import type {
  ChatMessage,
  LLMProvider,
  Project,
  ProjectSession,
  SessionEstablishedContext,
  SessionNavigationOptions,
} from '@/shared/types';
import { useChatProviderState } from '@/modules/chat/hooks/useChatProviderState';
import { useScheduledMessages } from '@/modules/chat/composer/useScheduledMessages';
import type { ScheduleRequest } from '@/modules/chat/composer/useScheduledMessages';
import { sessionListRows } from '@/modules/schedules/scheduleFormat';
import { useRefreshSchedulesWhenProcessingEnds } from '@/modules/schedules/useRefreshOnTurnEnd';
import { useChatSessionState } from '@/modules/chat/hooks/useChatSessionState';
import { useChatRealtimeHandlers } from '@/modules/chat/hooks/useChatRealtimeHandlers';
import { useChatComposerState } from '@/modules/chat/hooks/useChatComposerState';
import { useEscapeToAbortSession } from '@/modules/chat/hooks/useEscapeToAbortSession';
import { useWindowFileDrop } from '@/modules/chat/hooks/useWindowFileDrop';
import type { ComposerSendMode } from '@/modules/chat/hooks/useChatComposerState';
import { useSessionStore } from '@/modules/chat/hooks/useSessionStore';
import {
  useProcessingSessions,
  useSessionProtectionActions,
  useWatchingSessions,
} from '@/shared/context/SessionProtectionContext';
import { workTasks } from '@/shared/watchTasks';
import ChatMessagesPane from '@/modules/chat/transcript/ChatMessagesPane';
import { ChatBackdropLayer } from '@/shared/ui';
import { AgentRail } from '@/modules/chat/transcript/AgentRail';
import SideChatDrawer from '@/modules/chat/transcript/SideChatDrawer';
import { CrossAgentsContext, SubagentChildBanner, useCrossAgents, type CrossAgentsValue } from '@/modules/chat/transcript/CrossAgents';
import { SessionHandoffBanner, useSessionHandoff } from '@/modules/chat/transcript/SessionHandoffBanner';
import type { HandoffProviderOption } from '@/modules/chat/composer/ComposerModelMenu';
import { listChangedFiles } from '@/modules/chat/utils/changedFiles';
import { useWorkspaceCommands } from '@/shared/context/WorkspaceCommandsContext';
import { PROJECTS_CHANGED_EVENT } from '@/shared/naruComputer';
import { worktreeLabel } from '@/shared/worktreeProjects';
import WorktreeBar from '@/modules/chat/WorktreeBar';
import { cn } from '@/shared/utils';
import ChatComposer from '@/modules/chat/composer/ChatComposer';
import { usePlanUsageOverview, type OverviewProviderId } from '@/modules/chat/hooks/usePlanUsage';
import { switchProviderAccount } from '@/modules/provider-auth/hooks/useProviderAccounts';
import PlanUsageOverviewStrip, { type AccountSwitchFeedback } from '@/modules/chat/composer/PlanUsageOverviewStrip';
import { writeSelectedProvider } from '@/shared/selectedProvider';
import { useUiPreferenceOr } from '@/shared/context/UiPreferencesContext';
import { deriveNextPromptHint } from '@/modules/chat/utils/nextPromptHint';
import CommandResultModal from '@/modules/chat/modals/CommandResultModal';

type ChatInterfaceProps = {
  isActive: boolean;
  selectedProject: Project | null;
  selectedSession: ProjectSession | null;
  ws: WebSocket | null;
  sendMessage: (message: unknown) => void;
  onFileOpen?: (filePath: string, diffInfo?: any) => void;
  onNavigateToSession?: (targetSessionId: string, options?: SessionNavigationOptions) => void;
  onSessionEstablished?: (sessionId: string, context: SessionEstablishedContext) => void;
  onShowSettings?: () => void;
  showRawParameters?: boolean;
  showThinking?: boolean;
  sendByCtrlEnter?: boolean;
  externalMessageUpdate?: number;
  newSessionTrigger?: number;
};

/**
 * Used by the project-workspace module (via the chat barrel) to render a
 * project session's chat tab; it owns the session, provider, realtime and
 * composer state that ChatMessagesPane and ChatComposer render.
 */
/** The chat width from which the agent panel sits beside it (the panel takes 320px of it). */
const AGENT_RAIL_MIN_CHAT_WIDTH = 960;

function ChatInterface({
  isActive,
  selectedProject,
  selectedSession,
  ws,
  sendMessage,
  onFileOpen,
  onNavigateToSession,
  onSessionEstablished,
  onShowSettings,
  showRawParameters,
  showThinking,
  sendByCtrlEnter,
  externalMessageUpdate,
  newSessionTrigger,
}: ChatInterfaceProps) {
  const { subscribe } = useWebSocket();
  const { t, i18n } = useTranslation('chat');
  const processingSessions = useProcessingSessions();
  const {
    markSessionProcessing: onSessionProcessing,
    markSessionIdle: onSessionIdle,
    markSessionBackground: onSessionBackground,
    getSessionActivity,
  } = useSessionProtectionActions();

  const sessionStore = useSessionStore();
  const streamTimerRef = useRef<number | null>(null);
  const accumulatedStreamRef = useRef('');
  // When each session's `chat.subscribe` was last sent; idle acks older than
  // a later local request are discarded as stale.
  const statusCheckSentAtRef = useRef(new Map<string, number>());
  // Highest live `seq` observed per session. Written by the realtime handler
  // on every sequenced frame, read whenever a `chat.subscribe` is sent so the
  // server replays only the events this client actually missed.
  const lastSeqRef = useRef(new Map<string, number>());

  const resetStreamingState = useCallback(() => {
    if (streamTimerRef.current) {
      clearTimeout(streamTimerRef.current);
      streamTimerRef.current = null;
    }
    accumulatedStreamRef.current = '';
  }, []);

  const {
    provider,
    setProvider,
    providerModels,
    setStoredProviderModel,
    currentProviderEffort,
    currentCodexSpeed,
    currentClaudeFast,
    currentProviderEffortOptions,
    currentProviderModel,
    sendProviderModel,
    currentProviderModelOptions,
    permissionMode,
    pendingPermissionRequests,
    setPendingPermissionRequests,
    availablePermissionModes,
    selectPermissionMode,
    cyclePermissionMode,
    providerModelCatalog,
    providerModelsLoading,
    providerModelActions,
    selectProviderModel,
    selectProviderEffort,
    resolvePermissionModeForProvider,
    supportsMessageEditing,
    supportsSessionForking,
  } = useChatProviderState({
    newSessionTrigger,
    selectedSession,
    selectedProject,
  });

  const {
    chatMessages,
    addMessage,
    sessionActivity,
    isProcessing,
    canAbortSession,
    currentSessionId,
    setCurrentSessionId,
    isLoadingSessionMessages,
    isLoadingMoreMessages,
    hasMoreMessages,
    totalMessages,
    isUserScrolledUp,
    setIsUserScrolledUp,
    tokenBudget,
    setTokenBudget,
    visibleMessageCount,
    visibleMessages,
    loadEarlierMessages,
    revealMessage,
    loadTranscriptForFind,
    loadAllMessages,
    loadFullTranscript,
    allMessagesLoaded,
    isLoadingAllMessages,
    loadAllJustFinished,
    showLoadAllOverlay,
    createDiff,
    scrollContainerRef,
    scrollToBottom,
    scrollToBottomAndReset,
    handleScroll,
    requestLatestMessages,
  } = useChatSessionState({
    isActive,
    selectedProject,
    selectedSession,
    ws,
    sendMessage,
    externalMessageUpdate,
    newSessionTrigger,
    processingSessions,
    onSessionIdle,
    resetStreamingState,
    statusCheckSentAtRef,
    lastSeqRef,
    sessionStore,
  });

  // Brand-new conversation: the composer allocated a stable session id via
  // the session gateway before the first send. Record it locally and put it
  // in the URL — this id never changes again, so there is no later handoff.
  // naru: set while a quick ask (Alt+Space) is being sent, so the session it
  // creates remembers the bypass mode before the composer reads it back.
  const quickAskSessionPendingRef = useRef(false);
  const handleSessionEstablished = useCallback<NonNullable<ChatInterfaceProps['onSessionEstablished']>>((sessionId, context) => {
    const modeToPersist = quickAskSessionPendingRef.current
      ? QUICK_ASK_PERMISSION_MODE
      : permissionMode === 'plan'
        ? 'plan'
        : null;
    if (modeToPersist) {
      try {
        localStorage.setItem(`permissionMode-${sessionId}`, modeToPersist);
      } catch {
        // Storage blocked: only the first turn runs in this mode.
      }
    }
    setCurrentSessionId(sessionId);
    onSessionEstablished?.(sessionId, context);
    onNavigateToSession?.(sessionId);
  }, [permissionMode, setCurrentSessionId, onSessionEstablished, onNavigateToSession]);

  const showPromptHints = useUiPreferenceOr('showPromptHints', true);
  const [sdkPromptSuggestions, setSdkPromptSuggestions] = useState<Map<string, string>>(new Map());
  const handlePromptSuggestion = useCallback((sid: string, suggestion: string | null) => {
    setSdkPromptSuggestions((previous) => {
      const next = new Map(previous);
      if (suggestion && suggestion.trim()) {
        next.set(sid, suggestion.trim());
      } else {
        next.delete(sid);
      }
      return next;
    });
  }, []);
  const activeHintSessionId = selectedSession?.id || currentSessionId || null;
  const activeSdkSuggestion = activeHintSessionId ? sdkPromptSuggestions.get(activeHintSessionId) ?? null : null;
  const promptHint = useMemo(
    () =>
      deriveNextPromptHint({
        messages: chatMessages,
        isLoading: isProcessing,
        sdkSuggestion: activeSdkSuggestion,
        language: i18n.language,
        enabled: showPromptHints,
      }),
    [chatMessages, isProcessing, activeSdkSuggestion, i18n.language, showPromptHints],
  );

  useEffect(() => {
    if (!isProcessing || !activeHintSessionId) return;
    handlePromptSuggestion(activeHintSessionId, null);
  }, [isProcessing, activeHintSessionId, handlePromptSuggestion]);

  const {
    input,
    setInput,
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
    filteredFiles,
    selectedFileIndex,
    renderInputWithMentions,
    selectFile,
    attachedFiles,
    uploadProgress,
    setAttachedFiles,
    fileErrors,
    getRootProps,
    getInputProps,
    isDragActive,
    addAttachmentFiles,
    openAttachmentPicker,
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
    compactNow,
    editingAnchorId,
    beginEditMessage,
    cancelEditMessage,
    acceptPromptHint,
  } = useChatComposerState({
    selectedProject,
    selectedSession,
    currentSessionId,
    provider,
    permissionMode,
    cyclePermissionMode,
    currentProviderModel: sendProviderModel,
    currentCodexSpeed,
    currentClaudeFast,
    currentProviderEffort,
    isLoading: isProcessing,
    canAbortSession,
    tokenBudget,
    sendMessage,
    sendByCtrlEnter,
    onSessionProcessing,
    onSessionEstablished: handleSessionEstablished,
    onFileOpen,
    onShowSettings,
    scrollToBottom,
    addMessage,
    setIsUserScrolledUp,
    setPendingPermissionRequests,
    resolvePermissionModeForProvider,
    promptHint,
  });

  // naru: a file dropped anywhere on the chat screen attaches, not only on the composer box.
  const isDraggingFilesOverWindow = useWindowFileDrop({
    enabled: isActive && Boolean(selectedProject),
    onFiles: addAttachmentFiles,
  });

  // naru (T1 SnapShots): receives global window captures (Alt+Shift+V) and attaches them
  // into the current composer preview without auto-sending.
  useEffect(() => {
    if (!isActive || !selectedProject) return undefined;
    const unregister = registerActiveChatSnapshotReceiver();
    const attachSnapshot = (payload: WindowSnapshotPayload | null | undefined) => {
      if (!payload) return;
      const win = window as Window & { __naruWindowSnapshot?: WindowSnapshotPayload };
      if (win.__naruWindowSnapshot === payload) win.__naruWindowSnapshot = undefined;
      const file = snapshotPayloadToFile(payload);
      if (!file) return;
      addAttachmentFiles([file]);
      window.requestAnimationFrame(() => {
        textareaRef.current?.focus();
      });
    };
    const onSnapshot = (event: Event) => {
      attachSnapshot((event as CustomEvent<WindowSnapshotPayload | null>).detail);
    };
    window.addEventListener(WINDOW_SNAPSHOT_EVENT, onSnapshot);
    const pending = takePendingWindowSnapshot();
    if (pending) attachSnapshot(pending);
    return () => {
      window.removeEventListener(WINDOW_SNAPSHOT_EVENT, onSnapshot);
      unregister();
    };
  }, [isActive, selectedProject, addAttachmentFiles, textareaRef]);

  const [sideChatOpen, setSideChatOpen] = useState(false);

  // Threads the composer's chosen send mode (queue/steer/interrupt) through to
  // `handleSubmit`'s `queuedSubmission` slot, which the direct-form `onSubmit`
  // prop never needs to fill in.
  const handleSubmitWithMode = useCallback(
    (
      event: Parameters<typeof handleSubmit>[0],
      submitOptions?: { mode?: ComposerSendMode },
    ) => {
      const trimmedInput = input.trim();
      if ((trimmedInput === '/side' || trimmedInput.startsWith('/side ')) && (selectedSession?.id || currentSessionId)) {
        event.preventDefault();
        setInput('');
        setSideChatOpen(true);
        return;
      }
      return handleSubmit(event, undefined, submitOptions);
    },
    [handleSubmit, input, setInput, selectedSession?.id, currentSessionId],
  );

  // On WebSocket reconnect, request a bounded persisted-tail sync (deferred
  // while Chat is hidden), then re-subscribe — the
  // `chat_subscribed` ack restores or clears the activity indicator, replays
  // missed live events, and re-attaches a still-running stream to this socket.
  const handleWebSocketReconnect = useCallback(async () => {
    if (!selectedProject || !selectedSession) return;
    await requestLatestMessages(selectedSession.id, isActive);
    statusCheckSentAtRef.current.set(selectedSession.id, Date.now());
    sendMessage({
      type: 'chat.subscribe',
      sessions: [{
        sessionId: selectedSession.id,
        lastSeq: lastSeqRef.current.get(selectedSession.id) ?? 0,
      }],
    });
  }, [isActive, requestLatestMessages, selectedProject, selectedSession, sendMessage]);

  useChatRealtimeHandlers({
    isActive,
    subscribe,
    provider,
    selectedSession,
    currentSessionId,
    setTokenBudget,
    pendingPermissionRequests,
    setPendingPermissionRequests,
    streamTimerRef,
    accumulatedStreamRef,
    lastSeqRef,
    statusCheckSentAtRef,
    onSessionProcessing,
    onSessionIdle,
    onSessionBackground,
    onSteerAcked: handleSteerAcked,
    onSteerRejected: handleSteerRejected,
    onSteerSettled: handleSteerSettled,
    getSessionActivity,
    onWebSocketReconnect: handleWebSocketReconnect,
    requestLatestMessages,
    sessionStore,
    onPromptSuggestion: handlePromptSuggestion,
  });

  // Lets other modules (the quick settings Commands tab) hand text to the
  // composer: append it after a separating space, then focus the textarea with
  // the caret at the end once React has rendered the new value.
  const insertComposerText = useCallback((text: string) => {
    setInput((previous) => {
      const separator = previous && !/\s$/.test(previous) ? ' ' : '';
      return `${previous}${separator}${text}`;
    });
    window.requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      if (!textarea) {
        return;
      }
      textarea.focus();
      const caretPosition = textarea.value.length;
      textarea.setSelectionRange(caretPosition, caretPosition);
    });
  }, [setInput, textareaRef]);

  usePaletteOpsRegister({ insertComposerText });

  // naru: text typed into the desktop quick-ask box (Alt+Space) waits for the
  // new chat it started; once that chat is on screen, send it. The timeout lets
  // the new-chat reset and the project's draft swap finish first.
  const selectedProjectId = selectedProject?.projectId;
  useEffect(() => {
    if (!isActive || selectedSession || currentSessionId) return;
    const text = takePendingQuickAsk(selectedProjectId);
    if (!text) return;
    // Quick asks always run without permission prompts (user, 2026-11-07);
    // the session keeps that mode for its later turns.
    quickAskSessionPendingRef.current = true;
    window.setTimeout(() => {
      void submitComposerText(text, { permissionMode: QUICK_ASK_PERMISSION_MODE, skipWorktree: true }).finally(() => {
        quickAskSessionPendingRef.current = false;
      });
    }, 0);
  }, [currentSessionId, isActive, newSessionTrigger, selectedProjectId, selectedSession, submitComposerText]);

  // Escape stops the running turn, except where it already means something
  // else (a rename field, the terminal, an open menu or dialog) — upstream #1791.
  useEscapeToAbortSession({
    canAbortSession,
    onAbortSession: handleAbortSession,
    composerRef: textareaRef,
  });

  useEffect(() => {
    return () => {
      resetStreamingState();
    };
  }, [resetStreamingState]);

  /**
   * Branches the conversation into a new session that ends at this message,
   * then opens it. The session being viewed is left exactly as it was.
   */
  const handleForkFromMessage = useCallback(async (message: ChatMessage) => {
    const anchorId = message.transcriptAnchorId;
    const sourceSessionId = selectedSession?.id;
    if (!anchorId || !sourceSessionId) return;

    try {
      const response = await api.forkSession(sourceSessionId, { upToAnchorId: anchorId });
      const payload = await response.json();
      const forkedSessionId = payload?.data?.sessionId;
      if (!response.ok || typeof forkedSessionId !== 'string') {
        throw new Error(payload?.message || `HTTP ${response.status}`);
      }
      onNavigateToSession?.(forkedSessionId);
    } catch (error) {
      console.error('Error forking session:', error);
    }
  }, [onNavigateToSession, selectedSession?.id]);

  const { scheduledMessages, schedule: scheduleMessage, cancel: cancelScheduledMessage } =
    useScheduledMessages(currentSessionId || selectedSession?.id || null);
  // naru (M11 W6): Claude may have set a schedule in the turn that just ended.
  useRefreshSchedulesWhenProcessingEnds(isProcessing);

  /**
   * Hands the composer's current text to the server to send later, and clears
   * the box as a send would — the message has left the composer either way.
   */
  const handleScheduleMessage = useCallback(async (request: ScheduleRequest) => {
    const content = input.trim();
    if (!content) return;

    // naru (2026-12-10): the model the composer is on is not sent — a model picked in the menu is
    // (`request.modelChoice`); otherwise Settings › Schedules or the conversation's model at the time.
    const scheduled = await scheduleMessage({
      ...request,
      content,
      options: { permissionMode },
    });
    if (scheduled) {
      setInput('');
    }
  }, [input, permissionMode, scheduleMessage, setInput]);

  // The agent panel sits beside the chat only when the chat is wide enough
  // to give it room; a narrower chat keeps the strip above the transcript.
  const [chatRow, setChatRow] = useState<HTMLDivElement | null>(null);
  const [showAgentRail, setShowAgentRail] = useState(false);
  // naru (cross-model-subagents): work this conversation handed other AIs (rail cards), and its parent when it is one of them.
  const crossAgents = useCrossAgents(selectedSession?.id || currentSessionId || null);
  const openCrossAgentChat = useCallback((targetSessionId: string) => onNavigateToSession?.(targetSessionId), [onNavigateToSession]);
  // naru: the runs and their actions for the transcript's run_agent cards and the narrow-screen strip.
  const crossAgentsValue = useMemo<CrossAgentsValue>(() => ({
    runs: crossAgents.runs,
    onOpenChat: openCrossAgentChat,
    onStop: (runId: string) => void crossAgents.stop(runId),
    // The same frame the chat's approval card sends; requestId routes it to the sub-agent's run.
    onAnswer: (requestId: string, allow: boolean) => sendMessage({ type: 'chat.permission-response', requestId, allow }),
  }), [crossAgents.runs, crossAgents.stop, openCrossAgentChat, sendMessage]);
  // naru (cross-provider session handoff): metadata when this conversation continues from another AI.
  const activeSessionId = selectedSession?.id || currentSessionId || null;
  const { handoff: sessionHandoff } = useSessionHandoff(activeSessionId, isProcessing);
  const [isHandingOff, setIsHandingOff] = useState(false);
  const [handoffError, setHandoffError] = useState<string | null>(null);
  const handoffErrorTimerRef = useRef<number | null>(null);
  const pendingHandoffDraftRef = useRef<{ sessionId: string; text: string } | null>(null);

  useEffect(() => () => {
    if (handoffErrorTimerRef.current !== null) {
      window.clearTimeout(handoffErrorTimerRef.current);
    }
  }, []);

  useEffect(() => {
    const carried = pendingHandoffDraftRef.current;
    if (!carried || carried.sessionId !== activeSessionId) return;
    pendingHandoffDraftRef.current = null;
    if (carried.text.trim()) {
      setInput(carried.text);
      window.setTimeout(() => textareaRef.current?.focus(), 60);
    }
  }, [activeSessionId, setInput, textareaRef]);

  const showHandoffError = useCallback((message: string) => {
    setHandoffError(message);
    if (handoffErrorTimerRef.current !== null) {
      window.clearTimeout(handoffErrorTimerRef.current);
    }
    handoffErrorTimerRef.current = window.setTimeout(() => {
      setHandoffError(null);
      handoffErrorTimerRef.current = null;
    }, 6_000);
  }, []);

  const handoffProviders = useMemo<HandoffProviderOption[]>(() => {
    if (!activeSessionId) return [];
    const labels: Record<LLMProvider, string> = {
      claude: t('messageTypes.claude'),
      gemini: t('messageTypes.gemini', { defaultValue: 'Gemini' }),
      codex: t('messageTypes.codex'),
      cursor: t('messageTypes.cursor'),
      opencode: t('messageTypes.opencode', { defaultValue: 'OpenCode' }),
    };
    const coreProviders: LLMProvider[] = ['claude', 'gemini', 'codex'];
    const extraProviders: LLMProvider[] = ['cursor', 'opencode'];
    const candidates: LLMProvider[] = [
      ...coreProviders,
      ...extraProviders.filter((candidate) => (providerModelCatalog[candidate]?.OPTIONS?.length ?? 0) > 0),
    ];
    return candidates
      .filter((candidate) => candidate !== provider)
      .map((candidate) => ({
        provider: candidate,
        label: labels[candidate],
        models: (providerModelCatalog[candidate]?.OPTIONS ?? []).filter(
          (option) => option.value !== 'auto' && option.value !== 'default',
        ),
      }));
  }, [activeSessionId, provider, providerModelCatalog, t]);

  const handleHandoffToProvider = useCallback(async (targetProvider: LLMProvider, targetModel?: string | null) => {
    const sourceSessionId = selectedSession?.id || currentSessionId || null;
    if (!sourceSessionId || isProcessing || isHandingOff || targetProvider === provider) return;

    setIsHandingOff(true);
    setHandoffError(null);
    const draftToCarry = input;
    try {
      const response = await api.handoffSession(sourceSessionId, {
        targetProvider,
        model: targetModel ?? null,
      });
      const payload = (await response.json()) as {
        data?: { sessionId?: string };
        error?: { message?: string };
        message?: string;
      };
      const nextSessionId = payload?.data?.sessionId;
      if (!response.ok || typeof nextSessionId !== 'string') {
        throw new Error(payload?.error?.message || payload?.message || `HTTP ${response.status}`);
      }
      if (draftToCarry.trim()) {
        pendingHandoffDraftRef.current = { sessionId: nextSessionId, text: draftToCarry };
      }
      onNavigateToSession?.(nextSessionId);
    } catch (error) {
      const message = error instanceof Error && error.message ? error.message : String(error);
      showHandoffError(t('sessionHandoff.failed', { message }));
    } finally {
      setIsHandingOff(false);
    }
  }, [currentSessionId, input, isHandingOff, isProcessing, onNavigateToSession, provider, selectedSession?.id, showHandoffError, t]);

  const handleContinueHandoffNow = useCallback((prompt: string) => {
    const draft = input;
    void submitComposerText(prompt).finally(() => {
      if (draft.trim()) setInput(draft);
    });
  }, [input, setInput, submitComposerText]);
  useEffect(() => {
    if (!chatRow || typeof ResizeObserver === 'undefined') {
      return undefined;
    }
    const observer = new ResizeObserver(([entry]) => {
      setShowAgentRail(entry.contentRect.width >= AGENT_RAIL_MIN_CHAT_WIDTH);
    });
    observer.observe(chatRow);
    return () => observer.disconnect();
  }, [chatRow]);
  // naru: with the panel beside the chat, the session's schedules are cards
  // there instead of rows stacked over the transcript above the input.
  const railSchedules = useMemo(() => sessionListRows(scheduledMessages, new Date()), [scheduledMessages]);
  const workspaceCommands = useWorkspaceCommands();
  // naru: a conversation that has not started draws its box in the middle, not at the bottom.
  const isNewChat = chatMessages.length === 0 && !selectedSession && !currentSessionId && !isLoadingSessionMessages && !isProcessing;
  const changedFiles = useMemo(() => listChangedFiles(chatMessages, createDiff), [chatMessages, createDiff]);

  // naru: a conversation working in a git worktree gets a strip saying so, with
  // the way back into the original checkout.
  const worktreeRepository = useMemo(() => {
    const repositoryId = selectedProject?.worktreeOf?.projectId;
    if (!repositoryId) return null;
    return workspaceCommands?.projects.find((project) => project.projectId === repositoryId) ?? null;
  }, [selectedProject?.worktreeOf?.projectId, workspaceCommands?.projects]);
  const worktreeName = selectedProject?.worktreeOf
    ? (worktreeRepository ? worktreeLabel(selectedProject, worktreeRepository) : selectedProject.displayName)
    : null;
  const requestWorktreeMerge = useCallback(() => {
    // The request replaces the composer's text to send, so a draft in progress
    // is put back afterwards.
    const draft = input;
    void submitComposerText(t('worktree.mergeRequest', { defaultValue: 'Merge this worktree into the original.' }))
      .finally(() => {
        if (draft.trim()) setInput(draft);
      });
  }, [input, setInput, submitComposerText, t]);
  const leaveRemovedWorktree = useCallback(() => {
    window.dispatchEvent(new CustomEvent(PROJECTS_CHANGED_EVENT));
    if (worktreeRepository) workspaceCommands?.startNewChat(worktreeRepository);
  }, [workspaceCommands, worktreeRepository]);

  const permissionContextValue = useMemo(() => ({
    pendingPermissionRequests,
    handlePermissionDecision,
  }), [pendingPermissionRequests, handlePermissionDecision]);

  // Lets markdown image paths in the transcript resolve against this project.
  const markdownWorkspaceValue = useMemo(() => ({
    projectId: selectedProject?.projectId ?? null,
  }), [selectedProject?.projectId]);

  // Lets a workflow card fetch its agents' timelines for this session.
  const transcriptSessionValue = useMemo(() => ({ sessionId: currentSessionId }), [currentSessionId]);

  // A composer pick becomes the default for new chats and, when a session is
  // open, is recorded against that session so reopening it restores this model.
  const handleSelectComposerModel = useCallback(async (model: string) => {
    try {
      await selectProviderModel(provider, model, currentSessionId || selectedSession?.id || null);
    } catch (error) {
      console.error('Error changing the active session model:', error);
    }
  }, [currentSessionId, provider, selectProviderModel, selectedSession?.id]);

  const handleSelectCodexSpeed = useCallback(async (speed: CodexSpeed) => {
    if (provider !== 'codex' || !sendProviderModel) return;
    try {
      await selectProviderModel(provider, sendProviderModel, currentSessionId || selectedSession?.id || null, speed);
    } catch (error) {
      console.error('Error changing Codex speed:', error);
    }
  }, [currentSessionId, provider, selectProviderModel, selectedSession?.id, sendProviderModel]);

  const handleSelectClaudeFast = useCallback(async (fast: boolean) => {
    if (provider !== 'claude' || !sendProviderModel) return;
    try {
      await selectProviderModel(provider, sendProviderModel, currentSessionId || selectedSession?.id || null, undefined, fast);
    } catch (error) {
      console.error('Error changing Claude Fast mode:', error);
    }
  }, [currentSessionId, provider, selectProviderModel, selectedSession?.id, sendProviderModel]);

  const handleSelectComposerEffort = useCallback(async (effort: string) => {
    try {
      await selectProviderEffort(provider, effort, currentSessionId || selectedSession?.id || null);
    } catch (error) {
      console.error('Error changing the active session reasoning effort:', error);
    }
  }, [currentSessionId, provider, selectProviderEffort, selectedSession?.id]);

  // Mirrors ChatComposer's own visibility check so the message pane can
  // reserve enough bottom space to keep the floating status tab from
  // overlapping the last message.
  const hasActivityIndicator = Boolean(sessionActivity && pendingPermissionRequests.length === 0);
  // naru (2026-12-16): a finished session that only keeps a watch armed (the artifact comment
  // watch, a Monitor) is not busy; its watches are listed for the strip's quiet chip and its stop.
  const watchingSessions = useWatchingSessions();
  const viewedSessionId = selectedSession?.id || currentSessionId || null;
  const watchingTasks = viewedSessionId ? watchingSessions.get(viewedSessionId) : undefined;

  const selectedProviderLabel =
    provider === 'cursor'
      ? t('messageTypes.cursor')
      : provider === 'codex'
        ? t('messageTypes.codex')
        : provider === 'opencode'
          ? t('messageTypes.opencode', { defaultValue: 'OpenCode' })
          : provider === 'gemini'
            ? t('messageTypes.gemini', { defaultValue: 'Gemini' })
            : t('messageTypes.claude');

  const planUsageOverview = usePlanUsageOverview({
    enabled: Boolean(selectedProject),
    activeProvider: provider,
    sessionId: selectedSession?.id ?? null,
    projectPath: selectedProject?.fullPath ?? null,
    isProcessing,
  });
  const handleSelectOverviewProvider = useCallback((nextProvider: LLMProvider) => {
    setProvider(nextProvider);
    writeSelectedProvider(nextProvider);
    window.setTimeout(() => textareaRef.current?.focus(), 60);
  }, [setProvider, textareaRef]);

  const [switchingAccountProvider, setSwitchingAccountProvider] = useState<OverviewProviderId | null>(null);
  const [accountFeedback, setAccountFeedback] = useState<AccountSwitchFeedback | null>(null);
  const accountFeedbackTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (accountFeedbackTimerRef.current !== null) {
        window.clearTimeout(accountFeedbackTimerRef.current);
      }
    };
  }, []);

  const showAccountFeedback = useCallback((next: AccountSwitchFeedback) => {
    setAccountFeedback(next);
    if (accountFeedbackTimerRef.current !== null) {
      window.clearTimeout(accountFeedbackTimerRef.current);
    }
    accountFeedbackTimerRef.current = window.setTimeout(() => {
      setAccountFeedback(null);
      accountFeedbackTimerRef.current = null;
    }, next.tone === 'error' ? 6_000 : 3_500);
  }, []);

  const handleSelectAccount = useCallback((targetProvider: OverviewProviderId, accountId: string) => {
    if (targetProvider !== 'gemini' && targetProvider !== 'claude') {
      return;
    }
    setSwitchingAccountProvider(targetProvider);
    setAccountFeedback((prev) => (prev?.provider === targetProvider ? null : prev));
    void switchProviderAccount(targetProvider, accountId, {
      sessionId: selectedSession?.id ?? currentSessionId ?? null,
      projectPath: selectedProject?.fullPath ?? null,
    })
      .then((result) => {
        if (result.queued) {
          showAccountFeedback({
            provider: targetProvider,
            tone: 'info',
            message: t('accountPool.queuedNotice', {
              alias: result.alias,
              defaultValue: "Will switch to '{{alias}}' after the current turn.",
            }),
          });
        } else if (result.switched) {
          showAccountFeedback({
            provider: targetProvider,
            tone: 'success',
            message: t('accountPool.switchedNotice', {
              alias: result.alias,
              defaultValue: "Switched to '{{alias}}'.",
            }),
          });
        } else {
          showAccountFeedback({
            provider: targetProvider,
            tone: 'info',
            message: t('accountPool.pendingCanceledNotice', {
              defaultValue: 'Canceled the scheduled account switch.',
            }),
          });
        }
      })
      .catch((error) => {
        console.warn('[multi-account] switch failed:', error);
        showAccountFeedback({
          provider: targetProvider,
          tone: 'error',
          message: error instanceof Error && error.message
            ? error.message
            : t('accountPool.switchFailed', { defaultValue: 'Failed to switch account.' }),
        });
      })
      .finally(() => {
        setSwitchingAccountProvider((current) => (current === targetProvider ? null : current));
      });
  }, [currentSessionId, selectedProject?.fullPath, selectedSession?.id, showAccountFeedback, t]);

  if (!selectedProject) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="text-center text-muted-foreground">
          <p className="text-sm">
            {t('projectSelection.startChatWithProvider', {
              provider: selectedProviderLabel,
              defaultValue: 'Select a project to start chatting with {{provider}}',
            })}
          </p>
        </div>
      </div>
    );
  }


  return (
    <PermissionContext.Provider value={permissionContextValue}>
      <CrossAgentsContext.Provider value={crossAgentsValue}>
      <div ref={setChatRow} className="flex h-full min-h-0">
      <div className={cn('relative isolate flex h-full min-h-0 min-w-0 flex-1 flex-col', isNewChat && 'justify-center')}>
        {/* naru (2026-12-01): the theme's picture, faint, behind the chat — only when turned on in Settings › 테마. */}
        <ChatBackdropLayer />
        {crossAgents.parentSessionId && !isNewChat && (
          <SubagentChildBanner parentSessionId={crossAgents.parentSessionId} onOpenChat={openCrossAgentChat} />
        )}
        {sessionHandoff && !isNewChat && (
          <SessionHandoffBanner
            handoff={sessionHandoff}
            isProcessing={isProcessing}
            onOpenSource={openCrossAgentChat}
            onContinueNow={handleContinueHandoffNow}
          />
        )}
        {worktreeName && !isNewChat && (
          <WorktreeBar
            key={selectedProject.projectId}
            project={selectedProject}
            label={worktreeName}
            isProcessing={isProcessing}
            onMerge={requestWorktreeMerge}
            onShowChanges={workspaceCommands?.showChanges}
            onRemoved={leaveRemovedWorktree}
          />
        )}
        <MarkdownWorkspaceContext.Provider value={markdownWorkspaceValue}>
          <TranscriptSessionContext.Provider value={transcriptSessionValue}>
            <ChatMessagesPane
              scrollContainerRef={scrollContainerRef}
              // Not redundant with the `scroll` listener. A first page is 20 rows,
              // tool results fold into their calls, and the "load earlier" link is
              // hidden while more pages exist — so a short transcript is often not
              // scrollable at all and never emits `scroll`. Wheel and touch are
              // then the only way to reach the top pager or the "load all" overlay.
              onWheel={handleScroll}
              onTouchMove={handleScroll}
              isLoadingSessionMessages={isLoadingSessionMessages}
              isProcessing={isProcessing}
              isNewChat={isNewChat}
              hasActivityIndicator={hasActivityIndicator}
              chatMessages={chatMessages}
              selectedSession={selectedSession}
              currentSessionId={currentSessionId}
              provider={provider}
              setProvider={setProvider}
              textareaRef={textareaRef}
              providerModels={providerModels}
              setProviderModel={setStoredProviderModel}
              providerModelCatalog={providerModelCatalog}
              providerModelActions={providerModelActions}
              providerModelsLoading={providerModelsLoading}
              setInput={setInput}
              isLoadingMoreMessages={isLoadingMoreMessages}
              hasMoreMessages={hasMoreMessages}
              totalMessages={totalMessages}
              sessionMessagesCount={chatMessages.length}
              visibleMessageCount={visibleMessageCount}
              visibleMessages={visibleMessages}
              loadEarlierMessages={loadEarlierMessages}
              revealMessage={revealMessage}
              backgroundTasks={sessionActivity?.tasks ?? watchingTasks}
              sendMessage={sendMessage}
              agentRailBeside={showAgentRail}
              loadAllMessages={loadAllMessages}
              allMessagesLoaded={allMessagesLoaded}
              isLoadingAllMessages={isLoadingAllMessages}
              loadAllJustFinished={loadAllJustFinished}
              showLoadAllOverlay={showLoadAllOverlay}
              createDiff={createDiff}
              onFileOpen={onFileOpen}
              onShowSettings={onShowSettings}
              onGrantToolPermission={handleGrantToolPermission}
              showRawParameters={showRawParameters}
              showThinking={showThinking}
              selectedProject={selectedProject}
              // Editing replaces the turn and everything after it, so it is only
              // offered when the session is idle — a half-truncated transcript with
              // a live stream writing into it is not recoverable.
              onEditMessage={supportsMessageEditing && !isProcessing ? beginEditMessage : undefined}
              onForkFromMessage={supportsSessionForking ? handleForkFromMessage : undefined}
              onLoadFullTranscript={loadFullTranscript}
              isActive={isActive}
              loadTranscriptForFind={loadTranscriptForFind}
              assistantName={selectedProviderLabel}
            />
          </TranscriptSessionContext.Provider>
        </MarkdownWorkspaceContext.Provider>

        <div className="relative flex-shrink-0">
          {isUserScrolledUp && chatMessages.length > 0 && (
            <div className="pointer-events-none absolute -top-11 left-0 right-0 z-20 flex justify-center">
              <button
                type="button"
                onClick={scrollToBottomAndReset}
                aria-label={t('input.scrollToBottom', { defaultValue: 'Scroll to bottom' })}
                className="pointer-events-auto flex h-8 w-8 items-center justify-center rounded-full border border-border/50 bg-card text-muted-foreground shadow-sm transition-all duration-200 hover:bg-accent hover:text-foreground"
                title={t('input.scrollToBottom', { defaultValue: 'Scroll to bottom' })}
              >
                <ArrowDownIcon className="h-4 w-4" aria-hidden />
              </button>
            </div>
          )}

          {handoffError && (
            <div
              role="alert"
              data-naru="session-handoff-error"
              className="mx-auto mb-1.5 max-w-4xl rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-1.5 text-xs text-destructive"
            >
              {handoffError}
            </div>
          )}

          <ChatComposer
          extrasSessionId={selectedSession?.id || currentSessionId || null}
          pendingPermissionRequests={pendingPermissionRequests}
          handlePermissionDecision={handlePermissionDecision}
          handleGrantToolPermission={handleGrantToolPermission}
          activity={sessionActivity}
          isLoading={isProcessing}
          onAbortSession={handleAbortSession}
          permissionMode={permissionMode}
          availablePermissionModes={availablePermissionModes}
          onSelectPermissionMode={selectPermissionMode}
          providerLabel={selectedProviderLabel}
          effort={currentProviderEffort}
          codexSpeed={currentCodexSpeed}
          onSelectCodexSpeed={sendProviderModel ? handleSelectCodexSpeed : undefined}
          claudeFast={currentClaudeFast}
          onSelectClaudeFast={sendProviderModel ? handleSelectClaudeFast : undefined}
          availableEffortOptions={currentProviderEffortOptions}
          onSelectEffort={handleSelectComposerEffort}
          model={currentProviderModel}
          availableModelOptions={currentProviderModelOptions}
          onSelectModel={handleSelectComposerModel}
          modelsLoading={providerModelsLoading}
          tokenBudget={tokenBudget}
          onShowTokenUsage={showCostModal}
          onCompactNow={(provider === 'claude' || provider === 'codex' || provider === 'gemini') ? compactNow : undefined}
          compactDisabledReason={
            (provider === 'claude' || provider === 'codex' || provider === 'gemini')
              ? isProcessing
                ? 'running'
                : !(Boolean(currentSessionId || selectedSession?.id) && chatMessages.length > 0)
                  ? 'needTurn'
                  : null
              : undefined
          }
          planUsage={planUsageOverview.currentUsage}
          planUsageOverview={planUsageOverview.providers}
          gatewayUsage={planUsageOverview.gatewayUsage}
          activeProvider={provider}
          planUsageRefreshingProvider={planUsageOverview.refreshingProvider}
          onRefreshPlanUsage={planUsageOverview.refresh}
          onSelectProvider={isNewChat ? handleSelectOverviewProvider : undefined}
          onSelectAccount={handleSelectAccount}
          canSwitchProvider={isNewChat}
          handoffProviders={isNewChat ? [] : handoffProviders}
          onHandoffToProvider={isNewChat ? undefined : handleHandoffToProvider}
          handoffDisabled={isProcessing || isHandingOff}
          handoffBusy={isProcessing}
          isEditingSentMessage={Boolean(editingAnchorId)}
          onCancelEditMessage={cancelEditMessage}
          scheduledMessages={showAgentRail ? [] : scheduledMessages}
          onScheduleMessage={handleScheduleMessage}
          canScheduleMessage={Boolean(currentSessionId || selectedSession?.id)}
          onCancelScheduledMessage={cancelScheduledMessage}
          slashCommandsCount={slashCommandsCount}
          onToggleCommandMenu={handleToggleCommandMenu}
          hasInput={Boolean(input.trim())}
          onClearInput={handleClearInput}
          onSubmit={handleSubmitWithMode}
          isDragActive={isDragActive || isDraggingFilesOverWindow}
          queuedDraft={queuedDraft}
          onEditQueuedDraft={editQueuedDraft}
          onDeleteQueuedDraft={deleteQueuedDraft}
          onSendQueuedDraft={sendQueuedDraft}
          sendMode={sendMode}
          onSelectSendMode={setSendMode}
          canSteer={canSteer}
          attachedFiles={attachedFiles}
          uploadProgress={uploadProgress}
          onRemoveAttachment={(index) =>
            setAttachedFiles((previous) =>
              previous.filter((_, currentIndex) => currentIndex !== index),
            )
          }
          fileErrors={fileErrors}
          showFileDropdown={showFileDropdown}
          filteredFiles={filteredFiles}
          selectedFileIndex={selectedFileIndex}
          onSelectFile={selectFile}
          filteredCommands={filteredCommands}
          selectedCommandIndex={selectedCommandIndex}
          onCommandSelect={handleCommandSelect}
          onCloseCommandMenu={resetCommandMenuState}
          isCommandMenuOpen={showCommandMenu}
          frequentCommands={commandQuery ? [] : frequentCommands}
          getRootProps={getRootProps as (...args: unknown[]) => Record<string, unknown>}
          getInputProps={getInputProps as (...args: unknown[]) => Record<string, unknown>}
          openAttachmentPicker={openAttachmentPicker}
          inputHighlightRef={inputHighlightRef}
          renderInputWithMentions={renderInputWithMentions}
          textareaRef={textareaRef}
          input={input}
          onVoiceTranscript={handleVoiceTranscript}
          onInputChange={handleInputChange}
          onTextareaClick={handleTextareaClick}
          onTextareaKeyDown={handleKeyDown}
          onTextareaPaste={handlePaste}
          onTextareaScrollSync={syncInputOverlayScroll}
          onTextareaInput={handleTextareaInput}
          isInputFocused={isInputFocused}
          onInputFocusChange={handleInputFocusChange}
          placeholder={t('input.placeholder', { provider: selectedProviderLabel })}
          isTextareaExpanded={isTextareaExpanded}
          sendByCtrlEnter={sendByCtrlEnter}
          promptHint={promptHint}
          onAcceptPromptHint={acceptPromptHint}
        />
        {isNewChat && (planUsageOverview.activePaidProviders.length > 0 || Boolean(planUsageOverview.gatewayUsage)) && (
          <PlanUsageOverviewStrip
            providers={planUsageOverview.providers}
            gatewayUsage={planUsageOverview.gatewayUsage}
            activeProvider={provider}
            activeModel={currentProviderModel}
            fetchedAt={planUsageOverview.fetchedAt}
            refreshingProvider={planUsageOverview.refreshingProvider}
            switchingProvider={switchingAccountProvider}
            accountFeedback={accountFeedback}
            onRefresh={planUsageOverview.refresh}
            onSelectAccount={handleSelectAccount}
          />
        )}
        </div>
        {(selectedSession?.id || currentSessionId) && !sideChatOpen && (
          <button
            type="button"
            onClick={() => setSideChatOpen(true)}
            data-naru="side-chat-trigger"
            title={t('sideChat.triggerTitle', { defaultValue: 'Ask a quick side question (/side)' })}
            className="absolute right-4 top-3 z-30 inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-card/95 px-3 py-1 text-xs font-medium text-foreground shadow-sm backdrop-blur transition-colors hover:border-primary/50 hover:bg-card"
          >
            <MessageCircleQuestion className="h-3.5 w-3.5 text-primary" aria-hidden />
            <span>{t('sideChat.trigger', { defaultValue: 'Side ask' })}</span>
          </button>
        )}
        {(selectedSession?.id || currentSessionId) && (
          <SideChatDrawer
            key={selectedSession?.id || currentSessionId || 'none'}
            parentSessionId={(selectedSession?.id || currentSessionId) as string}
            open={sideChatOpen}
            onClose={() => setSideChatOpen(false)}
            onPromoted={(newId) => {
              onNavigateToSession?.(newId);
            }}
          />
        )}
      </div>

        {showAgentRail && (
          <AgentRail
            key={currentSessionId || selectedSession?.id || 'new'}
            messages={chatMessages}
            tasks={sessionActivity?.tasks ? workTasks(sessionActivity.tasks) : undefined}
            isProcessing={isProcessing}
            sessionId={selectedSession?.id || currentSessionId || null}
            sendMessage={sendMessage}
            createDiff={createDiff}
            selectedProject={selectedProject}
            schedules={railSchedules}
            onCancelSchedule={cancelScheduledMessage}
            changedFiles={changedFiles}
            onFileOpen={onFileOpen}
            onShowChanges={workspaceCommands?.showChanges}
            crossAgents={crossAgents.runs}
            onOpenCrossAgentChat={openCrossAgentChat}
            onStopCrossAgent={crossAgents.stop}
            onDeleteCrossAgentBranch={crossAgents.deleteBranch}
            provider={provider}
            model={currentProviderModel}
          />
        )}
      </div>

      <CommandResultModal
        payload={commandModalPayload}
        onClose={closeCommandModal}
        providerModelCatalog={providerModelCatalog}
        providerModelActions={providerModelActions}
        activeProvider={provider}
        activeProviderModel={currentProviderModel}
        currentSessionId={currentSessionId || selectedSession?.id || null}
        onSelectProviderModel={selectProviderModel}
      />
      </CrossAgentsContext.Provider>
    </PermissionContext.Provider>
  );
}

export default React.memo(ChatInterface);
