/**
 * Session-keyed message store.
 *
 * Holds per-session state in a Map keyed by sessionId.
 * Session switch = change activeSessionId pointer. No clearing. Old data stays.
 * WebSocket handler = store.appendRealtime(msg.sessionId, msg). One line.
 * No localStorage for messages. Backend JSONL is the source of truth.
 */

import { useCallback, useMemo, useRef, useState } from 'react';

import { api } from '@/shared/api';
import type { LLMProvider, NormalizedMessage } from '@/shared/types';
import { removeOptimisticUserEchoes } from '@/modules/chat/utils/sessionMessageReconciliation';
import {
  hasReachedCachedTailTimeBoundary,
  mergeLatestServerPage,
  mergeOlderServerPage,
  planLatestPageBridge,
  resolveLatestPagePagination,
  SESSION_MESSAGES_PAGE_SIZE,
} from '@/modules/chat/utils/sessionMessagePagination';
import type { SessionMessagesRequestOptions } from '@/modules/chat/utils/sessionMessagePagination';

// ─── NormalizedMessage (mirrors server/adapters/types.js) ────────────────────


// ─── Per-session slot ────────────────────────────────────────────────────────

export type SessionStatus = 'idle' | 'loading' | 'streaming' | 'error';

export type SessionSlot = {
  serverMessages: NormalizedMessage[];
  realtimeMessages: NormalizedMessage[];
  merged: NormalizedMessage[];
  /** @internal Cache-invalidation refs for computeMerged */
  _lastServerRef: NormalizedMessage[];
  _lastRealtimeRef: NormalizedMessage[];
  /**
   * @internal Serializes history reads for this session so an older-page
   * request calculates its offset after any latest-page refresh completes.
   */
  _historyMutationQueue: Promise<void>;
  /**
   * @internal IDs of realtime rows captured when a turn's `complete` arrives.
   * Once a subsequent history fetch confirms the server persisted that turn's
   * final output, every remaining live row in this set is retired together so
   * provider-side ID/argument/thought format differences cannot leave duplicate
   * bubbles behind.
   */
  settledRealtimeIds: Set<string>;
  status: SessionStatus;
  fetchedAt: number;
  total: number;
  hasMore: boolean;
  offset: number;
  tokenUsage: unknown;
};

const EMPTY: NormalizedMessage[] = [];
const SESSION_HISTORY_REQUEST_TIMEOUT_MS = 30_000;

function createEmptySlot(): SessionSlot {
  return {
    serverMessages: EMPTY,
    realtimeMessages: EMPTY,
    merged: EMPTY,
    _lastServerRef: EMPTY,
    _lastRealtimeRef: EMPTY,
    status: 'idle',
    fetchedAt: 0,
    total: 0,
    hasMore: false,
    offset: 0,
    // `undefined` means "no page has reported usage for this session yet", and
    // every consumer distinguishes that from a reported `null`. Initialising it
    // to `null` made the two indistinguishable, so a provider whose history
    // payload carries no usage looked like one reporting zero — and every
    // history refresh overwrote the value fetched from the token-usage
    // endpoint with it.
    tokenUsage: undefined,
    _historyMutationQueue: Promise.resolve(),
    settledRealtimeIds: new Set<string>(),
  };
}

type SessionHistoryPage = {
  messages: NormalizedMessage[];
  total: number;
  hasMore: boolean;
  tokenUsage?: unknown;
};

function enqueueHistoryMutation<T>(
  slot: SessionSlot,
  operation: () => Promise<T>,
): Promise<T> {
  const result = slot._historyMutationQueue.then(operation);
  slot._historyMutationQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

async function requestSessionHistoryPage(
  sessionId: string,
  options: SessionMessagesRequestOptions,
): Promise<SessionHistoryPage> {
  const response = await api.providers.sessionMessages(sessionId, options, {
    signal: AbortSignal.timeout(SESSION_HISTORY_REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);

  const body = await response.json();
  const data = body?.data ?? body;
  const messages: NormalizedMessage[] = Array.isArray(data.messages) ? data.messages : [];

  return {
    messages,
    total: typeof data.total === 'number' ? data.total : messages.length,
    hasMore: Boolean(data.hasMore),
    ...(
      data && typeof data === 'object' && 'tokenUsage' in data
        ? { tokenUsage: data.tokenUsage }
        : {}
    ),
  };
}

/**
 * Compute merged messages: server + realtime, deduped by id and adjacent
 * assistant echo (same trimmed text), so finalized stream rows do not stack
 * on top of the persisted copy before realtime is cleared.
 */
function readMessageTime(m: NormalizedMessage): number | null {
  const time = Date.parse(m.timestamp);
  return Number.isFinite(time) ? time : null;
}

function compareMessagesChronologically(a: NormalizedMessage, b: NormalizedMessage): number {
  const timeA = readMessageTime(a) ?? 0;
  const timeB = readMessageTime(b) ?? 0;
  if (timeA !== timeB) {
    return timeA - timeB;
  }
  return 0;
}

/**
 * The time a row sorts by, which is its own except for one case.
 *
 * The optimistic echo of an edited message is the row whose clock cannot be
 * trusted against the rows around it. Providers that rewind by branching —
 * Codex has no way to resume a transcript partway, so an edit copies the kept
 * history into a new one — write the copy with the timestamps of the copy. So
 * every turn that survived the cut comes back from the next refresh stamped a
 * moment *after* the replacement was typed, and the message the user just sent
 * jumps to the top of the conversation.
 *
 * A replacement is by definition the newest thing in the conversation, so it
 * is sorted as such instead of by what the clock said when it was typed.
 */
function readSortTime(message: NormalizedMessage, replacementFloor: number): number {
  const time = readMessageTime(message) ?? 0;
  return message.replacesAnchorId ? Math.max(time, replacementFloor) : time;
}

type ServerTurnLookup = {
  serverHasUserMessage: boolean;
  sortedMerged: NormalizedMessage[];
  turnRanges: Array<{ start: number; end: number }>;
};

function buildServerTurnLookup(
  serverMessages: NormalizedMessage[],
  reconciledRealtimeMessages: NormalizedMessage[],
): ServerTurnLookup {
  const turnRanges: Array<{ start: number; end: number }> = [];
  for (let index = 0; index < serverMessages.length; index++) {
    const message = serverMessages[index];
    if (message.kind === 'text' && message.role === 'user') {
      if (turnRanges.length > 0) {
        turnRanges[turnRanges.length - 1].end = index;
      }
      turnRanges.push({ start: index, end: serverMessages.length });
    }
  }
  const serverHasUserMessage = turnRanges.length > 0;
  const sortedMerged = serverHasUserMessage
    ? [...serverMessages, ...reconciledRealtimeMessages].sort(compareMessagesChronologically)
    : EMPTY;

  return { serverHasUserMessage, sortedMerged, turnRanges };
}

/**
 * Count how many user turns precede `message` in a chronologically merged view
 * of server + realtime rows. Used to match a realtime row to the correct turn
 * on disk when several turns share identical assistant text.
 */
function getUserTurnOrdinalBefore(
  message: NormalizedMessage,
  sortedMerged: NormalizedMessage[],
): number {
  const messageTime = readMessageTime(message);
  let userCount = 0;

  for (const candidate of sortedMerged) {
    if (candidate.id === message.id) {
      break;
    }

    const candidateTime = readMessageTime(candidate);
    if (
      messageTime !== null
      && candidateTime !== null
      && candidateTime > messageTime
    ) {
      break;
    }

    if (candidate.kind === 'text' && candidate.role === 'user') {
      userCount++;
    }
  }

  return Math.max(0, userCount - 1);
}

function getServerTurnMessagesForRealtime(
  message: NormalizedMessage,
  serverMessages: NormalizedMessage[],
  lookup: ServerTurnLookup,
): NormalizedMessage[] {
  // When a single turn exceeds the fetched tail page (e.g. > 20 rows), the
  // turn's USER_INPUT sits above the loaded window so serverMessages has no
  // user row at all. Treat the loaded tail window itself as the active turn's
  // server rows instead of returning [] and leaving every live row duplicated.
  if (!lookup.serverHasUserMessage) {
    return serverMessages;
  }

  const turnOrdinal = getUserTurnOrdinalBefore(message, lookup.sortedMerged);
  const turnRange = lookup.turnRanges[turnOrdinal];
  if (!turnRange) {
    return [];
  }

  return serverMessages.slice(turnRange.start + 1, turnRange.end);
}

function normalizeCompareText(value: string | undefined): string {
  return (value || '').replace(/\r\n?/g, '\n').trim();
}

function normalizeThoughtCompareText(value: string | undefined): string {
  return (value || '').replace(/\s+/g, ' ').trim();
}

function stableSerializeToolInput(value: unknown, seen = new WeakSet<object>()): string {
  if (value === null || value === undefined) {
    return '';
  }
  if (typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (seen.has(value)) {
    return '"[Circular]"';
  }
  seen.add(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableSerializeToolInput(item, seen)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const entries = Object.keys(record)
    .sort()
    .filter((key) => record[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${stableSerializeToolInput(record[key], seen)}`);
  return `{${entries.join(',')}}`;
}

function claimEchoedAssistantTextInSameTurnOnServer(
  message: NormalizedMessage,
  serverMessages: NormalizedMessage[],
  lookup: ServerTurnLookup,
  claimedServerAssistantRowIds: Set<string>,
): boolean {
  const assistantText = normalizeCompareText(message.content);
  if (!assistantText) {
    return false;
  }

  const matched = getServerTurnMessagesForRealtime(message, serverMessages, lookup)
    .find((serverMessage) =>
      serverMessage.kind === 'text'
      && serverMessage.role === 'assistant'
      && !claimedServerAssistantRowIds.has(serverMessage.id)
      && normalizeCompareText(serverMessage.content) === assistantText,
    );
  if (!matched) {
    return false;
  }
  claimedServerAssistantRowIds.add(matched.id);
  return true;
}

function claimEchoedThinkingInSameTurnOnServer(
  message: NormalizedMessage,
  serverMessages: NormalizedMessage[],
  lookup: ServerTurnLookup,
  claimedServerThinkingRowIds: Set<string>,
): boolean {
  const thoughtText = normalizeThoughtCompareText(message.content);
  if (!thoughtText) {
    return false;
  }

  const matched = getServerTurnMessagesForRealtime(message, serverMessages, lookup)
    .find((serverMessage) => {
      if (serverMessage.kind !== 'thinking' || claimedServerThinkingRowIds.has(serverMessage.id)) {
        return false;
      }
      const serverThought = normalizeThoughtCompareText(serverMessage.content);
      return (
        serverThought === thoughtText
        || (
          serverThought.length > 0
          && (serverThought.includes(thoughtText) || thoughtText.includes(serverThought))
        )
      );
    });
  if (!matched) {
    return false;
  }
  claimedServerThinkingRowIds.add(matched.id);
  return true;
}

/**
 * After `finalizeStreaming`, the client holds a synthetic assistant `text` row
 * while the sessions API soon returns the same reply with a different id.
 * Those sit back-to-back in merged order and look like duplicate bubbles until
 * A persisted-tail refresh reconciles realtime. Collapse same-text assistant rows and
 * stream_placeholder → text when content matches.
 */
function getImagePathSignature(images: NormalizedMessage['images']): string {
  if (!Array.isArray(images) || images.length === 0) {
    return '';
  }
  return images
    .map((img) => (typeof img?.path === 'string' ? img.path : ''))
    .filter(Boolean)
    .join('\0');
}

function isAssistantImagesEchoedOnServer(
  message: NormalizedMessage,
  serverMessages: NormalizedMessage[],
): boolean {
  const sig = getImagePathSignature(message.images);
  if (!sig) {
    return false;
  }
  const paths = sig.split('\0');
  const serverImagePaths = new Set<string>();
  for (const serverMessage of serverMessages) {
    if (serverMessage.kind === 'text' && serverMessage.role === 'assistant' && Array.isArray(serverMessage.images)) {
      for (const img of serverMessage.images) {
        if (typeof img?.path === 'string' && img.path) {
          serverImagePaths.add(img.path);
        }
      }
    }
  }
  return paths.every((p) => serverImagePaths.has(p));
}

function dedupeAdjacentAssistantEchoes(merged: NormalizedMessage[]): NormalizedMessage[] {
  const out: NormalizedMessage[] = [];
  for (const m of merged) {
    const prev = out[out.length - 1];
    if (prev) {
      if (prev.kind === 'stream_delta' && m.kind === 'text' && m.role === 'assistant') {
        const ps = (prev.content || '').trim();
        const ms = (m.content || '').trim();
        if (ps.length > 0 && ps === ms) {
          out[out.length - 1] = m;
          continue;
        }
      }
      if (
        prev.kind === 'text'
        && m.kind === 'text'
        && prev.role === 'assistant'
        && m.role === 'assistant'
      ) {
        const ms = (m.content || '').trim();
        const ps = (prev.content || '').trim();
        if (ms.length > 0 && ms === ps) {
          continue;
        }
        if (ms.length === 0 && ps.length === 0) {
          const prevSig = getImagePathSignature(prev.images);
          if (prevSig && prevSig === getImagePathSignature(m.images)) {
            continue;
          }
        }
      }
    }
    out.push(m);
  }
  return out;
}

/**
 * After a server refresh, drop only the realtime rows the persisted transcript
 * already owns. Anything not yet on disk (common right after `complete`, while
 * JSONL indexing lags) stays in `realtimeMessages` so the chat pane never
 * flashes the empty "Continue your conversation" state.
 */
function pruneRealtimeSupersededByServer(
  serverMessages: NormalizedMessage[],
  realtimeMessages: NormalizedMessage[],
): NormalizedMessage[] {
  if (realtimeMessages.length === 0 || serverMessages.length === 0) {
    return realtimeMessages;
  }

  const serverIds = new Set(serverMessages.map((message) => message.id));
  const serverToolIds = new Set(
    serverMessages
      .filter((message) => message.kind === 'tool_use' && typeof message.toolId === 'string' && message.toolId)
      .map((message) => message.toolId as string),
  );
  const reconciledRealtimeMessages = removeOptimisticUserEchoes(serverMessages, realtimeMessages);
  const turnLookup = buildServerTurnLookup(serverMessages, reconciledRealtimeMessages);

  // First pass: resolve which realtime tool calls are already persisted on the
  // server (by exact toolId, or by 1:1 toolName+toolInput match within the same
  // turn for providers whose live ACP call ids differ from transcript ids).
  const supersededToolIds = new Set<string>();
  const claimedServerToolRowIds = new Set<string>();
  const claimedServerAssistantRowIds = new Set<string>();
  const claimedServerThinkingRowIds = new Set<string>();
  for (const message of reconciledRealtimeMessages) {
    if (message.kind !== 'tool_use' || !message.toolId) {
      continue;
    }
    if (serverIds.has(message.id) || serverToolIds.has(message.toolId)) {
      supersededToolIds.add(message.toolId);
      continue;
    }
    const serializedInput = stableSerializeToolInput(message.toolInput);
    const serverTurn = getServerTurnMessagesForRealtime(message, serverMessages, turnLookup);
    const matchedServerTool = serverTurn.find((serverMessage) =>
      serverMessage.kind === 'tool_use'
      && !claimedServerToolRowIds.has(serverMessage.id)
      && serverMessage.toolName === message.toolName
      && stableSerializeToolInput(serverMessage.toolInput) === serializedInput,
    );
    if (matchedServerTool) {
      claimedServerToolRowIds.add(matchedServerTool.id);
      supersededToolIds.add(message.toolId);
    }
  }

  return reconciledRealtimeMessages.filter((message) => {
    if (serverIds.has(message.id)) {
      return false;
    }

    if (message.kind === 'stream_delta' || message.id === `__streaming_${message.sessionId}`) {
      if (claimEchoedAssistantTextInSameTurnOnServer(message, serverMessages, turnLookup, claimedServerAssistantRowIds)) {
        return false;
      }
      return true;
    }

    if (message.kind === 'text' && message.role === 'assistant') {
      // Live compaction rows (e.g. Gemini `acp_*_compact` running/done or Codex
      // `itemId_compact`) may carry a different id from the persisted transcript
      // row. Once the server has a `done` compaction near the same timestamp,
      // retire the live copy so refresh never shows two dividers.
      if (message.compact) {
        const liveTime = readMessageTime(message);
        const matchedServerCompaction = serverMessages.some((serverMessage) => {
          if (!serverMessage.compact || serverMessage.compact.phase !== 'done') {
            return false;
          }
          const serverTime = readMessageTime(serverMessage);
          if (liveTime === null || serverTime === null) {
            return true;
          }
          return Math.abs(serverTime - liveTime) <= 2 * 60 * 1000;
        });
        if (matchedServerCompaction) {
          return false;
        }
      }
      if (claimEchoedAssistantTextInSameTurnOnServer(message, serverMessages, turnLookup, claimedServerAssistantRowIds)) {
        return false;
      }
      if (!(message.content || '').trim() && isAssistantImagesEchoedOnServer(message, serverMessages)) {
        return false;
      }
      return true;
    }

    if (message.kind === 'thinking') {
      if (claimEchoedThinkingInSameTurnOnServer(message, serverMessages, turnLookup, claimedServerThinkingRowIds)) {
        return false;
      }
      return true;
    }

    if (message.kind === 'text' && message.role === 'user') {
      return true;
    }

    if (message.kind === 'tool_use' && message.toolId) {
      if (supersededToolIds.has(message.toolId)) {
        return false;
      }
    }

    if (message.kind === 'tool_result' && message.toolId) {
      if (supersededToolIds.has(message.toolId) || serverToolIds.has(message.toolId)) {
        return false;
      }
    }

    return true;
  });
}

/**
 * Reconciles `slot.realtimeMessages` against the latest `slot.serverMessages`.
 *
 * First runs per-row pruning; then, if a completed turn's realtime rows were
 * marked (`slot.settledRealtimeIds`) and the fetched server transcript already
 * owns that turn's final output, retires every remaining row from that settled
 * turn in one pass. Rows from a newer turn started after `complete` are not in
 * `settledRealtimeIds` and stay untouched.
 */
function reconcileSlotRealtimeWithServer(slot: SessionSlot): NormalizedMessage[] {
  const before = slot.realtimeMessages;
  const remaining = pruneRealtimeSupersededByServer(slot.serverMessages, before);

  if (slot.settledRealtimeIds.size === 0) {
    return remaining;
  }

  const settledBefore = before.filter((message) => Boolean(message.id && slot.settledRealtimeIds.has(message.id)));
  if (settledBefore.length === 0) {
    slot.settledRealtimeIds.clear();
    return remaining;
  }

  const remainingIds = new Set(remaining.map((message) => message.id));
  const serverHasUserMessage = slot.serverMessages.some(
    (message) => message.kind === 'text' && message.role === 'user',
  );
  const userTrimmedByPagination = slot.hasMore && !serverHasUserMessage;
  const unmatchedSettledLocalUsers = remaining.filter(
    (message) =>
      Boolean(message.id && slot.settledRealtimeIds.has(message.id))
      && message.kind === 'text'
      && message.role === 'user'
      && typeof message.id === 'string'
      && message.id.startsWith('local_'),
  );
  // Codex runs `/compact` over a dedicated RPC (`thread/compact/start`) without
  // writing a `UserMessage` to the rollout file. Once the server transcript
  // owns a persisted compaction row for this settled turn, retire the local
  // `/compact` echo alongside the live compaction rows so live and reloaded
  // views stay identical.
  const settledHadCompaction = settledBefore.some((message) => Boolean(message.compact));
  const onlyUnmatchedCompactCommand =
    settledHadCompaction
    && unmatchedSettledLocalUsers.length > 0
    && unmatchedSettledLocalUsers.every((message) => /^\/compact(?:\s|$)/i.test(normalizeCompareText(message.content)));
  const hasUnmatchedSettledLocalUser = unmatchedSettledLocalUsers.length > 0 && !onlyUnmatchedCompactCommand;

  const settledAssistantTexts = settledBefore.filter(
    (message) =>
      (
        (message.kind === 'text' && message.role === 'assistant')
        || message.kind === 'stream_delta'
        || message.id === `__streaming_${message.sessionId}`
      )
      && normalizeCompareText(message.content).length > 0,
  );
  const lastSettledAssistantText = settledAssistantTexts[settledAssistantTexts.length - 1] ?? null;
  const settledOutputs = settledBefore.filter(
    (message) =>
      (message.kind === 'text' && message.role === 'assistant')
      || message.kind === 'stream_delta'
      || message.id === `__streaming_${message.sessionId}`
      || message.kind === 'thinking'
      || message.kind === 'tool_use',
  );
  const prunedSettledOutputCount = settledOutputs.filter(
    (message) => !remainingIds.has(message.id),
  ).length;
  let finalOutputConfirmedOnServer = lastSettledAssistantText
    ? !remainingIds.has(lastSettledAssistantText.id)
    : prunedSettledOutputCount > 0;

  // Fallback for runs whose persisted transcript includes an extra internal
  // user turn (e.g. Gemini quota-limit rotation sending "이어서") or reordered
  // timestamps around a steered prompt, shifting `turnOrdinal` away from the
  // final reply. Guarded by every settled local user echo already being matched
  // on the server (or trimmed by pagination), so an unpersisted second turn
  // with identical reply text can never match an earlier turn.
  if (
    !finalOutputConfirmedOnServer
    && lastSettledAssistantText
    && (!hasUnmatchedSettledLocalUser || userTrimmedByPagination)
  ) {
    const expectedText = normalizeCompareText(lastSettledAssistantText.content);
    let lastServerUserIdx = -1;
    for (let index = slot.serverMessages.length - 1; index >= 0; index -= 1) {
      const candidate = slot.serverMessages[index];
      if (candidate.kind === 'text' && candidate.role === 'user') {
        lastServerUserIdx = index;
        break;
      }
    }
    const tailTurn = lastServerUserIdx >= 0
      ? slot.serverMessages.slice(lastServerUserIdx + 1)
      : slot.serverMessages;
    if (
      tailTurn.some(
        (serverMessage) =>
          serverMessage.kind === 'text'
          && serverMessage.role === 'assistant'
          && normalizeCompareText(serverMessage.content) === expectedText,
      )
    ) {
      finalOutputConfirmedOnServer = true;
    }
  }

  const serverOwnsSettledTurn =
    (!hasUnmatchedSettledLocalUser || userTrimmedByPagination)
    && finalOutputConfirmedOnServer;

  if (serverOwnsSettledTurn) {
    const retiredIds = new Set(slot.settledRealtimeIds);
    slot.settledRealtimeIds.clear();
    return remaining.filter((message) => !message.id || !retiredIds.has(message.id));
  }

  // Keep only IDs that still exist in `remaining` so already-pruned rows do not accumulate.
  for (const id of slot.settledRealtimeIds) {
    if (!remainingIds.has(id)) {
      slot.settledRealtimeIds.delete(id);
    }
  }
  return remaining;
}

function computeMerged(server: NormalizedMessage[], realtime: NormalizedMessage[]): NormalizedMessage[] {
  if (realtime.length === 0) {
    return dedupeAdjacentAssistantEchoes(server);
  }
  if (server.length === 0) {
    return dedupeAdjacentAssistantEchoes(realtime);
  }

  // Drop realtime rows already persisted in `server` using the same content
  // and turn-scoped matching as server-refresh reconciliation. Relying only on
  // `serverIds.has(id)` lets providers whose live IDs differ from transcript
  // IDs (notably Gemini ACP `acp_*`/`call_*` vs `agy_step_*`) duplicate every
  // narration bubble whenever live replay arrives after a history fetch or an
  // older page loads mid-turn, because intervening `thinking`/`tool_use` rows
  // prevent `dedupeAdjacentAssistantEchoes` from collapsing them.
  const extra = pruneRealtimeSupersededByServer(server, realtime);

  if (extra.length === 0) {
    return dedupeAdjacentAssistantEchoes(server);
  }

  // Interleave by timestamp so live rows stay with their turn instead of
  // piling up at the bottom after every refresh. Sorting is stable and the
  // live rows come second, so a replacement that ties with the newest server
  // row still lands after it.
  const newestServerTime = server.reduce(
    (newest, message) => Math.max(newest, readMessageTime(message) ?? 0),
    0,
  );
  return dedupeAdjacentAssistantEchoes(
    [...server, ...extra].sort(
      (a, b) => readSortTime(a, newestServerTime) - readSortTime(b, newestServerTime),
    ),
  );
}

/**
 * Recompute slot.merged only when the input arrays have actually changed
 * (by reference). Returns true if merged was recomputed.
 */
function recomputeMergedIfNeeded(slot: SessionSlot): boolean {
  if (slot.serverMessages === slot._lastServerRef && slot.realtimeMessages === slot._lastRealtimeRef) {
    return false;
  }
  slot._lastServerRef = slot.serverMessages;
  slot._lastRealtimeRef = slot.realtimeMessages;
  slot.merged = computeMerged(slot.serverMessages, slot.realtimeMessages);
  return true;
}

type LatestHistoryRefreshResult = {
  applied: boolean;
  changed: boolean;
  deferred: boolean;
};

type CanRequestHistory = () => boolean;

// Token usage is JSON response data, so compare its serialized value instead
// of treating each freshly parsed response object as a state change.
function hasEquivalentTokenUsage(left: unknown, right: unknown): boolean {
  return Object.is(left, right) || JSON.stringify(left) === JSON.stringify(right);
}

function olderPagePrecedesCachedHistory(
  olderMessages: NormalizedMessage[],
  cachedMessages: NormalizedMessage[],
): boolean {
  const olderNewest = olderMessages[olderMessages.length - 1];
  const cachedOldest = cachedMessages[0];
  if (!olderNewest || !cachedOldest) return true;

  const olderTime = readMessageTime(olderNewest);
  const cachedTime = readMessageTime(cachedOldest);
  return olderTime === null || cachedTime === null || olderTime <= cachedTime;
}

/**
 * Fetches and atomically applies a bounded persisted-tail reconciliation.
 * Every request is finite. Claude/Codex bridge discovery may use more than one
 * bounded chunk because their response `total` omits paginated tool results.
 */
async function refreshLatestSlotFromServer(
  sessionId: string,
  slot: SessionSlot,
  limit: number,
  canRequest: CanRequestHistory = () => true,
): Promise<LatestHistoryRefreshResult> {
  if (!canRequest()) {
    return { applied: false, changed: false, deferred: true };
  }

  const previousServerMessages = slot.serverMessages;
  const previousTotal = slot.total;
  const previousHasMore = slot.hasMore;
  const latestPage = await requestSessionHistoryPage(sessionId, {
    limit,
    offset: 0,
  });

  let nextServerMessages: NormalizedMessage[] | null = null;
  let nextHasMore = previousHasMore;

  // A page with no older rows is the complete authoritative transcript. This
  // also removes cached rows after a provider-side truncation.
  if (!latestPage.hasMore) {
    nextServerMessages = latestPage.messages;
    nextHasMore = false;
  } else if (previousServerMessages.length === 0) {
    nextServerMessages = latestPage.messages;
    nextHasMore = true;
  } else {
    let fetchedWindow = latestPage.messages;
    let oldestFetchedPage = latestPage;
    let bridgeRowsFetched = 0;
    let reachedStartOfHistory = false;
    let mergedPage = mergeLatestServerPage(previousServerMessages, fetchedWindow);

    while (
      mergedPage.overlapLength === 0
      && !hasReachedCachedTailTimeBoundary(previousServerMessages, fetchedWindow)
    ) {
      const bridgeRequest = planLatestPageBridge(
        previousServerMessages,
        latestPage.messages,
        previousTotal,
        latestPage.total,
        bridgeRowsFetched,
      );
      if (!bridgeRequest) break;
      if (!canRequest()) {
        return { applied: false, changed: false, deferred: true };
      }

      const bridgePage = await requestSessionHistoryPage(sessionId, bridgeRequest);
      if (bridgePage.total !== latestPage.total) {
        console.warn(`[SessionStore] History changed while bridging ${sessionId}; retaining cached suffix.`);
        return { applied: false, changed: false, deferred: false };
      }
      if (bridgePage.messages.length === 0) break;

      const bridgeMerge = mergeOlderServerPage(fetchedWindow, bridgePage.messages);
      if (
        bridgeMerge.overlapLength > 0
        || !olderPagePrecedesCachedHistory(bridgePage.messages, fetchedWindow)
      ) {
        console.warn(`[SessionStore] History shifted while bridging ${sessionId}; retaining cached suffix.`);
        return { applied: false, changed: false, deferred: false };
      }

      fetchedWindow = bridgeMerge.messages;
      oldestFetchedPage = bridgePage;
      bridgeRowsFetched += bridgePage.messages.length;
      mergedPage = mergeLatestServerPage(previousServerMessages, fetchedWindow);

      if (!bridgePage.hasMore) {
        reachedStartOfHistory = true;
        break;
      }
    }

    if (reachedStartOfHistory) {
      nextServerMessages = fetchedWindow;
      nextHasMore = false;
    } else if (mergedPage.overlapLength > 0) {
      nextServerMessages = mergedPage.messages;
      nextHasMore = resolveLatestPagePagination(
        previousServerMessages.length,
        nextServerMessages.length,
        previousHasMore,
        oldestFetchedPage.hasMore,
      ).hasMore;
    }
  }

  let changed = false;
  if (
    latestPage.tokenUsage !== undefined
    && !hasEquivalentTokenUsage(latestPage.tokenUsage, slot.tokenUsage)
  ) {
    slot.tokenUsage = latestPage.tokenUsage;
    changed = true;
  }

  if (!nextServerMessages) {
    // When a huge turn (>200 rows) could not bridge back to the old cached
    // suffix, adopt the authoritative latest tail page if completed live rows
    // are still waiting to be retired so the conversation does not stay stuck
    // with duplicated live rows (docs/specs/gemini-duplicate-fix.md S4-4).
    if (slot.settledRealtimeIds.size > 0 && latestPage.messages.length > 0) {
      nextServerMessages = latestPage.messages;
      nextHasMore = latestPage.hasMore;
    } else {
      console.warn(`[SessionStore] Could not bridge latest history for ${sessionId}; retaining cached suffix.`);
      return { applied: false, changed, deferred: false };
    }
  }

  slot.serverMessages = nextServerMessages;
  slot.total = latestPage.total;
  slot.offset = nextServerMessages.length;
  slot.hasMore = nextHasMore;
  slot.fetchedAt = Date.now();
  slot.realtimeMessages = reconcileSlotRealtimeWithServer(slot);
  recomputeMergedIfNeeded(slot);

  return { applied: true, changed: true, deferred: false };
}

// ─── Stale threshold ─────────────────────────────────────────────────────────

const STALE_THRESHOLD_MS = 30_000;

const MAX_REALTIME_MESSAGES = 500;

// ─── Hook ────────────────────────────────────────────────────────────────────

export function useSessionStore() {
  const storeRef = useRef(new Map<string, SessionSlot>());
  const activeSessionIdRef = useRef<string | null>(null);
  // Bump to force re-render — only when the active session's data changes.
  // Session ids are stable for the whole conversation lifetime (the backend
  // allocates them before the first send), so slots are keyed directly with
  // no alias/redirect indirection.
  const [, setTick] = useState(0);
  const notify = useCallback((sessionId: string) => {
    if (sessionId === activeSessionIdRef.current) {
      setTick(n => n + 1);
    }
  }, []);

  const setActiveSession = useCallback((sessionId: string | null) => {
    activeSessionIdRef.current = sessionId;
  }, []);

  const getSlot = useCallback((sessionId: string): SessionSlot => {
    const store = storeRef.current;
    if (!store.has(sessionId)) {
      store.set(sessionId, createEmptySlot());
    }
    return store.get(sessionId)!;
  }, []);

  /**
   * Fetch messages from the provider sessions endpoint and populate serverMessages.
   *
   * Provider and project metadata are resolved server-side from `sessionId`.
   * The endpoint returns the standard `{ success, data }` envelope.
   */
  /**
   * naru (startup-speed S6, 2026-12-02): the same page asked for again while it
   * is still on its way joins that request. Opening a conversation from another
   * project ran the load effect twice before the first answer (its dependencies
   * hold the project object, which is replaced as the sidebar list lands), so
   * the first 20 rows were fetched twice — and the second answer, queued behind
   * an older-page `fetchMore`, threw that page away and left 20 rows. A joined
   * request that was cancelled (`canRequest` false, answer null) does not
   * stand in for this one: the caller fetches for itself.
   */
  const pendingFetchesRef = useRef(new Map<string, { key: string; promise: Promise<SessionSlot | null> }>());

  const fetchFromServer = useCallback(async (
    sessionId: string,
    opts: {
      limit?: number | null;
      offset?: number;
      canRequest?: CanRequestHistory;
    } = {},
  ): Promise<SessionSlot | null> => {
    const key = `${opts.limit === undefined ? 'default' : String(opts.limit)}:${opts.offset ?? 0}`;
    const pending = pendingFetchesRef.current.get(sessionId);
    if (pending && pending.key === key) {
      const joined = await pending.promise;
      if (joined) return joined;
    }

    const slot = getSlot(sessionId);
    slot.status = 'loading';
    notify(sessionId);

    const promise = enqueueHistoryMutation(slot, async () => {
      const { canRequest = () => true, ...requestOptions } = opts;
      if (!canRequest()) {
        slot.status = 'idle';
        notify(sessionId);
        return null;
      }

      try {
        const data = await requestSessionHistoryPage(sessionId, requestOptions);
        slot.serverMessages = data.messages;
        slot.total = data.total;
        slot.hasMore = data.hasMore;
        slot.offset = (requestOptions.offset ?? 0) + data.messages.length;
        slot.fetchedAt = Date.now();
        slot.status = 'idle';
        slot.realtimeMessages = reconcileSlotRealtimeWithServer(slot);
        recomputeMergedIfNeeded(slot);
        if (data.tokenUsage !== undefined) {
          slot.tokenUsage = data.tokenUsage;
        }

        notify(sessionId);
        return slot;
      } catch (error) {
        console.error(`[SessionStore] fetch failed for ${sessionId}:`, error);
        slot.status = 'error';
        notify(sessionId);
        return slot;
      }
    });
    const entry = { key, promise };
    pendingFetchesRef.current.set(sessionId, entry);
    const forget = () => {
      if (pendingFetchesRef.current.get(sessionId) === entry) pendingFetchesRef.current.delete(sessionId);
    };
    promise.then(forget, forget);
    return promise;
  }, [getSlot, notify]);

  /**
   * Load older (paginated) messages and prepend to serverMessages.
   */
  const fetchMore = useCallback(async (
    sessionId: string,
    opts: {
      limit?: number;
      canRequest?: CanRequestHistory;
    } = {},
  ) => {
    const slot = getSlot(sessionId);
    return enqueueHistoryMutation(slot, async () => {
      let prependedCount = 0;
      let changed = false;
      const canRequest = opts.canRequest ?? (() => true);
      if (!slot.hasMore || !canRequest()) return { slot, prependedCount };

      try {
        // A tail-relative offset can shift while JSONL is still growing. One
        // bounded latest-page reconciliation realigns the cache, after which
        // the older-page request is retried once with the new raw-row offset.
        for (let attempt = 0; attempt < 2 && slot.hasMore; attempt++) {
          if (!canRequest()) break;

          const cachedMessages = slot.serverMessages;
          const expectedTotal = slot.total;
          const data = await requestSessionHistoryPage(sessionId, {
            limit: opts.limit ?? SESSION_MESSAGES_PAGE_SIZE,
            offset: slot.offset,
          });
          const olderMerge = mergeOlderServerPage(cachedMessages, data.messages);
          const shiftedWhileFetching = (
            data.total !== expectedTotal
            || olderMerge.overlapLength > 0
            || !olderPagePrecedesCachedHistory(data.messages, cachedMessages)
          );

          if (shiftedWhileFetching) {
            if (attempt > 0 || !canRequest()) break;
            const latestResult = await refreshLatestSlotFromServer(
              sessionId,
              slot,
              SESSION_MESSAGES_PAGE_SIZE,
              canRequest,
            );
            changed = changed || latestResult.changed;
            if (!latestResult.applied) break;
            continue;
          }

          slot.serverMessages = olderMerge.messages;
          slot.hasMore = data.hasMore;
          slot.total = data.total;
          slot.offset = slot.serverMessages.length;
          prependedCount = olderMerge.prependedCount;
          if (data.tokenUsage !== undefined) {
            slot.tokenUsage = data.tokenUsage;
          }
          slot.realtimeMessages = reconcileSlotRealtimeWithServer(slot);
          recomputeMergedIfNeeded(slot);
          changed = true;
          break;
        }

        if (changed) notify(sessionId);
        return { slot, prependedCount };
      } catch (error) {
        console.error(`[SessionStore] fetchMore failed for ${sessionId}:`, error);
        if (changed) notify(sessionId);
        return { slot, prependedCount };
      }
    });
  }, [getSlot, notify]);

  /**
   * Append a realtime (WebSocket) message to the correct session slot.
   * This works regardless of which session is actively viewed.
   */
  /**
   * Drops the message carrying `anchorId` and everything after it.
   *
   * Sent when an already-sent message is edited: the replacement streams in
   * from the provider, so the rows it supersedes have to go first or the
   * transcript shows the question twice. Runs on every subscribed client, not
   * just the one that made the edit.
   */
  const truncateAt = useCallback((sessionId: string, anchorId: string) => {
    const slot = storeRef.current.get(sessionId);
    if (!slot) return;

    const cutIndex = slot.serverMessages.findIndex(
      (message) => message.transcriptAnchorId === anchorId,
    );
    if (cutIndex < 0) return;

    slot.serverMessages = slot.serverMessages.slice(0, cutIndex);
    // Anything already streamed belonged to the turn being replaced — except
    // the replacement itself. The client that made the edit appends its
    // optimistic echo before the server acknowledges, so clearing live rows
    // outright took the message the user had just sent with it, and it only
    // came back when the run finished and the transcript was re-read.
    // Only the last one: a send that was refused leaves its echo behind, so a
    // second attempt at the same message would otherwise survive the cut
    // alongside the abandoned first and show the user both.
    const replacements = slot.realtimeMessages.filter(
      (message) => message.replacesAnchorId === anchorId,
    );
    slot.realtimeMessages = replacements.length > 0
      // Stamped here because this is the only place that knows how much of the
      // conversation survived, which is what tells the echo apart from the
      // turns it now sits after.
      ? [{ ...replacements[replacements.length - 1], replacesAfterRowCount: cutIndex }]
      : EMPTY;
    slot.settledRealtimeIds.clear();
    // `total` counts what the server would serve; it is about to be re-fetched
    // anyway, but leaving it high makes the pager offer pages that do not exist.
    slot.total = slot.serverMessages.length;
    slot.offset = slot.serverMessages.length;
    recomputeMergedIfNeeded(slot);
    notify(sessionId);
  }, [notify]);

  const appendRealtime = useCallback((sessionId: string, msg: NormalizedMessage) => {
    const slot = getSlot(sessionId);
    const normalizedMessage =
      msg.sessionId === sessionId
        ? msg
        : { ...msg, sessionId };

    // Deduplicate overlapping optimistic user echoes (e.g. `local_run_started_`
    // arriving alongside the composer's `local_` echo or a replayed `local_steer_`
    // fallback echo on another tab) so only one optimistic row competes for 1:1
    // matching against the persisted user turn.
    const isLocalUserRow = (row: NormalizedMessage) =>
      row.kind === 'text'
      && row.role === 'user'
      && typeof row.id === 'string'
      && row.id.startsWith('local_');
    const sameRecentUserText = (left: NormalizedMessage, right: NormalizedMessage) => {
      const leftText = normalizeCompareText(left.content);
      const rightText = normalizeCompareText(right.content);
      if (!leftText || leftText !== rightText) return false;
      const leftTime = readMessageTime(left);
      const rightTime = readMessageTime(right);
      if (leftTime === null || rightTime === null) return true;
      return Math.abs(leftTime - rightTime) <= 60_000;
    };

    let updated: NormalizedMessage[];
    if (normalizedMessage.id) {
      const existingIdx = slot.realtimeMessages.findIndex(
        (existing) => existing.id === normalizedMessage.id,
      );
      if (existingIdx >= 0) {
        updated = [...slot.realtimeMessages];
        updated[existingIdx] = normalizedMessage;
      } else if (
        isLocalUserRow(normalizedMessage)
        && normalizedMessage.id.startsWith('local_run_started_')
        && slot.realtimeMessages.some(
          (existing) => isLocalUserRow(existing) && sameRecentUserText(existing, normalizedMessage),
        )
      ) {
        return;
      } else if (isLocalUserRow(normalizedMessage)) {
        const runStartedIdx = slot.realtimeMessages.findIndex(
          (existing) =>
            isLocalUserRow(existing)
            && existing.id.startsWith('local_run_started_')
            && sameRecentUserText(existing, normalizedMessage),
        );
        if (runStartedIdx >= 0) {
          updated = [...slot.realtimeMessages];
          updated[runStartedIdx] = normalizedMessage;
        } else {
          updated = [...slot.realtimeMessages, normalizedMessage];
        }
      } else {
        updated = [...slot.realtimeMessages, normalizedMessage];
      }
    } else {
      updated = [...slot.realtimeMessages, normalizedMessage];
    }
    if (updated.length > MAX_REALTIME_MESSAGES) {
      updated = updated.slice(-MAX_REALTIME_MESSAGES);
    }
    slot.realtimeMessages = updated;
    recomputeMergedIfNeeded(slot);
    notify(sessionId);
  }, [getSlot, notify]);

  /**
   * Marks every non-error live row currently in the slot as belonging to a
   * finished turn. Once a subsequent history fetch confirms the server
   * transcript contains that turn's final output, those rows are retired as a
   * batch. Error notices are excluded because providers do not always persist
   * them into transcripts.
   */
  const markTurnCompleted = useCallback((sessionId: string) => {
    const slot = storeRef.current.get(sessionId);
    if (!slot) return;
    for (const message of slot.realtimeMessages) {
      if (message.id && message.kind !== 'error') {
        slot.settledRealtimeIds.add(message.id);
      }
    }
  }, []);

  /**
   * Whether the session still holds live rows from a completed turn waiting
   * for the persisted transcript to catch up.
   */
  const hasSettledRealtime = useCallback((sessionId: string): boolean => {
    const slot = storeRef.current.get(sessionId);
    if (!slot || slot.settledRealtimeIds.size === 0) return false;
    return slot.realtimeMessages.some((message) => Boolean(message.id && slot.settledRealtimeIds.has(message.id)));
  }, []);

  /**
   * Refreshes only the persisted tail and stitches it onto the contiguous
   * cached suffix. Large turns request a small offset bridge rather than the
   * whole transcript, and the final state is applied atomically.
   */
  const refreshLatestFromServer = useCallback(async (
    sessionId: string,
    opts: {
      limit?: number;
      canRequest?: CanRequestHistory;
    } = {},
  ) => {
    const slot = getSlot(sessionId);

    return enqueueHistoryMutation(slot, async () => {
      try {
        const result = await refreshLatestSlotFromServer(
          sessionId,
          slot,
          opts.limit ?? SESSION_MESSAGES_PAGE_SIZE,
          opts.canRequest,
        );
        if (result.changed) notify(sessionId);
        return { slot, ...result };
      } catch (error) {
        console.error(`[SessionStore] latest refresh failed for ${sessionId}:`, error);
        return { slot, applied: false, changed: false, deferred: false };
      }
    });
  }, [getSlot, notify]);

  /**
   * Check if a session's data is stale (>30s old).
   */
  const isStale = useCallback((sessionId: string) => {
    const slot = storeRef.current.get(sessionId);
    if (!slot) return true;
    return Date.now() - slot.fetchedAt > STALE_THRESHOLD_MS;
  }, []);

  /**
   * Update or create a streaming message (accumulated text so far).
   * Uses a well-known ID so subsequent calls replace the same message.
   */
  const updateStreaming = useCallback((
    sessionId: string,
    accumulatedText: string,
    msgProvider: LLMProvider,
    timestamp?: string,
  ) => {
    const slot = getSlot(sessionId);
    const streamId = `__streaming_${sessionId}`;
    const msg: NormalizedMessage = {
      id: streamId,
      sessionId,
      timestamp: timestamp || new Date().toISOString(),
      provider: msgProvider,
      kind: 'stream_delta',
      content: accumulatedText,
    };
    const idx = slot.realtimeMessages.findIndex(m => m.id === streamId);
    if (idx >= 0) {
      slot.realtimeMessages = [...slot.realtimeMessages];
      slot.realtimeMessages[idx] = msg;
    } else {
      slot.realtimeMessages = [...slot.realtimeMessages, msg];
    }
    recomputeMergedIfNeeded(slot);
    notify(sessionId);
  }, [getSlot, notify]);

  /**
   * Finalize streaming: convert the streaming message to a regular text message.
   * When the provider supplied a deterministic step/message ID (e.g. Gemini's
   * `agy_step_<n>`), reuse it so the post-turn history refresh matches 1:1
   * instead of briefly duplicating the reply.
   */
  const finalizeStreaming = useCallback((sessionId: string, finalId?: string) => {
    const slot = storeRef.current.get(sessionId);
    if (!slot) return;
    const streamId = `__streaming_${sessionId}`;
    const idx = slot.realtimeMessages.findIndex(m => m.id === streamId);
    if (idx >= 0) {
      const stream = slot.realtimeMessages[idx];
      if (finalId) {
        const existingFinalIdx = slot.realtimeMessages.findIndex((m, i) => i !== idx && m.id === finalId);
        if (existingFinalIdx >= 0) {
          // Same provider message id already exists (e.g. replayed stream):
          // update it in place and drop the temporary streaming row instead of
          // minting a second bubble with a random `text_*` id.
          const next = slot.realtimeMessages.filter((_, i) => i !== idx);
          const targetIdx = existingFinalIdx > idx ? existingFinalIdx - 1 : existingFinalIdx;
          next[targetIdx] = {
            ...stream,
            id: finalId,
            kind: 'text',
            role: 'assistant',
          };
          slot.realtimeMessages = next;
          recomputeMergedIfNeeded(slot);
          notify(sessionId);
          return;
        }
      }
      slot.realtimeMessages = [...slot.realtimeMessages];
      slot.realtimeMessages[idx] = {
        ...stream,
        id: finalId || `text_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        kind: 'text',
        role: 'assistant',
      };
      recomputeMergedIfNeeded(slot);
      notify(sessionId);
    }
  }, [notify]);

  /**
   * Get merged messages for a session (for rendering).
   */
  const getMessages = useCallback((sessionId: string): NormalizedMessage[] => {
    return storeRef.current.get(sessionId)?.merged ?? EMPTY;
  }, []);

  /**
   * Get session slot (for status, pagination info, etc.).
   */
  const getSessionSlot = useCallback((sessionId: string): SessionSlot | undefined => {
    return storeRef.current.get(sessionId);
  }, []);

  return useMemo(() => ({
    fetchFromServer,
    fetchMore,
    appendRealtime,
    markTurnCompleted,
    hasSettledRealtime,
    truncateAt,
    refreshLatestFromServer,
    setActiveSession,
    isStale,
    updateStreaming,
    finalizeStreaming,
    getMessages,
    getSessionSlot,
  }), [
    fetchFromServer, fetchMore, appendRealtime, markTurnCompleted, hasSettledRealtime, truncateAt, refreshLatestFromServer,
    setActiveSession, isStale, updateStreaming, finalizeStreaming,
    getMessages, getSessionSlot,
  ]);
}

/** Full store API returned by useSessionStore; chat hooks take it as a parameter. */
export type SessionStore = ReturnType<typeof useSessionStore>;
