import { useEffect, useRef } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';

import type { ServerEvent,MarkSessionIdle,MarkSessionProcessing,PendingPermissionRequest,ProjectSession,LLMProvider,NormalizedMessage,GetSessionActivity,MarkSessionBackground } from '@/shared/types';
import { showCompletionTitleIndicator } from '@/modules/chat/utils/pageTitleNotification';
import { playChatCompletionSound, playNotificationSound } from '@/shared/utils';
import type { SessionStore } from '@/modules/chat/hooks/useSessionStore';
import { normalizedToChatMessages } from '@/modules/chat/hooks/useChatMessages';
import { collectRunningBackgroundTasks, listRunningBackgroundLaunches, readBackgroundTaskId, readBackgroundTaskStatus } from '@/modules/chat/utils/backgroundTasks';
import { SESSION_RUN_STARTED_EVENT } from '@/shared/chatDrafts';
import {
  estimateTokensFromText,
  recordTokenActivity,
  recordTokenBudget,
  resetTurnVelocity,
} from '@/modules/chat/utils/tokenVelocityBus';
import { workTasks } from '@/shared/watchTasks';

const isActionablePermissionRequest = (request: { toolName?: unknown } | null | undefined): boolean => {
  return request?.toolName !== 'ExitPlanMode' && request?.toolName !== 'exit_plan_mode';
};

const hasActionablePermissionRequests = (requests: Array<{ toolName?: unknown }> | null | undefined): boolean => {
  return Array.isArray(requests) && requests.some((request) => isActionablePermissionRequest(request));
};

type UseChatRealtimeHandlersArgs = {
  isActive: boolean;
  subscribe: (listener: (event: ServerEvent) => void) => () => void;
  provider: LLMProvider;
  selectedSession: ProjectSession | null;
  currentSessionId: string | null;
  setTokenBudget: (budget: Record<string, unknown> | null) => void;
  pendingPermissionRequests: PendingPermissionRequest[];
  setPendingPermissionRequests: Dispatch<SetStateAction<PendingPermissionRequest[]>>;
  streamTimerRef: MutableRefObject<number | null>;
  accumulatedStreamRef: MutableRefObject<string>;
  /**
   * Highest live `seq` observed per session. Essential for reconnect catch-up:
   * `chat.subscribe` sends this value as `lastSeq` so the server replays only
   * the events this client actually missed. Written here on every sequenced
   * frame; read wherever a `chat.subscribe` is sent (session open, reconnect).
   */
  lastSeqRef: MutableRefObject<Map<string, number>>;
  /** When each session's `chat.subscribe` was last sent; guards stale idle acks. */
  statusCheckSentAtRef: MutableRefObject<Map<string, number>>;
  onSessionProcessing?: MarkSessionProcessing;
  onSessionIdle?: MarkSessionIdle;
  /** Reports the tasks a session still runs once its turn ends, so it reads as background work rather than idle. */
  onSessionBackground?: MarkSessionBackground;
  /**
   * `chat_steered` ack: the composer's pending `chat.steer` for this session
   * was resolved — either folded into the running turn (a real `uuid`), or,
   * when nothing was running to fold into, the server fell back to an
   * ordinary run (`fallback: true`, no `uuid` — see chat-websocket.service.ts's
   * `handleChatSteer`).
   */
  onSteerAcked?: (sessionId: string, uuid?: string, fallback?: boolean) => void;
  /**
   * `protocol_error` with `STEER_UNSUPPORTED` or `RUN_IN_PROGRESS` while a
   * `chat.steer` is outstanding — the composer silently re-queues the text
   * instead of losing it. Returns `true` only when it actually consumed a
   * pending steer for this session; the caller falls through to the normal
   * error-row + idle handling for anything else (e.g. an ordinary
   * `chat.send` refused with `RUN_IN_PROGRESS` while nothing was steering).
   */
  onSteerRejected?: (sessionId: string, code?: string) => boolean | void;
  /**
   * A session's turn ended (`complete`, any reason). Drops any `chat.steer`
   * this session still has outstanding — the turn it was pushed at is over
   * either way, so an ack/rejection that arrives late for it must not be
   * allowed to re-queue stale text against whatever turn comes next.
   */
  onSteerSettled?: (sessionId: string) => void;
  getSessionActivity?: GetSessionActivity;
  onWebSocketReconnect?: () => void;
  requestLatestMessages: (sessionId: string, allowNetwork?: boolean) => Promise<void>;
  sessionStore: SessionStore;
  /** naru (T7-1): Claude SDK next-prompt suggestion for a session. */
  onPromptSuggestion?: (sessionId: string, suggestion: string | null) => void;
};

/* ------------------------------------------------------------------ */
/*  Hook                                                              */
/* ------------------------------------------------------------------ */

/**
 * Routes server events into the session store and processing-state map.
 *
 * This is intentionally a thin reducer over the unified `kind`-based
 * protocol: every frame is keyed by the stable app session id, so there is
 * no session-id handoff, no provider branching, and no navigation here.
 * Sidebar events (`session_upserted`, `loading_progress`) are handled by
 * `useProjectsState`, not in this hook.
 */
export function useChatRealtimeHandlers({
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
  onSteerAcked,
  onSteerRejected,
  onSteerSettled,
  getSessionActivity,
  onWebSocketReconnect,
  requestLatestMessages,
  sessionStore,
  onPromptSuggestion,
}: UseChatRealtimeHandlersArgs) {
  // Session switches can send `chat.subscribe` before this effect has a chance
  // to rebind the websocket listener. Read the visible session id from a ref
  // so a fast `chat_subscribed` ack is matched against the current view, not
  // the previous render's closed-over selection.
  const activeViewSessionIdRef = useRef<string | null>(selectedSession?.id || currentSessionId || null);
  activeViewSessionIdRef.current = selectedSession?.id || currentSessionId || null;
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;

  // Keep the latest pending-permission snapshot available to the websocket
  // listener so back-to-back permission events can dedupe and re-arm the
  // notification sound before React finishes a rerender.
  const pendingPermissionRequestsRef = useRef(pendingPermissionRequests);

  useEffect(() => {
    pendingPermissionRequestsRef.current = pendingPermissionRequests;
  }, [pendingPermissionRequests]);

  // Per-session stream buffers so concurrent or background sessions never
  // collide on one shared text ref or dump raw `stream_delta` chunks as
  // separate transcript rows (each chunk otherwise renders its own bubble +
  // copy/speak footer when switching sessions mid-turn).
  type SessionStreamBuffer = {
    text: string;
    timer: number | null;
    finalId?: string;
    provider: LLMProvider;
    timestamp?: string;
  };
  const streamBuffersRef = useRef(new Map<string, SessionStreamBuffer>());
  // Tracks the latest live runId per session so duplicate replay frames from
  // the same run (`seq <= lastSeq`) are dropped instead of doubling streamed
  // text or tool rows, while a brand-new run (new `runId`, seq starting at 1)
  // resets the cursor cleanly.
  const lastRunIdRef = useRef(new Map<string, string>());
  // Sessions whose previous run ended cleanly (fallback cursor reset for older
  // servers that do not stamp `runId` on sequenced frames).
  const completedRunSessionsRef = useRef(new Set<string>());
  // Deferred single retry after `complete` when a provider's transcript flush
  // lags behind the live terminal frame.
  const settledRefreshTimersRef = useRef(new Map<string, number>());

  useEffect(() => () => {
    for (const buf of streamBuffersRef.current.values()) {
      if (buf.timer !== null) {
        clearTimeout(buf.timer);
        buf.timer = null;
      }
    }
    streamBuffersRef.current.clear();
    for (const timer of settledRefreshTimersRef.current.values()) {
      clearTimeout(timer);
    }
    settledRefreshTimersRef.current.clear();
  }, []);

  useEffect(() => {
    const flushStreamBuffer = (sid: string, finalize: boolean, explicitFinalId?: string) => {
      const buf = streamBuffersRef.current.get(sid);
      if (!buf) {
        if (finalize) {
          sessionStore.finalizeStreaming(sid, explicitFinalId);
        }
        return;
      }
      if (buf.timer !== null) {
        clearTimeout(buf.timer);
        buf.timer = null;
      }
      if (buf.text) {
        if (buf.timestamp) {
          sessionStore.updateStreaming(sid, buf.text, buf.provider, buf.timestamp);
        } else {
          sessionStore.updateStreaming(sid, buf.text, buf.provider);
        }
      }
      if (finalize) {
        const finalId = explicitFinalId || buf.finalId;
        streamBuffersRef.current.delete(sid);
        if (sid === activeViewSessionIdRef.current) {
          if (streamTimerRef.current) {
            clearTimeout(streamTimerRef.current);
            streamTimerRef.current = null;
          }
          accumulatedStreamRef.current = '';
        }
        sessionStore.finalizeStreaming(sid, finalId);
      }
    };

    // What a session that has finished responding is left with: the tasks it
    // launched that are still running, or nothing, which marks it idle. The
    // store's records are what the transcript's cards fold their live status
    // from, so this reads the same answer they draw.
    const reportRemainingBackgroundWork = (sid: string) => {
      // naru (2026-12-16): a watch left armed (a Monitor) does not keep the session working.
      onSessionBackground?.(sid, workTasks(collectRunningBackgroundTasks(normalizedToChatMessages(sessionStore.getMessages(sid)))));
    };

    const handleEvent = (msg: ServerEvent) => {
      if (!msg.kind) {
        return;
      }

      const activeViewSessionId = activeViewSessionIdRef.current;
      const sid = (typeof msg.sessionId === 'string' && msg.sessionId) || activeViewSessionId;

      // Record replay progress and drop already-processed replay frames for
      // the same run. Without this guard, a `chat.subscribe` sent while live
      // frames are already in flight causes the server to replay those same
      // `seq` numbers, doubling `stream_delta` text and appending duplicate
      // `tool_use` / `text` rows.
      if (sid && typeof msg.seq === 'number') {
        const known = lastSeqRef.current.get(sid) ?? 0;
        const eventRunId = typeof msg.runId === 'string' && msg.runId ? msg.runId : null;
        const knownRunId = lastRunIdRef.current.get(sid) ?? null;

        if (eventRunId && eventRunId !== knownRunId) {
          // Brand-new run: reset cursor to this run's first observed seq.
          lastRunIdRef.current.set(sid, eventRunId);
          completedRunSessionsRef.current.delete(sid);
          lastSeqRef.current.set(sid, msg.seq);
        } else if (!eventRunId && completedRunSessionsRef.current.has(sid) && msg.seq <= known) {
          // Legacy server without `runId`: a new run restarted seq from 1 after `complete`.
          completedRunSessionsRef.current.delete(sid);
          lastSeqRef.current.set(sid, msg.seq);
        } else if (msg.seq <= known) {
          return;
        } else {
          if (eventRunId) {
            lastRunIdRef.current.set(sid, eventRunId);
          }
          completedRunSessionsRef.current.delete(sid);
          lastSeqRef.current.set(sid, msg.seq);
        }
      }

      switch (msg.kind) {
        case 'websocket_reconnected':
          onWebSocketReconnect?.();
          return;

        case 'session_run_started':
          // naru: a turn started somewhere other than this tab — on the phone,
          // in another window, or by the server itself (scheduled message,
          // plan-limit resume, turn recovery). If it is the session on screen,
          // re-sync and re-subscribe, the same as after a reconnect, so its
          // stream and approval requests reach this tab while it runs.
          if (typeof msg.sessionId === 'string' && typeof window !== 'undefined') {
            // Any session: its queued card may be on a composer (see SESSION_RUN_STARTED_EVENT).
            window.dispatchEvent(new CustomEvent(SESSION_RUN_STARTED_EVENT, { detail: { sessionId: msg.sessionId } }));
          }
          if (typeof msg.sessionId === 'string' && msg.sessionId === activeViewSessionIdRef.current) {
            // A new run counts `seq` from 1 again. The cursor left over from the
            // previous turn would make the replay skip this run's opening events.
            lastSeqRef.current.set(msg.sessionId, 0);
            lastRunIdRef.current.delete(msg.sessionId);
            completedRunSessionsRef.current.delete(msg.sessionId);
            const staleBuf = streamBuffersRef.current.get(msg.sessionId);
            if (staleBuf) {
              if (staleBuf.timer !== null) clearTimeout(staleBuf.timer);
              streamBuffersRef.current.delete(msg.sessionId);
            }
            const startedContent = typeof msg.content === 'string' ? msg.content : '';
            if (
              startedContent.trim()
              && !(sessionStore.getMessages?.(msg.sessionId) ?? []).some(
                (row) => row.kind === 'text' && row.role === 'user' && (row.content || '').trim() === startedContent.trim(),
              )
            ) {
              // A `local_` id like the composer's own echo, so the transcript's copy of
              // this message retires it (removeOptimisticUserEchoes). Under any other id
              // both stayed: the scheduled message showed twice until a reload.
              sessionStore.appendRealtime(msg.sessionId, {
                id: `local_run_started_${Date.now()}`,
                sessionId: msg.sessionId,
                timestamp: typeof msg.timestamp === 'string' ? msg.timestamp : new Date().toISOString(),
                provider,
                kind: 'text',
                role: 'user',
                content: startedContent,
              } as NormalizedMessage);
            }
            onWebSocketReconnect?.();
          }
          return;

        case 'history_truncated': {
          // An already-sent message was replaced. Every client watching this
          // session drops the superseded turns before the replacement streams
          // in, so a second tab does not end up showing the question twice.
          if (sid && typeof msg.anchorId === 'string') {
            sessionStore.truncateAt(sid, msg.anchorId);
          }
          return;
        }

        case 'chat_subscribed': {
          // Ack for chat.subscribe: authoritative processing state plus any
          // pending tool-permission prompts for the run.
          if (!sid) return;

          if (msg.isProcessing) {
            onSessionProcessing?.(sid);
            // naru (M14): the message the running turn started with. A new
            // session's transcript is empty for its first seconds, so a tab
            // opening it mid-turn drew the turn without it until it ended.
            // Same `local_` id as the run-started echo, retired by the transcript.
            const prompt = msg.runPrompt as { content?: unknown; timestamp?: unknown } | null | undefined;
            const promptText = typeof prompt?.content === 'string' ? prompt.content : '';
            if (
              promptText.trim()
              && !(sessionStore.getMessages?.(sid) ?? []).some(
                (row) => row.kind === 'text' && row.role === 'user' && (row.content || '').trim() === promptText.trim(),
              )
            ) {
              sessionStore.appendRealtime(sid, {
                id: `local_run_started_${Date.now()}`,
                sessionId: sid,
                timestamp: typeof prompt?.timestamp === 'string' ? prompt.timestamp : new Date().toISOString(),
                provider,
                kind: 'text',
                role: 'user',
                content: promptText,
              } as NormalizedMessage);
            }
          } else {
            // Idle ack: ignore it if a newer request started after the
            // subscribe was sent — the ack describes the older state.
            onSessionIdle?.(sid, {
              ifStartedBefore: statusCheckSentAtRef.current.get(sid),
            });
          }

          const isViewedSession = sid === activeViewSessionId;
          if (isViewedSession && Array.isArray(msg.pendingPermissions)) {
            const nextPendingPermissionRequests = msg.pendingPermissions as PendingPermissionRequest[];
            const hadActionablePermissionRequests = hasActionablePermissionRequests(pendingPermissionRequestsRef.current);
            const hasPendingActionablePermissionRequests = hasActionablePermissionRequests(nextPendingPermissionRequests);

            pendingPermissionRequestsRef.current = nextPendingPermissionRequests;
            setPendingPermissionRequests(nextPendingPermissionRequests);

            if (hasPendingActionablePermissionRequests && !hadActionablePermissionRequests) {
              void playNotificationSound();
            }
          }
          return;
        }

        case 'protocol_error': {
          console.error('[Chat] Protocol error:', msg.code, msg.error);
          // Upstream #1657: the ✕ on a task whose end never reached this client
          // (its process went away, say): settle its card and chip instead of
          // reporting a failure the user can do nothing about.
          if (sid && msg.code === 'NO_SUCH_TASK' && typeof msg.taskId === 'string') {
            const rows = normalizedToChatMessages(sessionStore.getMessages(sid))
              .filter((message) => readBackgroundTaskId(message) === msg.taskId);
            // A resumed agent can name the task on more than one running row.
            const launches = listRunningBackgroundLaunches(rows);
            for (const launch of launches) {
              handleEvent({
                kind: 'task_status',
                event: 'updated',
                id: `task_gone_${launch.toolId}`,
                sessionId: sid,
                provider,
                timestamp: new Date().toISOString(),
                taskId: msg.taskId,
                toolUseId: launch.toolId,
                status: 'stopped',
              } as ServerEvent);
            }
            if (launches.length > 0) {
              return;
            }
            // Its end arrived before the refusal: the card has settled already.
            if (rows.some((message) => {
              const status = readBackgroundTaskStatus(message);
              return status !== undefined && status !== 'running';
            })) {
              return;
            }
          }
          // A rejected `chat.steer` (provider can't steer, or the process is
          // winding down; or a `chat.steer`/abort race) is not a failed run —
          // the turn it tried to fold into is still going. The composer
          // silently re-queues the text instead, so this must not surface an
          // error row or idle the session. But the same two codes also cover
          // an ordinary `chat.send`/`chat.edit-send` refused because a run was
          // already active (second tab, stale idle state, or a `chat.send`
          // that lost a race with an outstanding `chat.steer` awaiting its
          // `chat_steered` ack) — that one is a real failure and must fall
          // through to the normal handling below, not be silently dropped.
          // The server tags every such error with the inbound frame that
          // triggered it (`requestType`, see chat-websocket.service.ts's
          // `sendProtocolError`), so that — not merely "a steer happens to be
          // pending" — is what decides which case this is. A server that
          // sends no `requestType` (older build) is treated as ordinary.
          // `onSteerRejected` also reports whether it actually consumed a
          // pending steer for this session; both checks must agree.
          // A rejected `chat.steer` (provider can't steer, process winding down,
          // or a `chat.steer`/turn-end race) is never a failed run — even when
          // an interleaved `complete` already cleared `pendingSteerRef`, it
          // must not surface a red RUN_IN_PROGRESS row or idle an active turn.
          if (
            sid &&
            msg.requestType === 'chat.steer' &&
            (msg.code === 'STEER_UNSUPPORTED' || msg.code === 'RUN_IN_PROGRESS')
          ) {
            onSteerRejected?.(sid, msg.code as string);
            return;
          }
          if (sid) {
            // Surface the failure in the conversation and stop the spinner —
            // the run never started (or was rejected), so no `complete` follows.
            // A refused stop request is not about the run: the task had
            // already settled, and idling here would drop a response in
            // flight on that session.
            // A failed stop (upstream #1762) is not about the run either.
            if (msg.code !== 'NO_SUCH_TASK' && msg.code !== 'TASK_ID_REQUIRED' && msg.code !== 'TASK_STOP_FAILED') {
              onSessionIdle?.(sid);
            }
            sessionStore.appendRealtime(sid, {
              id: `protocol_error_${Date.now()}`,
              sessionId: sid,
              timestamp: new Date().toISOString(),
              provider,
              kind: 'error',
              content: String(msg.error || 'Request failed'),
            } as NormalizedMessage);
          }
          return;
        }

        case 'chat_steered': {
          // Ack for chat.steer: either folded into the running turn, or (no
          // turn to fold into) the server fell back to an ordinary run
          // (`fallback: true`, no uuid). Neither is a transcript row on its
          // own — the server's separate `text` echo (steered:true for a real
          // fold, steered:false for the fallback's own run) is what renders
          // the bubble in both cases.
          if (sid) {
            onSteerAcked?.(sid, msg.uuid as string | undefined, msg.fallback === true);
          }
          return;
        }

        // Sidebar/global events — owned by useProjectsState.
        case 'session_upserted':
        case 'session_flow':
        case 'loading_progress':
          return;

        // naru: work cards (kanban boardStore) and spoken answers (voice-reply
        // speechStore) carry a sessionId but are not transcript rows. Stored
        // as messages they have no id, and the merge then threw on every
        // update of a session with history, freezing its live view.
        case 'card_updated':
        case 'speech_ready':
        case 'speech_failed':
          return;

        // naru (M14, specs/same-state.md §4.3): a background task or monitor
        // reported and Claude is working on it in the held process. Busy
        // again until this turn's own `complete` — not a transcript row.
        // naru (M14): Claude read a steered message — kept as a row so the
        // bubble's "읽기 전" note drops (useChatMessages folds it).
        case 'steer_read':
          if (sid) sessionStore.appendRealtime(sid, msg as unknown as NormalizedMessage);
          return;

        case 'turn_resumed':
          if (sid) {
            // Kept as a row: it splits the turns, like the transcript's own copy on reload.
            sessionStore.appendRealtime(sid, msg as unknown as NormalizedMessage);
            onSessionProcessing?.(sid);
          }
          return;

        default:
          break;
      }

      /* -------------------------------------------------------------- */
      /*  Provider NormalizedMessage handling                            */
      /* -------------------------------------------------------------- */

      // --- Streaming: buffer per session so background chunks never explode into rows ---
      if (msg.kind === 'stream_delta') {
        const text = (msg.content as string) || '';
        if (!text || !sid) return;
        recordTokenActivity(sid, estimateTokensFromText(text));
        const msgProvider = ((typeof msg.provider === 'string' && msg.provider) || provider) as LLMProvider;
        const msgId = typeof msg.id === 'string' && msg.id ? msg.id : undefined;
        const msgTimestamp = typeof msg.timestamp === 'string' && msg.timestamp ? msg.timestamp : undefined;
        let buf = streamBuffersRef.current.get(sid);
        if (!buf) {
          buf = { text: '', timer: null, finalId: msgId, provider: msgProvider, timestamp: msgTimestamp };
          streamBuffersRef.current.set(sid, buf);
        } else {
          if (msgId && !buf.finalId) {
            buf.finalId = msgId;
          }
          if (msgTimestamp && !buf.timestamp) {
            buf.timestamp = msgTimestamp;
          }
          buf.provider = msgProvider;
        }
        buf.text += text;
        if (sid === activeViewSessionId) {
          accumulatedStreamRef.current = buf.text;
        }
        if (buf.timer === null) {
          buf.timer = window.setTimeout(() => {
            const current = streamBuffersRef.current.get(sid);
            if (!current) return;
            current.timer = null;
            if (sid === activeViewSessionIdRef.current) {
              streamTimerRef.current = null;
            }
            if (current.text) {
              if (current.timestamp) {
                sessionStore.updateStreaming(sid, current.text, current.provider, current.timestamp);
              } else {
                sessionStore.updateStreaming(sid, current.text, current.provider);
              }
            }
          }, 100);
          if (sid === activeViewSessionId) {
            streamTimerRef.current = buf.timer;
          }
        }
        return;
      }

      if (msg.kind === 'stream_end') {
        if (sid) {
          const explicitId = typeof msg.id === 'string' && msg.id && !msg.id.startsWith('stream_end_')
            ? msg.id
            : undefined;
          flushStreamBuffer(sid, true, explicitId);
        }
        return;
      }

      // If a provider starts a tool call (or sends a standalone message) while
      // narration text was still streaming in, seal the narration bubble first
      // so the text before the tool and the text after it stay separate rows.
      if (sid && msg.kind === 'tool_use' && streamBuffersRef.current.has(sid)) {
        flushStreamBuffer(sid, true);
      }

      // --- All other messages: route to store ---
      const shouldPersist =
        msg.kind !== 'complete'
        && msg.kind !== 'status'
        && msg.kind !== 'permission_request'
        && msg.kind !== 'permission_resolved'
        && msg.kind !== 'permission_cancelled';

      if (sid && shouldPersist) {
        if (msg.kind === 'thinking' && typeof msg.content === 'string' && msg.content) {
          recordTokenActivity(sid, estimateTokensFromText(msg.content));
        } else if (msg.kind === 'tool_use' || msg.kind === 'tool_result') {
          recordTokenActivity(sid, 12);
        }
        sessionStore.appendRealtime(sid, msg as unknown as NormalizedMessage);
      }

      // --- UI side effects for specific kinds ---
      switch (msg.kind) {
        case 'complete': {
          resetTurnVelocity(sid);
          // The turn any outstanding `chat.steer` for this session was
          // pushed at is over now, one way or another — drop it so a late
          // ack/rejection can never re-queue stale text against whatever
          // turn comes next.
          if (sid) {
            onSteerSettled?.(sid);
            // naru (M14): the turn is over, so no steered message is still waiting to be read.
            sessionStore.appendRealtime(sid, {
              id: `steer_read_all_${Date.now()}`,
              sessionId: sid,
              timestamp: new Date().toISOString(),
              provider,
              kind: 'steer_read',
              all: true,
            } as unknown as NormalizedMessage);
          }

          // Flush any remaining streaming state for this session only
          if (sid) {
            flushStreamBuffer(sid, true);
            completedRunSessionsRef.current.add(sid);
            if (!(msg.aborted && msg.replaced)) {
              sessionStore.markTurnCompleted?.(sid);
            }
          }

          // `complete` is the unified terminal event — every provider run ends
          // with exactly one, regardless of success, failure, or abort. The
          // indicator derives from the processing map, so the entry changes
          // immediately and atomically: a turn that ended with tasks still
          // running leaves the session as background work — the CLI is held
          // open for them — and any other leaves it idle. An abort releases
          // the CLI and takes that work down with it — UNLESS this abort's
          // `complete` is standing in for a run that `chat.send
          // {options.interrupt:true}` replaced (`msg.replaced`): the
          // replacement run's own turn is already under way server-side, so
          // idling here would flash Send/no-activity for the whole
          // replacement turn. Leave the session's processing state alone and
          // let the replacement run's own `complete` settle it.
          if (sid && msg.aborted && msg.replaced) {
            // No-op: the replacement run keeps the session processing.
          } else if (sid && !msg.aborted) {
            reportRemainingBackgroundWork(sid);
          } else {
            onSessionIdle?.(sid);
          }
          if (sid === activeViewSessionId) {
            pendingPermissionRequestsRef.current = [];
            setPendingPermissionRequests([]);
          }

          if (msg.aborted) {
            // Abort was requested — the complete event confirms it. No
            // further UI action is needed beyond clearing the entry above.
            break;
          }

          // Celebrate only successful runs (failed runs end with success: false).
          if (msg.success !== false) {
            showCompletionTitleIndicator();
            void playChatCompletionSound();
          }

          // The session id is stable for the whole conversation (allocated
          // before the first send), so the only follow-up is syncing the
          // viewed conversation with the now-persisted transcript.
          if (sid && sid === activeViewSessionId) {
            const existingRetry = settledRefreshTimersRef.current.get(sid);
            if (existingRetry !== undefined) {
              clearTimeout(existingRetry);
              settledRefreshTimersRef.current.delete(sid);
            }
            // Providers like agy can take 1-2s to flush `transcript_full.jsonl`
            // after `complete`, so retry in progressive steps until settled live
            // rows retire (docs/specs/gemini-duplicate-fix.md S3).
            const SETTLED_RETRY_DELAYS_MS = [600, 1500, 3000];
            const scheduleSettledRetry = (attempt: number) => {
              if (
                attempt >= SETTLED_RETRY_DELAYS_MS.length
                || sid !== activeViewSessionIdRef.current
                || !isActiveRef.current
                || !sessionStore.hasSettledRealtime?.(sid)
              ) {
                return;
              }
              const retryTimer = window.setTimeout(() => {
                settledRefreshTimersRef.current.delete(sid);
                if (
                  sid !== activeViewSessionIdRef.current
                  || !isActiveRef.current
                  || !sessionStore.hasSettledRealtime?.(sid)
                ) {
                  return;
                }
                void requestLatestMessages(sid, isActiveRef.current).finally(() => {
                  scheduleSettledRetry(attempt + 1);
                });
              }, SETTLED_RETRY_DELAYS_MS[attempt]);
              settledRefreshTimersRef.current.set(sid, retryTimer);
            };
            void requestLatestMessages(sid, isActiveRef.current).finally(() => {
              scheduleSettledRetry(0);
            });
          }

          break;
        }

        // 'error' is an informational message row, not a terminal event —
        // providers emit it for mid-run stderr output too. Run teardown is
        // always signalled by the unified 'complete' that follows.

        case 'permission_request': {
          if (!msg.requestId) break;
          if (isActionablePermissionRequest({ toolName: msg.toolName })) {
            void playNotificationSound();
          }

          if (sid === activeViewSessionId) {
            const previousPendingPermissionRequests = pendingPermissionRequestsRef.current;
            if (!previousPendingPermissionRequests.some((request) => request.requestId === msg.requestId)) {
              const nextPendingPermissionRequests = [...previousPendingPermissionRequests, {
                requestId: msg.requestId as string,
                toolName: (msg.toolName as string) || 'UnknownTool',
                provider: msg.provider as PendingPermissionRequest['provider'],
                input: msg.input,
                context: msg.context,
                sessionId: sid || null,
                receivedAt: new Date(),
              }];

              pendingPermissionRequestsRef.current = nextPendingPermissionRequests;
              setPendingPermissionRequests(nextPendingPermissionRequests);
            }
          }
          if (sid) {
            onSessionProcessing?.(sid);
          }
          break;
        }

        // `permission_resolved` arrives when any client answers the prompt: it
        // retracts a replayed `permission_request` after a mid-run refresh and
        // clears the prompt in other tabs watching the same run.
        case 'permission_resolved':
        case 'permission_cancelled': {
          if (msg.requestId && sid === activeViewSessionId) {
            const nextPendingPermissionRequests = pendingPermissionRequestsRef.current.filter(
              (request: PendingPermissionRequest) => request.requestId !== msg.requestId,
            );

            pendingPermissionRequestsRef.current = nextPendingPermissionRequests;
            setPendingPermissionRequests(nextPendingPermissionRequests);
          }
          break;
        }

        case 'status': {
          if (msg.text === 'token_budget' && msg.tokenBudget) {
            const budgetObj = msg.tokenBudget as Record<string, unknown>;
            const usedVal = Number(budgetObj.used);
            if (Number.isFinite(usedVal) && usedVal > 0) {
              recordTokenBudget(sid, usedVal);
            }
            // The counter shows the viewed session's context; budgets from
            // other concurrently running sessions must not overwrite it.
            if (sid === activeViewSessionId) {
              setTokenBudget(budgetObj);
            }
          } else if (msg.text === 'prompt_suggestion' && typeof msg.promptSuggestion === 'string' && sid) {
            onPromptSuggestion?.(sid, msg.promptSuggestion);
          } else if (msg.text && sid) {
            onSessionProcessing?.(sid, {
              statusText: msg.text as string,
              canInterrupt: msg.canInterrupt !== false,
            });
          }
          break;
        }

        case 'task_status': {
          // A task's notification, or the patch that killed it, can leave a
          // session that was only doing background work with nothing left
          // to do. A turn in flight is left alone: its `complete` reports.
          if (
            sid
            && (msg.event === 'notification' || msg.event === 'updated')
            && getSessionActivity?.(sid)?.background
          ) {
            reportRemainingBackgroundWork(sid);
          }
          // The notification carries only a summary; the task's actual result
          // is folded onto its card by the history reader, so a card that
          // just settled live shows it only after a sync — the same sync a
          // turn's `complete` triggers. Without it the result waited for a
          // manual reload.
          if (sid && sid === activeViewSessionId && msg.event === 'notification') {
            void requestLatestMessages(sid, isActiveRef.current);
          }
          break;
        }

        // text, tool_use, tool_result, thinking, task_notification
        // → already routed to store above, no UI side effects needed
        default:
          break;
      }
    };

    return subscribe(handleEvent);
  }, [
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
    onSteerAcked,
    onSteerRejected,
    onSteerSettled,
    getSessionActivity,
    onWebSocketReconnect,
    requestLatestMessages,
    sessionStore,
  ]);
}
