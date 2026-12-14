import { useTranslation } from 'react-i18next';
import { memo, useCallback, useContext, useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import type { Dispatch, ReactElement, RefObject, SetStateAction } from 'react';

import type { BackgroundTaskSummary,
  ChatMessage,
  Project,
  ProjectSession,
  LLMProvider,
  ProviderModelActions,
  ProviderModelsDefinition } from '@/shared/types';
import { getIntrinsicMessageKey } from '@/modules/chat/utils/messageKeys';
import { groupConsecutiveTools, isToolGroupItem } from '@/modules/chat/utils/toolGrouping';
import { isNaruHiddenToolMessage } from '@/modules/chat/utils/naruHiddenTools';
import { layoutTurns, TURN_BOUNDARY_TYPE, type TurnInfo } from '@/modules/chat/utils/turnLine';
import { flowTurnFor, indexFlowTurns } from '@/modules/chat/utils/flowTurnMatch';
import { flowFocusSlot, useChatFlowTurns, type FlowTurn } from '@/modules/flow';
import { useExpandedTurns } from '@/modules/chat/hooks/useExpandedTurns';
import { useUiPreferences } from '@/shared/context/UiPreferencesContext';
import { useLazyRowObserver } from '@/modules/chat/hooks/useLazyRowObserver';
import LazyMessageRow from '@/modules/chat/transcript/LazyMessageRow';
import MessageComponent from '@/modules/chat/transcript/MessageComponent';
import ProviderSelectionEmptyState from '@/modules/chat/transcript/ProviderSelectionEmptyState';
import ToolGroupContainer from '@/modules/chat/transcript/ToolGroupContainer';
import TurnStepRow from '@/modules/chat/transcript/TurnStepRow';
import TurnLine from '@/modules/chat/transcript/TurnLine';
import LoadAllMessagesOverlay from '@/modules/chat/transcript/LoadAllMessagesOverlay';
import ChatExportMenu from '@/modules/chat/transcript/ChatExportMenu';
import { BackgroundTasksStrip } from '@/modules/chat/transcript/BackgroundTasksStrip';
import { CrossAgentStrip, CrossAgentsContext } from '@/modules/chat/transcript/CrossAgents';
import ChatFindPanel from '@/modules/chat/transcript/ChatFindPanel';
import type { RevealOptions } from '@/modules/chat/hooks/useChatSessionState';
import { useShortcut, useShortcutLabel } from '@/shared/shortcuts';

/**
 * How many of the newest rows mount with real content on the first commit,
 * before the lazy-row observer has had a chance to report what is actually
 * near the viewport. Covers a bit more than one screen of typical rows.
 */
const INITIAL_MOUNTED_TAIL_ROWS = 30;

/** One line of an opened turn (TurnStepRow), before it has been measured. */
const TURN_STEP_ESTIMATED_HEIGHT_PX = 28;

type ChatMessagesPaneProps = {
  /** naru: nothing sent yet — the pane takes only the room of its heading, above a centred box. */
  isNewChat?: boolean;
  scrollContainerRef: RefObject<HTMLDivElement>;
  onWheel: () => void;
  onTouchMove: () => void;
  isLoadingSessionMessages: boolean;
  /** True while the viewed session has an active provider run in flight. */
  isProcessing?: boolean;
  /** True while ChatComposer's floating activity/stop tab is rendered above the input. */
  hasActivityIndicator?: boolean;
  chatMessages: ChatMessage[];
  selectedSession: ProjectSession | null;
  currentSessionId: string | null;
  provider: LLMProvider;
  setProvider: (provider: LLMProvider) => void;
  textareaRef: RefObject<HTMLTextAreaElement>;
  providerModels: Record<LLMProvider, string>;
  setProviderModel: (provider: LLMProvider, model: string) => void;
  providerModelCatalog: Partial<Record<LLMProvider, ProviderModelsDefinition>>;
  providerModelActions: ProviderModelActions;
  providerModelsLoading: boolean;
  tasksEnabled: boolean;
  isTaskMasterInstalled: boolean | null;
  onShowAllTasks?: (() => void) | null;
  setInput: Dispatch<SetStateAction<string>>;
  isLoadingMoreMessages: boolean;
  hasMoreMessages: boolean;
  totalMessages: number;
  sessionMessagesCount: number;
  visibleMessageCount: number;
  visibleMessages: ChatMessage[];
  loadEarlierMessages: () => void;
  revealMessage: (message: ChatMessage, options?: RevealOptions) => void;
  /** naru: whether this chat is the one on screen, so ⌘F finds in it. */
  isActive?: boolean;
  /** naru: fetches the rest of the conversation for find (⌘F). */
  loadTranscriptForFind?: () => Promise<boolean>;
  /** naru: the assistant's name in find's result list ("Claude", "Codex"…). */
  assistantName?: string;
  /** The session's running background tasks from the activity map, for the strip to list ones whose rows are not loaded. */
  backgroundTasks?: BackgroundTaskSummary[];
  /** The chat websocket's send, which the background-tasks strip stops a task over. */
  sendMessage: (message: unknown) => void;
  /** The agent panel is beside the chat and lists agents and workflows, so the strip above the transcript keeps only background commands. */
  agentRailBeside?: boolean;
  loadAllMessages: () => void;
  allMessagesLoaded: boolean;
  isLoadingAllMessages: boolean;
  loadAllJustFinished: boolean;
  showLoadAllOverlay: boolean;
  createDiff: any;
  onFileOpen?: (filePath: string, diffInfo?: unknown) => void;
  onShowSettings?: () => void;
  onGrantToolPermission: (suggestion: { entry: string; toolName: string }) => { success: boolean };
  showRawParameters?: boolean;
  showThinking?: boolean;
  selectedProject: Project;
  /** Loads an already-sent message back into the composer; absent when the provider cannot re-run from a point. */
  onEditMessage?: (message: ChatMessage) => void;
  /** Branches the conversation into a new session ending at a message. */
  onForkFromMessage?: (message: ChatMessage) => void;
  /** Fetches the whole transcript for an export, which otherwise only sees the loaded page. */
  onLoadFullTranscript?: () => Promise<ChatMessage[]>;
};

/**
 * Keys for the rows inside a collapsed tool group. They only have to be unique
 * among that group's own rows (ToolGroupContainer disambiguates repeats), so
 * they do not depend on the pane's per-render key map — and being a module
 * function, the prop keeps its identity, which is what lets
 * memo(ToolGroupContainer) skip a group on a stream tick that did not touch it.
 */
const getGroupedMessageKey = (message: ChatMessage): string =>
  getIntrinsicMessageKey(message) ?? 'message-generated';

/**
 * What the row after a turn line is "grouped" against: the line already stands
 * for the start of Claude's reply, so the reply text under it does not repeat
 * Claude's name.
 */
const AFTER_TURN_LINE: ChatMessage = { type: 'assistant', timestamp: 0 };

/**
 * Rendered by chat's ChatInterface as the scrolling transcript: the message
 * list and tool groups, the export menu, the provider empty state and the
 * load-all-history overlay.
 */
function ChatMessagesPane({
  scrollContainerRef,
  onWheel,
  onTouchMove,
  isLoadingSessionMessages,
  isProcessing = false,
  hasActivityIndicator = false,
  chatMessages,
  selectedSession,
  currentSessionId,
  provider,
  setProvider,
  textareaRef,
  providerModels,
  setProviderModel,
  providerModelCatalog,
  providerModelActions,
  providerModelsLoading,
  tasksEnabled,
  isTaskMasterInstalled,
  onShowAllTasks,
  setInput,
  isLoadingMoreMessages,
  hasMoreMessages,
  totalMessages,
  sessionMessagesCount,
  visibleMessageCount,
  visibleMessages,
  loadEarlierMessages,
  revealMessage,
  backgroundTasks,
  sendMessage,
  agentRailBeside = false,
  loadAllMessages,
  allMessagesLoaded,
  isLoadingAllMessages,
  loadAllJustFinished,
  showLoadAllOverlay,
  createDiff,
  onEditMessage,
  onForkFromMessage,
  onLoadFullTranscript,
  onFileOpen,
  onShowSettings,
  onGrantToolPermission,
  showRawParameters,
  showThinking,
  selectedProject,
  isNewChat = false,
  isActive = true,
  loadTranscriptForFind,
  assistantName = 'Claude',
}: ChatMessagesPaneProps) {
  const { t } = useTranslation('chat');
  const crossAgents = useContext(CrossAgentsContext);
  const lazyRows = useLazyRowObserver(scrollContainerRef);
  const groupedVisibleMessages = useMemo(
    () => groupConsecutiveTools(visibleMessages.filter((message) => !isNaruHiddenToolMessage(message)), Boolean(showThinking)),
    [visibleMessages, showThinking],
  );

  // Stable, deterministic keys for the messages rendered this pass.
  //
  // A server refresh can replace source records with equivalent new objects, so
  // object identity is not a durable React key across pagination or hydration.
  // Deriving keys from this render's ordered messages (intrinsic key,
  // disambiguated by occurrence index on collision) preserves existing DOM
  // nodes and component state when older history is prepended.
  const messageKeyMap = useMemo(() => {
    const keys = new WeakMap<ChatMessage, string>();
    const occurrences = new Map<string, number>();
    const assign = (message: ChatMessage) => {
      const intrinsicKey = getIntrinsicMessageKey(message) ?? 'message-generated';
      const seen = occurrences.get(intrinsicKey) ?? 0;
      occurrences.set(intrinsicKey, seen + 1);
      keys.set(message, seen === 0 ? intrinsicKey : `${intrinsicKey}__${seen}`);
    };
    for (const item of groupedVisibleMessages) {
      if (isToolGroupItem(item)) {
        item.messages.forEach(assign);
      } else {
        assign(item);
      }
    }
    return keys;
  }, [groupedVisibleMessages]);

  const getMessageKey = useCallback(
    (message: ChatMessage) =>
      messageKeyMap.get(message) ?? getIntrinsicMessageKey(message) ?? 'message-generated',
    [messageKeyMap],
  );

  // naru M11 §5.1: a turn's tool calls — and, unless the user chose to see
  // them, Claude's words between them — fold behind one line.
  const { showTurnNarration } = useUiPreferences();
  const turnLayout = useMemo(
    () => layoutTurns(groupedVisibleMessages, isProcessing, { foldNarration: !showTurnNarration }),
    [groupedVisibleMessages, isProcessing, showTurnNarration],
  );
  const { expanded: expandedTurns, toggle: toggleTurn, setExpanded: setTurnExpanded } = useExpandedTurns(
    selectedSession?.id || currentSessionId,
  );

  // naru M11 §5.7–5.8 & specs/gemini-agy.md P4: the work log's view of the
  // same turns — the summary's title, a stop the transcript cannot show,
  // preview links. Both Claude and Gemini sessions have a work log.
  const viewedSessionId = selectedSession?.id || currentSessionId;
  const hasWorkLog = (provider === 'claude' || provider === 'gemini') && Boolean(viewedSessionId);
  const { detail: flowDetail } = useChatFlowTurns(hasWorkLog ? viewedSessionId : null);
  const flowByAnchor = useMemo(() => indexFlowTurns(flowDetail?.turns), [flowDetail]);
  const showInFlow = useCallback((turn: TurnInfo, flow: FlowTurn | null) => {
    if (!viewedSessionId) return;
    flowFocusSlot.set({
      sessionId: viewedSessionId,
      turnIndex: flow?.index ?? null,
      startedAt: flow?.startedAt ?? (turn.startedAt !== null ? new Date(turn.startedAt).toISOString() : null),
    });
  }, [viewedSessionId]);

  // A call inside a run of tool calls has no row of its own: the run's row,
  // stamped with its first call's time, stands for it.
  const rowTimestampOf = useMemo(() => {
    const rows = new Map<ChatMessage, ChatMessage['timestamp']>();
    for (const item of groupedVisibleMessages) {
      if (!isToolGroupItem(item)) continue;
      const timestamp = item.messages[0]?.timestamp ?? item.timestamp;
      for (const message of item.messages) rows.set(message, timestamp);
    }
    return rows;
  }, [groupedVisibleMessages]);

  // naru: find in this conversation (⌘F / Ctrl+F, or the magnifier). The
  // signal re-focuses the box when the key is pressed again while it is open.
  // Find belongs to the session it was opened in: switching sessions closes it.
  const [find, setFind] = useState<{ sessionId: string | null; signal: number }>({ sessionId: null, signal: 0 });
  const findOpen = find.sessionId !== null && find.sessionId === (viewedSessionId ?? '');
  const openFind = useCallback(
    () => setFind((state) => ({ sessionId: viewedSessionId ?? '', signal: state.signal + 1 })),
    [viewedSessionId],
  );
  const closeFind = useCallback(() => setFind((state) => ({ ...state, sessionId: null })), []);
  const canFind = isActive && !isNewChat && chatMessages.length > 0;
  useShortcut('findInChat', openFind, canFind);
  const findShortcut = useShortcutLabel('findInChat');

  // A jump to a row folded behind a turn line (the background-tasks strip)
  // opens that turn first, so there is a row to land on.
  const revealFoldedMessage = useCallback((message: ChatMessage) => {
    const turnKey = turnLayout.turnKeyOf.get(message);
    if (turnKey) {
      setTurnExpanded(turnKey, true);
    }
    revealMessage(message);
  }, [revealMessage, setTurnExpanded, turnLayout]);

  return (
    <div
      ref={scrollContainerRef}
      onWheel={onWheel}
      onTouchMove={onTouchMove}
      className={`chat-messages-pane relative min-h-0 ${isNewChat ? 'flex-none overflow-visible' : 'flex-1 overflow-y-auto overflow-x-hidden'} pt-3 sm:pt-4 ${
        hasActivityIndicator ? 'pb-12 sm:pb-14' : 'pb-3 sm:pb-4'
      }`}
    >
      {chatMessages.length > 0 && (
        <div className="pointer-events-none sticky right-4 top-3 z-10 mb-2 flex items-start justify-between gap-2 sm:px-4">
          {/* Running background work stays in view while the transcript scrolls under it. */}
          <div className="pointer-events-auto min-w-0 pl-4 sm:pl-0">
            <BackgroundTasksStrip
              messages={chatMessages}
              tasks={backgroundTasks}
              sessionId={selectedSession?.id || currentSessionId}
              sendMessage={sendMessage}
              onReveal={revealFoldedMessage}
              onLoadAll={loadAllMessages}
              commandsOnly={agentRailBeside}
            />
            {/* naru: the agent rail lists the work handed to other AIs; without it, this strip does. */}
            {crossAgents && !agentRailBeside && <CrossAgentStrip {...crossAgents} />}
          </div>
          <div className="pointer-events-auto flex items-center gap-1">
            <button
              type="button"
              onClick={openFind}
              title={findShortcut ? `${t('find.open')} (${findShortcut})` : t('find.open')}
              aria-label={t('find.open')}
              className="flex h-8 w-8 items-center justify-center rounded-lg border border-border/50 text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <Search className="h-4 w-4" aria-hidden />
            </button>
            <ChatExportMenu
              messages={chatMessages}
              sessionTitle={selectedSession?.summary || selectedSession?.title}
              provider={provider}
              selectedProject={selectedProject}
              createDiff={createDiff}
              onLoadFullTranscript={onLoadFullTranscript}
            />
          </div>
          {findOpen && (
            <ChatFindPanel
              focusSignal={find.signal}
              onClose={closeFind}
              chatMessages={chatMessages}
              visibleMessages={visibleMessages}
              scrollContainerRef={scrollContainerRef}
              turnKeyOf={turnLayout.turnKeyOf}
              rowTimestampOf={rowTimestampOf}
              expandedTurns={expandedTurns}
              setTurnExpanded={setTurnExpanded}
              revealMessage={revealMessage}
              loadTranscriptForFind={loadTranscriptForFind}
              showThinking={showThinking}
              assistantName={assistantName}
            />
          )}
        </div>
      )}
      <div className="mx-auto w-full max-w-[var(--naru-chat-width)] space-y-3 px-4 sm:space-y-4">
      {(isLoadingSessionMessages || isProcessing) && chatMessages.length === 0 ? (
        <div className="mt-8 text-center text-gray-500 dark:text-gray-400">
          <div className="flex items-center justify-center space-x-2">
            <div className="h-4 w-4 animate-spin rounded-full border-b-2 border-gray-400" />
            <p>{t('session.loading.sessionMessages')}</p>
          </div>
        </div>
      ) : chatMessages.length === 0 ? (
        <ProviderSelectionEmptyState
          selectedSession={selectedSession}
          selectedProject={selectedProject}
          currentSessionId={currentSessionId}
          provider={provider}
          setProvider={setProvider}
          textareaRef={textareaRef}
          providerModels={providerModels}
          setProviderModel={setProviderModel}
          providerModelCatalog={providerModelCatalog}
          providerModelActions={providerModelActions}
          providerModelsLoading={providerModelsLoading}
          tasksEnabled={tasksEnabled}
          isTaskMasterInstalled={isTaskMasterInstalled}
          onShowAllTasks={onShowAllTasks}
          setInput={setInput}
        />
      ) : (
        <>
          {/* Loading indicator for older messages (hide when load-all is active) */}
          {isLoadingMoreMessages && !isLoadingAllMessages && !allMessagesLoaded && (
            <div className="py-3 text-center text-gray-500 dark:text-gray-400">
              <div className="flex items-center justify-center space-x-2">
                <div className="h-4 w-4 animate-spin rounded-full border-b-2 border-gray-400" />
                <p className="text-sm">{t('session.loading.olderMessages')}</p>
              </div>
            </div>
          )}

          {/* Indicator showing there are more messages to load (hide when all loaded) */}
          {hasMoreMessages && !isLoadingMoreMessages && !allMessagesLoaded && (
            <div className="border-b border-gray-200 py-2 text-center text-sm text-gray-500 dark:border-gray-700 dark:text-gray-400">
              {totalMessages > 0 && (
                <span>
                  {t('session.messages.showingOf', { shown: sessionMessagesCount, total: totalMessages })}{' '}
                  <span className="text-xs">{t('session.messages.scrollToLoad')}</span>
                </span>
              )}
            </div>
          )}

          <LoadAllMessagesOverlay
            showLoadAllOverlay={showLoadAllOverlay}
            isLoadingAllMessages={isLoadingAllMessages}
            loadAllJustFinished={loadAllJustFinished}
            totalMessages={totalMessages}
            onLoadAllMessages={loadAllMessages}
          />

          {/* Legacy message count indicator (for non-paginated view) */}
          {!hasMoreMessages && chatMessages.length > visibleMessageCount && (
            <div className="border-b border-gray-200 py-2 text-center text-sm text-gray-500 dark:border-gray-700 dark:text-gray-400">
              {t('session.messages.showingLast', { count: visibleMessageCount, total: chatMessages.length })} |
              <button className="ml-1 text-blue-600 underline hover:text-blue-700" onClick={loadEarlierMessages}>
                {t('session.messages.loadEarlier')}
              </button>
              {' | '}
              <button
                className="text-blue-600 underline hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300"
                onClick={loadAllMessages}
              >
                {t('session.messages.loadAll')}
              </button>
            </div>
          )}

          {(() => {
            let prevMessage: ChatMessage | null = null;
            const rowCount = groupedVisibleMessages.length;

            return groupedVisibleMessages.flatMap((item, index) => {
              // Rows near the tail mount their content on first commit so the
              // initial scroll-to-bottom measures real heights; older rows
              // start as placeholders and mount when scrolled toward.
              const initiallyNearViewport = index >= rowCount - INITIAL_MOUNTED_TAIL_ROWS;
              const rows: ReactElement[] = [];

              const turnAhead = turnLayout.lineBefore.get(index);
              if (turnAhead) {
                const showHeader = !prevMessage || prevMessage.type !== 'assistant';
                prevMessage = AFTER_TURN_LINE;
                rows.push(
                  <LazyMessageRow
                    key={turnAhead.key}
                    lazyRows={lazyRows}
                    timestamp={turnAhead.timestamp}
                    initiallyNearViewport={initiallyNearViewport}
                  >
                    <TurnLine
                      turn={turnAhead}
                      expanded={expandedTurns.has(turnAhead.key)}
                      onToggle={toggleTurn}
                      showHeader={showHeader}
                      provider={provider}
                      flow={flowTurnFor(turnAhead, flowByAnchor)}
                      onShowInFlow={hasWorkLog ? showInFlow : undefined}
                    />
                  </LazyMessageRow>,
                );
              }

              // naru (M14): a resumed turn's boundary only splits turns.
              if (!isToolGroupItem(item) && item.type === TURN_BOUNDARY_TYPE) {
                return rows;
              }

              const foldedInto = turnLayout.foldedInto.get(index);
              if (foldedInto && !expandedTurns.has(foldedInto.key)) {
                return rows;
              }

              if (foldedInto) {
                const stepPrevMessage = prevMessage;
                const stepFirst = isToolGroupItem(item) ? item.messages[0] : item;
                prevMessage = isToolGroupItem(item)
                  ? item.messages[item.messages.length - 1] || prevMessage
                  : item;
                rows.push(
                  <LazyMessageRow
                    key={`turn-step-${getMessageKey(stepFirst)}`}
                    lazyRows={lazyRows}
                    timestamp={stepFirst.timestamp}
                    initiallyNearViewport={initiallyNearViewport}
                    className={turnAhead ? '!mt-1' : '!mt-0'}
                    estimatedHeight={TURN_STEP_ESTIMATED_HEIGHT_PX}
                  >
                    <TurnStepRow
                      item={item}
                      prevMessage={stepPrevMessage}
                      createDiff={createDiff}
                      getMessageKey={getGroupedMessageKey}
                      onFileOpen={onFileOpen}
                      onShowSettings={onShowSettings}
                      onGrantToolPermission={onGrantToolPermission}
                      showRawParameters={showRawParameters}
                      showThinking={showThinking}
                      selectedProject={selectedProject}
                      provider={provider}
                    />
                  </LazyMessageRow>,
                );
                return rows;
              }

              if (isToolGroupItem(item)) {
                const groupPrevMessage = prevMessage;
                prevMessage = item.messages[item.messages.length - 1] || prevMessage;

                rows.push(
                  <LazyMessageRow
                    key={`tool-group-${getMessageKey(item.messages[0])}`}
                    lazyRows={lazyRows}
                    timestamp={item.timestamp}
                    initiallyNearViewport={initiallyNearViewport}
                  >
                    <ToolGroupContainer
                      group={item}
                      prevMessage={groupPrevMessage}
                      createDiff={createDiff}
                      getMessageKey={getGroupedMessageKey}
                      onFileOpen={onFileOpen}
                      onShowSettings={onShowSettings}
                      onGrantToolPermission={onGrantToolPermission}
                      showRawParameters={showRawParameters}
                      showThinking={showThinking}
                      selectedProject={selectedProject}
                      provider={provider}
                    />
                  </LazyMessageRow>,
                );
                return rows;
              }

              const messagePrevMessage = prevMessage;
              prevMessage = item;

              rows.push(
                <LazyMessageRow
                  key={getMessageKey(item)}
                  lazyRows={lazyRows}
                  timestamp={item.timestamp}
                  initiallyNearViewport={initiallyNearViewport}
                >
                  <MessageComponent
                    message={item}
                    prevMessage={messagePrevMessage}
                    createDiff={createDiff}
                    onFileOpen={onFileOpen}
                    onShowSettings={onShowSettings}
                    onGrantToolPermission={onGrantToolPermission}
                    showRawParameters={showRawParameters}
                    showThinking={showThinking}
                    selectedProject={selectedProject}
                    provider={provider}
                    onEditMessage={onEditMessage}
                    onForkFromMessage={onForkFromMessage}
                  />
                </LazyMessageRow>,
              );
              return rows;
            });
          })()}
        </>
      )}
      </div>
    </div>
  );
}

export default memo(ChatMessagesPane);
