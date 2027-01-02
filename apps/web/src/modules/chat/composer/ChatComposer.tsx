import type { CodexSpeed } from '@shared/codexSpeed';
import { useTranslation } from 'react-i18next';
import { useUiPreferenceOr } from '@/shared/context/UiPreferencesContext';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ChangeEvent,
  ClipboardEvent,
  FormEvent,
  KeyboardEvent,
  MouseEvent,
  ReactNode,
  RefObject,
  TouchEvent,
} from 'react';
import { PaperclipIcon, MessageSquareIcon, XIcon, Loader2, ArrowUpIcon, PencilIcon, LockIcon, CheckSquare, Square, AlertTriangleIcon, Gauge, PawPrint } from 'lucide-react';

import { readShrinkUploads, writeShrinkUploads } from '@/modules/chat/utils/attachmentUpload';

import { useVoiceInput } from '@/modules/chat/hooks/useVoiceInput';
import { useVoiceAvailable } from '@/modules/chat/hooks/useVoiceAvailable';
import { useVoiceRecordingKeys } from '@/modules/chat/hooks/useVoiceRecordingKeys';
import { useShortcutLabel } from '@/shared/shortcuts';
import type { ComposerSendMode } from '@/modules/chat/hooks/useChatComposerState';
import type { LLMProvider, QueuedDraft, ScheduledMessage, SlashCommand, SessionActivity, PendingPermissionRequest, PermissionMode, ProviderModelOption } from '@/shared/types';
import {
  PromptInput,
  PromptInputHeader,
  PromptInputBody,
  PromptInputTextarea,
  PromptInputFooter,
  PromptInputTools,
  PromptInputButton,
  PromptInputSubmit,
} from '@/modules/chat/composer/PromptInput';
import CommandMenu from '@/modules/chat/composer/CommandMenu';
import ActivityIndicator from '@/modules/chat/composer/ActivityIndicator';
import TokenRunnerTrack from '@/modules/chat/composer/TokenRunnerTrack';
import { useTokenVelocity } from '@/modules/chat/hooks/useTokenVelocity';
import { useThemeRunner } from '@/shared/context/UiStyleContext';
import { readSessionRunnerEnabled, writeSessionRunnerEnabled } from '@/shared/uiStyle';
import { subscribeToUserPreferences } from '@/shared/userSettings';
import ComposerAttachment from '@/modules/chat/composer/ComposerAttachment';
import VoiceInputButton from '@/modules/chat/composer/VoiceInputButton';
import VoiceRecordingBar, { COMPOSER_VOICE_TOGGLE_EVENT } from '@/modules/chat/composer/VoiceRecordingBar';
import PermissionRequestsBanner from '@/modules/chat/composer/PermissionRequestsBanner';
import TokenUsageSummary from '@/modules/chat/composer/TokenUsageSummary';
import PlanUsageChip, { hasPlanUsageRows } from '@/modules/chat/composer/PlanUsageChip';
import type {
  GatewayPlanUsage,
  OverviewProviderId,
  OverviewRefreshTarget,
  PlanUsage,
  ProviderPlanOverviewItem,
} from '@/modules/chat/hooks/usePlanUsage';
import QueuedMessageCard from '@/modules/chat/composer/QueuedMessageCard';
import ComposerSendModeMenu from '@/modules/chat/composer/ComposerSendModeMenu';
import { ScheduleMessagePopover } from '@/modules/chat/composer/ScheduleMessagePopover';
import { ScheduledMessageList } from '@/modules/chat/composer/ScheduledMessageList';
import type { ScheduleRequest } from '@/modules/chat/composer/useScheduledMessages';
import ComposerModelMenu, { type HandoffProviderOption } from '@/modules/chat/composer/ComposerModelMenu';
import ComposerPermissionMenu from '@/modules/chat/composer/ComposerPermissionMenu';
import { composerSlot, useComposerExtrasCount } from '@/shared/composerExtras';

type MentionableFile = {
  name: string;
  path: string;
};

type ChatComposerProps = {
  /** naru (M17 §15.4): the open conversation, for what waits to go with its next message (side-view memos). */
  extrasSessionId?: string | null;
  pendingPermissionRequests: PendingPermissionRequest[];
  handlePermissionDecision: (
    requestIds: string | string[],
    decision: { allow?: boolean; message?: string; rememberEntry?: string | null; updatedInput?: unknown },
  ) => void;
  handleGrantToolPermission: (suggestion: { entry: string; toolName: string }) => { success: boolean };
  activity: SessionActivity | null;
  isLoading: boolean;
  onAbortSession: () => void;
  permissionMode: PermissionMode;
  availablePermissionModes: PermissionMode[];
  onSelectPermissionMode: (mode: PermissionMode) => void;
  providerLabel: string;
  effort: string;
  codexSpeed?: CodexSpeed;
  onSelectCodexSpeed?: (speed: CodexSpeed) => void;
  claudeFast?: boolean;
  onSelectClaudeFast?: (fast: boolean) => void;
  availableEffortOptions: NonNullable<ProviderModelOption['effort']>['values'];
  onSelectEffort: (effort: string) => void;
  model: string;
  availableModelOptions: ProviderModelOption[];
  onSelectModel: (model: string) => void;
  modelsLoading: boolean;
  tokenBudget: Record<string, unknown> | null;
  onShowTokenUsage: () => void;
  onCompactNow?: () => void;
  compactDisabledReason?: 'running' | 'needTurn' | null;
  /** naru: active provider's plan usage left on the computer running this session. */
  planUsage?: PlanUsage | null;
  /** naru: all connected paid AI plan usages on this computer for the multi-AI popover. */
  planUsageOverview?: ProviderPlanOverviewItem[];
  /** naru: optional model gateway remaining credits on this computer. */
  gatewayUsage?: GatewayPlanUsage | null;
  activeProvider?: LLMProvider;
  planUsageRefreshingProvider?: 'all' | OverviewRefreshTarget | null;
  onRefreshPlanUsage?: (provider?: OverviewRefreshTarget) => void;
  onSelectProvider?: (provider: LLMProvider) => void;
  onSelectAccount?: (provider: OverviewProviderId, accountId: string) => void;
  canSwitchProvider?: boolean;
  handoffProviders?: HandoffProviderOption[];
  onHandoffToProvider?: (provider: LLMProvider, model?: string | null) => void;
  handoffDisabled?: boolean;
  handoffBusy?: boolean;
  slashCommandsCount: number;
  onToggleCommandMenu: () => void;
  hasInput: boolean;
  onClearInput: () => void;
  onSubmit: (
    event: FormEvent<HTMLFormElement> | MouseEvent<HTMLButtonElement> | TouchEvent<HTMLButtonElement>,
    submitOptions?: { mode?: ComposerSendMode },
  ) => void;
  isDragActive: boolean;
  queuedDraft: QueuedDraft | null;
  /** Set while the composer is replacing an already-sent message. */
  isEditingSentMessage: boolean;
  onCancelEditMessage: () => void;
  /** Messages waiting to be sent to this session later. */
  scheduledMessages: ScheduledMessage[];
  onScheduleMessage: (request: ScheduleRequest) => void;
  /** False before the session exists: a new chat has nowhere to schedule to yet. */
  canScheduleMessage?: boolean;
  onCancelScheduledMessage: (id: string) => void;
  onEditQueuedDraft: () => void;
  onDeleteQueuedDraft: () => void;
  /** Dispatches the already-queued draft immediately instead of waiting for the turn to finish. */
  onSendQueuedDraft: (mode: 'steer' | 'interrupt') => void;
  /** The send mode the split button currently submits with, and its setter for the menu. */
  sendMode: ComposerSendMode;
  onSelectSendMode: (mode: ComposerSendMode) => void;
  /** Whether the active provider supports `steer` (see providerCanSteer); gates the 'After next tool call' option in the send-mode menu and the queued-card steer action. */
  canSteer: boolean;
  attachedFiles: File[];
  /** naru (specs/file-transfer.md P3): 0..100 while attachments upload, else null. */
  uploadProgress: number | null;
  onRemoveAttachment: (index: number) => void;
  fileErrors: Map<string, string>;
  showFileDropdown: boolean;
  filteredFiles: MentionableFile[];
  selectedFileIndex: number;
  onSelectFile: (file: MentionableFile) => void;
  filteredCommands: SlashCommand[];
  selectedCommandIndex: number;
  onCommandSelect: (command: SlashCommand, index: number, isHover: boolean) => void;
  onCloseCommandMenu: () => void;
  isCommandMenuOpen: boolean;
  frequentCommands: SlashCommand[];
  getRootProps: (...args: unknown[]) => Record<string, unknown>;
  getInputProps: (...args: unknown[]) => Record<string, unknown>;
  openAttachmentPicker: () => void;
  inputHighlightRef: RefObject<HTMLDivElement>;
  renderInputWithMentions: (text: string) => ReactNode;
  textareaRef: RefObject<HTMLTextAreaElement>;
  input: string;
  onVoiceTranscript?: (text: string, send?: boolean) => void;
  onInputChange: (event: ChangeEvent<HTMLTextAreaElement>) => void;
  onTextareaClick: (event: MouseEvent<HTMLTextAreaElement>) => void;
  onTextareaKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  onTextareaPaste: (event: ClipboardEvent<HTMLTextAreaElement>) => void;
  onTextareaScrollSync: (target: HTMLTextAreaElement) => void;
  onTextareaInput: (event: FormEvent<HTMLTextAreaElement>) => void;
  isInputFocused?: boolean;
  onInputFocusChange?: (focused: boolean) => void;
  placeholder: string;
  isTextareaExpanded: boolean;
  sendByCtrlEnter?: boolean;
  /** naru (T7-1): quiet next-step hint rendered when the composer is empty. */
  promptHint?: string | null;
  onAcceptPromptHint?: () => void;
};

/**
 * Rendered by chat's ChatInterface as the whole input area: textarea, pending
 * attachments, queued message, permission banner, voice input and the
 * model/permission popovers that drive the next turn.
 */
export default function ChatComposer({
  extrasSessionId = null,
  pendingPermissionRequests,
  handlePermissionDecision,
  handleGrantToolPermission,
  activity,
  isLoading,
  onAbortSession,
  permissionMode,
  availablePermissionModes,
  onSelectPermissionMode,
  providerLabel,
  effort,
  codexSpeed,
  onSelectCodexSpeed,
  claudeFast,
  onSelectClaudeFast,
  availableEffortOptions,
  onSelectEffort,
  model,
  availableModelOptions,
  onSelectModel,
  modelsLoading,
  tokenBudget,
  onShowTokenUsage,
  onCompactNow,
  compactDisabledReason = null,
  planUsage = null,
  planUsageOverview,
  gatewayUsage = null,
  activeProvider,
  planUsageRefreshingProvider = null,
  onRefreshPlanUsage,
  onSelectProvider,
  onSelectAccount,
  canSwitchProvider = false,
  handoffProviders = [],
  onHandoffToProvider,
  handoffDisabled = false,
  handoffBusy = false,
  slashCommandsCount,
  onToggleCommandMenu,
  hasInput,
  onClearInput,
  onSubmit,
  isDragActive,
  queuedDraft,
  isEditingSentMessage,
  onCancelEditMessage,
  scheduledMessages,
  onScheduleMessage,
  canScheduleMessage = true,
  onCancelScheduledMessage,
  onEditQueuedDraft,
  onDeleteQueuedDraft,
  onSendQueuedDraft,
  sendMode,
  onSelectSendMode,
  canSteer,
  attachedFiles,
  uploadProgress,
  onRemoveAttachment,
  fileErrors,
  showFileDropdown,
  filteredFiles,
  selectedFileIndex,
  onSelectFile,
  filteredCommands,
  selectedCommandIndex,
  onCommandSelect,
  onCloseCommandMenu,
  isCommandMenuOpen,
  frequentCommands,
  getRootProps,
  getInputProps,
  openAttachmentPicker,
  inputHighlightRef,
  renderInputWithMentions,
  textareaRef,
  input,
  onVoiceTranscript,
  onInputChange,
  onTextareaClick,
  onTextareaKeyDown,
  onTextareaPaste,
  onTextareaScrollSync,
  onTextareaInput,
  isInputFocused = false,
  onInputFocusChange,
  placeholder,
  isTextareaExpanded,
  sendByCtrlEnter,
  promptHint = null,
  onAcceptPromptHint,
}: ChatComposerProps) {
  const activeAccountPool = useMemo(
    () => planUsageOverview?.find((item) => item.provider === activeProvider)?.accountPool ?? null,
    [planUsageOverview, activeProvider],
  );
  const hasUsageMark = hasPlanUsageRows(planUsage)
    || Boolean(planUsageOverview?.some((item) => item.activePaid))
    || Boolean(gatewayUsage);
  const { t } = useTranslation('chat');
  const fileDropdownRef = useRef<HTMLDivElement | null>(null);
  const selectedFileRef = useRef<HTMLDivElement | null>(null);
  const commandMenuPosition = useMemo(() => {
    if (!isCommandMenuOpen) {
      return { top: 0, left: 16, bottom: 90 };
    }
    const textareaRect = textareaRef.current?.getBoundingClientRect();
    return {
      top: textareaRect ? Math.max(16, textareaRect.top - 316) : 0,
      left: textareaRect ? textareaRect.left : 16,
      bottom: textareaRect ? window.innerHeight - textareaRect.top + 8 : 90,
    };
  }, [isCommandMenuOpen, textareaRef]);

  useEffect(() => {
    const dropdown = fileDropdownRef.current;
    const selectedFile = selectedFileRef.current;
    if (!showFileDropdown || !dropdown || !selectedFile) {
      return;
    }

    const itemTop = selectedFile.offsetTop;
    const itemBottom = itemTop + selectedFile.offsetHeight;
    const visibleTop = dropdown.scrollTop;
    const visibleBottom = visibleTop + dropdown.clientHeight;

    if (itemTop < visibleTop) {
      dropdown.scrollTop = itemTop;
    } else if (itemBottom > visibleBottom) {
      dropdown.scrollTop = itemBottom - dropdown.clientHeight;
    }
  }, [selectedFileIndex, showFileDropdown]);

  // Voice state is hosted here (not in the mic button) so the main Send button can stop
  // recording and send the transcript in one tap, the way the mic button drops it in the box.
  const voiceEnabled = useUiPreferenceOr('voiceEnabled', true);
  const voiceAvailable = useVoiceAvailable();
  const voiceShortcutLabel = useShortcutLabel('voiceInput');
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const voiceErrorTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleVoiceError = useCallback((msg: string) => {
    setVoiceError(msg);
    if (voiceErrorTimer.current) clearTimeout(voiceErrorTimer.current);
    voiceErrorTimer.current = setTimeout(() => setVoiceError(null), 4000);
  }, []);
  useEffect(() => () => {
    if (voiceErrorTimer.current) clearTimeout(voiceErrorTimer.current);
  }, []);
  const handleTranscriptAndFocus = useCallback((text: string, send?: boolean) => {
    onVoiceTranscript?.(text, send);
    if (!send) {
      window.setTimeout(() => {
        const el = textareaRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }, 0);
    }
  }, [onVoiceTranscript, textareaRef]);
  const {
    state: voiceState,
    elapsedSec: voiceElapsedSec,
    toggle: voiceToggle,
    stop: voiceStop,
    cancel: voiceCancel,
  } = useVoiceInput(
    handleTranscriptAndFocus,
    handleVoiceError,
  );
  const isRecording = voiceState === 'recording';
  const isTranscribing = voiceState === 'transcribing';

  useVoiceRecordingKeys({
    recording: isRecording,
    onConfirmSend: () => voiceStop({ send: true }),
    onCancel: voiceCancel,
  });

  useEffect(() => {
    if (!onVoiceTranscript) return undefined;
    const onVoiceShortcut = () => {
      if (!voiceAvailable) {
        handleVoiceError(
          voiceEnabled
            ? t('voice.unavailableBackend', { defaultValue: 'Voice server is not connected. Check Settings › Voice.' })
            : t('voice.disabledInSettings', { defaultValue: 'Turn on Voice in Settings › Voice.' }),
        );
        return;
      }
      voiceToggle();
    };
    window.addEventListener(COMPOSER_VOICE_TOGGLE_EVENT, onVoiceShortcut);
    return () => window.removeEventListener(COMPOSER_VOICE_TOGGLE_EVENT, onVoiceShortcut);
  }, [handleVoiceError, onVoiceTranscript, t, voiceAvailable, voiceEnabled, voiceToggle]);

  // Detect if the AskUserQuestion interactive panel is active
  const hasQuestionPanel = pendingPermissionRequests.some(
    (r) => r.toolName === 'AskUserQuestion'
  );

  // Hide the thinking/status bar while any permission request is pending
  const hasPendingPermissions = pendingPermissionRequests.length > 0;
  const hasActivityIndicator = Boolean(activity && !hasPendingPermissions);
  const tokenVelocity = useTokenVelocity(extrasSessionId, isLoading || hasActivityIndicator);
  const activeRunner = useThemeRunner();
  const isCatRunner = Boolean(activeRunner?.id?.includes('kitty') || activeRunner?.id?.includes('cat'));
  const runnerScopeKey = extrasSessionId ?? null;
  const [tokenRunnerEnabled, setTokenRunnerEnabled] = useState(() => readSessionRunnerEnabled(runnerScopeKey));
  const [runnerPreviewNonce, setRunnerPreviewNonce] = useState(0);
  useEffect(() => {
    setTokenRunnerEnabled(readSessionRunnerEnabled(runnerScopeKey));
  }, [runnerScopeKey]);
  useEffect(() => subscribeToUserPreferences(() => {
    setTokenRunnerEnabled(readSessionRunnerEnabled(runnerScopeKey));
  }), [runnerScopeKey]);
  const handleToggleTokenRunner = useCallback(() => {
    const next = !readSessionRunnerEnabled(runnerScopeKey);
    writeSessionRunnerEnabled(runnerScopeKey, next);
    setTokenRunnerEnabled(next);
    if (next && !isLoading && !hasActivityIndicator) {
      setRunnerPreviewNonce((n) => n + 1);
    }
  }, [runnerScopeKey, isLoading, hasActivityIndicator]);

  // naru (M17 §15.4): side-view memos waiting for this conversation make a message on their own.
  const extrasCount = useComposerExtrasCount(extrasSessionId);
  const ExtrasSlot = extrasCount > 0 ? composerSlot() : null;
  const sendExtras = () => onSubmit({ preventDefault: () => undefined } as MouseEvent<HTMLButtonElement>, { mode: sendMode });
  const canQueueDraft = isLoading && Boolean(input.trim() || attachedFiles.length > 0 || extrasCount > 0);
  // naru (specs/file-transfer.md P3): a phone camera makes a 4000px image and
  // nothing in the chat shows one bigger than the window, so they are scaled
  // down before sending. It can be turned off — some work needs the original.
  const [shrinkUploads, setShrinkUploads] = useState(readShrinkUploads);
  const toggleShrinkUploads = () => {
    setShrinkUploads((enabled) => {
      writeShrinkUploads(!enabled);
      return !enabled;
    });
  };
  const hasShrinkableImage = attachedFiles.some((file) => /^image\/(jpeg|png|webp)$/.test(file.type));
  // naru (specs/file-transfer.md P3): a file refused before it was attached has
  // no chip to carry its error, so it needs saying here or the pick looks like it
  // did nothing at all — which is how an oversized APK used to vanish.
  const refusedFiles = Array.from(fileErrors).filter(
    ([name]) => !attachedFiles.some((file) => file.name === name),
  );
  const submitHint = canQueueDraft
    ? !canSteer
      ? sendByCtrlEnter
        ? t('input.hintText.sendModesNoSteerCtrlEnter', {
            defaultValue: 'Ctrl+Enter · after turn — Ctrl+Alt+Enter · now',
          })
        : t('input.hintText.sendModesNoSteer', {
            defaultValue: 'Enter · after turn — Ctrl+Shift+Enter · now',
          })
      : sendByCtrlEnter
        ? t('input.hintText.sendModesCtrlEnter', {
            defaultValue: 'Ctrl+Enter · after turn — Ctrl+Shift+Enter · after next tool call — Ctrl+Alt+Enter · now',
          })
        : t('input.hintText.sendModes', {
            defaultValue: 'Enter · after turn — Ctrl+Enter · after next tool call — Ctrl+Shift+Enter · now',
          })
    : sendByCtrlEnter
      ? t('input.hintText.ctrlEnter')
      : t('input.hintText.enter');
  const hasQueuedDraft = Boolean(queuedDraft);
  const submitAriaLabel = canQueueDraft
    ? sendMode === 'queue' && hasQueuedDraft
      ? t('input.queue.append', { defaultValue: 'Add to queued message' })
      : t(`input.sendMode.${sendMode}`, { defaultValue: sendMode })
    : isLoading
      ? t('input.stop')
      : t('input.send');

  return (
    <div className="chat-composer-shell relative flex-shrink-0 px-2 pb-2 pt-0 sm:px-4 sm:pb-4 md:px-4 md:pb-6">
      {/* ActivityIndicator renders directly above PromptInput inside the composer flow below so it never floats above TokenRunnerTrack. */}

      {pendingPermissionRequests.length > 0 && (
        <div className="mx-auto mb-3 max-w-[var(--naru-chat-width)]">
          <PermissionRequestsBanner
            pendingPermissionRequests={pendingPermissionRequests}
            handlePermissionDecision={handlePermissionDecision}
            handleGrantToolPermission={handleGrantToolPermission}
          />
        </div>
      )}

      <ScheduledMessageList
        scheduledMessages={scheduledMessages}
        onCancel={onCancelScheduledMessage}
      />

      {isEditingSentMessage && (
        <div className="mx-auto mb-2 flex max-w-[var(--naru-chat-width)] items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-foreground">
          <PencilIcon className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
          <span className="min-w-0 flex-1">
            {t('composer.editing.title')}
            {' — '}
            <span className="text-muted-foreground">{t('composer.editing.filesNotReverted')}</span>
          </span>
          <button
            type="button"
            onClick={onCancelEditMessage}
            className="shrink-0 rounded-md px-2 py-1 font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            {t('composer.editing.cancel')}
          </button>
        </div>
      )}

      {queuedDraft && (
        <QueuedMessageCard
          content={queuedDraft.content}
          attachmentCount={
            queuedDraft.uploadedAttachments?.length ?? queuedDraft.attachments.length
          }
          onEdit={onEditQueuedDraft}
          onDelete={onDeleteQueuedDraft}
          onSendNow={onSendQueuedDraft}
          canSteer={canSteer}
        />
      )}

      {!hasQuestionPanel && <div className="relative mx-auto max-w-[var(--naru-chat-width)]">
        {showFileDropdown && filteredFiles.length > 0 && (
          <div
            ref={fileDropdownRef}
            className="absolute bottom-full left-0 right-0 z-50 mb-2 max-h-48 overflow-y-auto rounded-xl border border-border/50 bg-card/95 shadow-lg backdrop-blur-md"
          >
            {filteredFiles.map((file, index) => (
              <div
                key={file.path}
                ref={index === selectedFileIndex ? selectedFileRef : undefined}
                className={`cursor-pointer touch-manipulation border-b border-border/30 px-4 py-3 last:border-b-0 ${
                  index === selectedFileIndex
                    ? 'bg-primary/8 text-primary'
                    : 'text-foreground hover:bg-accent/50'
                }`}
                onMouseDown={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                }}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  onSelectFile(file);
                }}
              >
                <div className="text-sm font-medium">{file.name}</div>
                <div className="font-mono text-xs text-muted-foreground">{file.path}</div>
              </div>
            ))}
          </div>
        )}

        <CommandMenu
          commands={filteredCommands}
          selectedIndex={selectedCommandIndex}
          onSelect={onCommandSelect}
          onClose={onCloseCommandMenu}
          position={commandMenuPosition}
          isOpen={isCommandMenuOpen}
          frequentCommands={frequentCommands}
        />

        {!hasPendingPermissions && (
          <TokenRunnerTrack
            scopeKey={runnerScopeKey}
            velocity={tokenVelocity}
            isProcessing={isLoading || hasActivityIndicator}
            tokenUsage={tokenBudget}
            hasActivityBar={hasActivityIndicator}
            previewNonce={runnerPreviewNonce}
          />
        )}

        {!hasPendingPermissions && (
          <div className="pointer-events-none relative z-10 translate-y-px bg-transparent">
            <ActivityIndicator activity={activity} onAbort={onAbortSession} isInputFocused={isInputFocused} />
          </div>
        )}

        <PromptInput
          onSubmit={onSubmit as (event: FormEvent<HTMLFormElement>) => void}
          status={isLoading ? 'streaming' : 'ready'}
          className={[
            isTextareaExpanded ? 'chat-input-expanded' : '',
            hasActivityIndicator ? 'rounded-t-none' : '',
          ].filter(Boolean).join(' ')}
          {...getRootProps()}
        >
          {isDragActive && (
            <div className="absolute inset-0 z-50 flex items-center justify-center rounded-2xl border-2 border-dashed border-primary/50 bg-primary/15">
              <div className="rounded-xl border border-border/30 bg-card p-4 shadow-lg">
                <svg className="mx-auto mb-2 h-8 w-8 text-primary" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12"
                  />
                </svg>
                <p className="text-sm font-medium">Drop files here</p>
              </div>
            </div>
          )}

          {(isRecording || isTranscribing) && (
            <PromptInputHeader>
              <VoiceRecordingBar
                state={voiceState}
                elapsedSec={voiceElapsedSec}
                onCancel={voiceCancel}
                shortcutLabel={voiceShortcutLabel}
              />
            </PromptInputHeader>
          )}

          {voiceError && (!voiceAvailable || !onVoiceTranscript) && (
            <PromptInputHeader>
              <div
                data-naru="voice-error-banner"
                role="alert"
                className="rounded-xl border border-red-500/20 bg-red-500/10 px-3 py-1.5 text-xs text-red-600 dark:text-red-400"
              >
                {voiceError}
              </div>
            </PromptInputHeader>
          )}

          {ExtrasSlot && extrasSessionId && (
            <PromptInputHeader>
              <ExtrasSlot sessionId={extrasSessionId} onSend={sendExtras} />
            </PromptInputHeader>
          )}

          {(attachedFiles.length > 0 || refusedFiles.length > 0) && (
            <PromptInputHeader>
              <div className="rounded-xl bg-muted/40 p-2">
                {refusedFiles.length > 0 && (
                  <ul
                    className={`space-y-1 ${attachedFiles.length > 0 ? 'mb-2' : ''}`}
                    data-naru="attachment-refusals"
                  >
                    {refusedFiles.map(([name, error]) => (
                      <li key={name} className="flex items-start gap-1.5 text-xs text-destructive">
                        <AlertTriangleIcon className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        <span className="min-w-0 break-all">
                          <span className="font-medium">{name}</span>
                          {' — '}
                          {error}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="flex flex-wrap gap-2">
                  {attachedFiles.map((file, index) => (
                    <ComposerAttachment
                      key={`${file.name}-${file.lastModified}-${index}`}
                      file={file}
                      onRemove={() => onRemoveAttachment(index)}
                      error={fileErrors.get(file.name)}
                    />
                  ))}
                </div>
                {hasShrinkableImage && uploadProgress === null && (
                  <button
                    type="button"
                    onClick={toggleShrinkUploads}
                    className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
                    data-naru="shrink-uploads-toggle"
                    aria-pressed={shrinkUploads}
                  >
                    {shrinkUploads ? <CheckSquare className="h-3.5 w-3.5" /> : <Square className="h-3.5 w-3.5" />}
                    {t('input.shrinkImages', { defaultValue: 'Scale large images down before sending' })}
                  </button>
                )}
                {uploadProgress !== null && (
                  <div className="mt-2" data-naru="upload-progress">
                    <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
                      <div
                        className="h-full rounded-full bg-primary transition-[width] duration-150"
                        style={{ width: `${uploadProgress}%` }}
                      />
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {t('input.uploading', { defaultValue: 'Uploading… {{percent}}%', percent: uploadProgress })}
                    </p>
                  </div>
                )}
              </div>
            </PromptInputHeader>
          )}

          <input {...getInputProps()} />

          <PromptInputBody>
            <div ref={inputHighlightRef} aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden rounded-xl">
              <div className="chat-input-placeholder block w-full whitespace-pre-wrap break-words py-2 pl-4 pr-10 text-sm leading-6 text-transparent">
                {renderInputWithMentions(input)}
              </div>
            </div>

            <PromptInputTextarea
              ref={textareaRef}
              dir="auto"
              value={input}
              onChange={onInputChange}
              onClick={onTextareaClick}
              onKeyDown={onTextareaKeyDown}
              onPaste={onTextareaPaste}
              onScroll={(event) => onTextareaScrollSync(event.target as HTMLTextAreaElement)}
              onFocus={() => onInputFocusChange?.(true)}
              onBlur={() => onInputFocusChange?.(false)}
              onInput={onTextareaInput}
              placeholder={!input && !isLoading && promptHint ? '' : placeholder}
              className="pr-10"
            />
            <div className="absolute right-2 top-1.5 z-20">
              <PromptInputButton
                tooltip={{
                  content: tokenRunnerEnabled
                    ? t('tokenRunner.hide', { defaultValue: 'Hide token runner' })
                    : t('tokenRunner.show', { defaultValue: 'Show token runner' }),
                  side: 'left',
                }}
                onClick={handleToggleTokenRunner}
                aria-pressed={tokenRunnerEnabled}
                aria-label={tokenRunnerEnabled
                  ? t('tokenRunner.hide', { defaultValue: 'Hide token runner' })
                  : t('tokenRunner.show', { defaultValue: 'Show token runner' })}
                data-naru="token-runner-composer-toggle"
                className={tokenRunnerEnabled
                  ? 'h-6 w-6 rounded-md bg-primary/10 text-primary/80 hover:bg-primary/15 hover:text-primary [&_svg]:size-3.5'
                  : 'h-6 w-6 rounded-md text-muted-foreground/45 hover:bg-accent/60 hover:text-foreground [&_svg]:size-3.5'}
              >
                {isCatRunner ? <PawPrint /> : <Gauge />}
              </PromptInputButton>
            </div>
            {!input && !isLoading && promptHint && (
              <div
                data-naru="prompt-hint"
                className="pointer-events-none absolute left-4 right-10 top-2 flex items-center gap-2 text-sm leading-6 text-muted-foreground/60"
              >
                <span className="min-w-0 truncate">{promptHint}</span>
                <button
                  type="button"
                  onClick={() => onAcceptPromptHint?.()}
                  className="pointer-events-auto inline-flex shrink-0 items-center rounded border border-border/60 bg-muted/60 px-1.5 py-0.5 text-[11px] font-medium leading-none text-muted-foreground transition-colors hover:border-primary/40 hover:bg-primary/10 hover:text-foreground"
                  title={t('input.acceptPromptHint', { defaultValue: 'Press → or click to fill' })}
                >
                  →
                </button>
              </div>
            )}
        </PromptInputBody>

        <PromptInputFooter className="flex-wrap gap-y-1">
          <PromptInputTools className="min-w-0">
            <PromptInputButton
              tooltip={{ content: t('input.attachFiles') }}
              onClick={openAttachmentPicker}
              aria-label={t('input.attachFiles')}
            >
              <PaperclipIcon />
            </PromptInputButton>

            {onVoiceTranscript && voiceAvailable && (
              <VoiceInputButton
                state={voiceState}
                onToggle={voiceToggle}
                errorMsg={voiceError}
                shortcutLabel={voiceShortcutLabel}
              />
            )}

            {/* naru: the plan ring sits beside the stock token count and commands button. */}
            {hasUsageMark && (
              <PlanUsageChip
                usage={planUsage}
                tokenUsage={tokenBudget}
                overview={planUsageOverview}
                gatewayUsage={gatewayUsage}
                activeProvider={activeProvider}
                activeModel={model}
                refreshingProvider={planUsageRefreshingProvider}
                onRefresh={onRefreshPlanUsage}
                onSelectProvider={onSelectProvider}
                onSelectAccount={onSelectAccount}
                canSwitchProvider={canSwitchProvider}
                canHandoffProvider={!canSwitchProvider && Boolean(onHandoffToProvider)}
                handoffDisabled={handoffDisabled}
                onHandoffProvider={onHandoffToProvider ? (next) => onHandoffToProvider(next, null) : undefined}
              />
            )}

            <TokenUsageSummary
              usage={tokenBudget}
              provider={activeProvider}
              model={model}
              modelLabel={availableModelOptions.find((option) => option.value === model)?.label ?? model}
              onClick={onShowTokenUsage}
              onCompactNow={onCompactNow}
              compactDisabledReason={compactDisabledReason}
            />

            <PromptInputButton
              tooltip={{ content: t('input.showAllCommands') }}
              onClick={onToggleCommandMenu}
              className="relative"
            >
              <MessageSquareIcon />
              {slashCommandsCount > 0 && (
                <span
                  className="absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full bg-primary text-[10px] font-bold text-primary-foreground"
                >
                  {slashCommandsCount}
                </span>
              )}
            </PromptInputButton>

            {hasInput && (
              <PromptInputButton
                tooltip={{ content: t('input.clearInput', { defaultValue: 'Clear input' }) }}
                onClick={onClearInput}
                className="hidden sm:flex"
              >
                <XIcon />
              </PromptInputButton>
            )}

          </PromptInputTools>

          <div className="ml-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
            <ScheduleMessagePopover
              hasContent={Boolean(input.trim())}
              canSchedule={canScheduleMessage}
              onSchedule={onScheduleMessage}
            />

            <ComposerModelMenu
              provider={activeProvider}
              effort={effort}
              codexSpeed={codexSpeed}
              onSelectCodexSpeed={onSelectCodexSpeed}
              claudeFast={claudeFast}
              onSelectClaudeFast={onSelectClaudeFast}
              planLabel={planUsage?.planLabel}
              effortOptions={availableEffortOptions}
              onSelectEffort={onSelectEffort}
              model={model}
              modelOptions={availableModelOptions}
              onSelectModel={onSelectModel}
              modelsLoading={modelsLoading}
              accountPool={activeAccountPool}
              onSelectAccount={
                onSelectAccount && (activeProvider === 'gemini' || activeProvider === 'claude')
                  ? (accountId) => onSelectAccount(activeProvider, accountId)
                  : undefined
              }
              handoffProviders={handoffProviders}
              onHandoffToProvider={onHandoffToProvider}
              handoffDisabled={handoffDisabled}
              handoffBusy={handoffBusy}
            />

            <ComposerPermissionMenu
              permissionMode={permissionMode}
              permissionModes={availablePermissionModes}
              onSelectPermissionMode={onSelectPermissionMode}
              providerLabel={providerLabel}
            />

            <div className="flex shrink-0 items-stretch">
              <PromptInputSubmit
                onClick={
                  canQueueDraft
                    ? (e: MouseEvent<HTMLButtonElement>) => {
                        e.preventDefault();
                        onSubmit(e, { mode: sendMode });
                      }
                    : isLoading
                      ? onAbortSession
                      : isRecording
                        ? (e: MouseEvent<HTMLButtonElement>) => {
                            e.preventDefault();
                            voiceStop({ send: true });
                          }
                        : undefined
                }
                disabled={
                  isLoading
                    ? false
                    : isRecording
                      ? false
                      : isTranscribing
                        ? true
                        : !input.trim() && attachedFiles.length === 0 && extrasCount === 0
                }
                aria-label={submitAriaLabel}
                title={submitAriaLabel}
                className={
                  canQueueDraft
                    ? 'h-10 w-9 rounded-r-none sm:h-10 sm:w-9'
                    : 'h-10 w-10 sm:h-10 sm:w-10'
                }
              >
                {isTranscribing ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : canQueueDraft ? (
                  <ArrowUpIcon className="h-4 w-4" />
                ) : undefined}
              </PromptInputSubmit>

              {canQueueDraft && (
                <ComposerSendModeMenu
                  sendMode={sendMode}
                  sendByCtrlEnter={sendByCtrlEnter}
                  canSteer={canSteer}
                  onSelect={(mode) => {
                    onSelectSendMode(mode);
                    onSubmit(
                      { preventDefault: () => undefined } as MouseEvent<HTMLButtonElement>,
                      { mode },
                    );
                  }}
                />
              )}
            </div>
          </div>

          {/* naru: the key hints only earn their line when there is a choice of how to send. */}
          {canQueueDraft && (
            <div className="order-last hidden basis-full px-2 text-center text-xs leading-4 text-muted-foreground/50 lg:block">
              {submitHint}
            </div>
          )}
        </PromptInputFooter>
      </PromptInput>
      </div>}
    </div>
  );
}
