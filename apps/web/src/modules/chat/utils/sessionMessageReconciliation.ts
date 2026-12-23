import type { NormalizedMessage } from '@/shared/types';

const LOCAL_USER_DEDUPE_WINDOW_MS = 5 * 60 * 1000;
const LOCAL_USER_DEDUPE_CLOCK_SKEW_MS = 10_000;
const LOCAL_ATTACHMENT_ONLY_DEDUPE_WINDOW_MS = LOCAL_USER_DEDUPE_WINDOW_MS;

type UserTurnFingerprint = {
  text: string;
  imageCount: number;
  fileCount: number;
};

function userTurnFingerprint(message: NormalizedMessage): UserTurnFingerprint | null {
  if (message.kind !== 'text' || message.role !== 'user') return null;

  const text = (message.content || '').trim();
  const imageCount = Array.isArray(message.images) ? message.images.length : 0;
  const fileCount = Array.isArray(message.files) ? message.files.length : 0;
  if (!text && imageCount === 0 && fileCount === 0) return null;

  return { text, imageCount, fileCount };
}

const AGY_PLAN_COMMAND_PREFIX = /^\/plan\s+/;

function userTurnTextsMatch(
  localText: string,
  serverText: string,
  options: { allowGeminiPlanPrefix?: boolean } = {},
): boolean {
  if (localText === serverText) {
    return true;
  }
  // In plan mode, Antigravity CLI (`agy`) automatically prepends `/plan ` to
  // the user's prompt before writing it to `transcript.jsonl`. Match that
  // persisted row to the optimistic local row so the prompt isn't shown twice
  // and settled-turn retirement still succeeds.
  if (
    options.allowGeminiPlanPrefix
    && localText.length > 0
    && !AGY_PLAN_COMMAND_PREFIX.test(localText)
    && AGY_PLAN_COMMAND_PREFIX.test(serverText)
  ) {
    return serverText.replace(AGY_PLAN_COMMAND_PREFIX, '').trim() === localText;
  }
  return false;
}

function userTurnFingerprintsMatch(
  local: UserTurnFingerprint,
  server: UserTurnFingerprint,
  options: { ignoreAttachmentCounts?: boolean; allowGeminiPlanPrefix?: boolean } = {},
): boolean {
  const textMatches = userTurnTextsMatch(local.text, server.text, {
    allowGeminiPlanPrefix: options.allowGeminiPlanPrefix,
  });
  if (options.ignoreAttachmentCounts) {
    return local.text.length > 0 && textMatches;
  }
  return (
    textMatches
    && local.imageCount === server.imageCount
    && local.fileCount === server.fileCount
  );
}

function readMessageTime(message: NormalizedMessage): number | null {
  const time = Date.parse(message.timestamp);
  return Number.isFinite(time) ? time : null;
}

function findServerEchoForLocalUser(
  localMessage: NormalizedMessage,
  serverMessages: NormalizedMessage[],
  claimedServerIds: Set<string>,
): NormalizedMessage | null {
  const localFingerprint = userTurnFingerprint(localMessage);
  const localTime = readMessageTime(localMessage);
  if (!localFingerprint || localTime === null) {
    return null;
  }

  // The echo of an edited message may only be retired by a row that was not
  // in the transcript when the cut was made. Text and a time window are not
  // enough for it: a rewind that branches re-stamps every surviving turn to
  // the moment of the copy, so an earlier turn with the same words — "yes",
  // "continue", the typo being corrected — lands inside the window and would
  // retire the message the user just sent.
  const firstEligibleIndex = localMessage.replacesAfterRowCount ?? 0;

  const dedupeWindow = localFingerprint.text
    ? LOCAL_USER_DEDUPE_WINDOW_MS
    : LOCAL_ATTACHMENT_ONLY_DEDUPE_WINDOW_MS;
  let closestMatch: NormalizedMessage | null = null;
  let closestTimeDifference = Number.POSITIVE_INFINITY;

  // `session_run_started` / `chat_subscribed.runPrompt` echoes carry only text
  // (no attachment metadata), so match them against a persisted user turn with
  // the same text even when that turn also included uploaded images or files.
  const isAttachmentlessRunEcho =
    typeof localMessage.id === 'string'
    && localMessage.id.startsWith('local_run_started_')
    && localFingerprint.imageCount === 0
    && localFingerprint.fileCount === 0
    && localFingerprint.text.length > 0;

  for (let index = firstEligibleIndex; index < serverMessages.length; index++) {
    const serverMessage = serverMessages[index];
    if (claimedServerIds.has(serverMessage.id)) {
      continue;
    }

    const serverFingerprint = userTurnFingerprint(serverMessage);
    if (
      !serverFingerprint
      || !userTurnFingerprintsMatch(localFingerprint, serverFingerprint, {
        ignoreAttachmentCounts: isAttachmentlessRunEcho,
        allowGeminiPlanPrefix: localMessage.provider === 'gemini' || serverMessage.provider === 'gemini',
      })
    ) {
      continue;
    }

    const serverTime = readMessageTime(serverMessage);
    if (
      serverTime === null
      || serverTime < localTime - LOCAL_USER_DEDUPE_CLOCK_SKEW_MS
      || serverTime - localTime > dedupeWindow
    ) {
      continue;
    }

    const timeDifference = Math.abs(serverTime - localTime);
    if (timeDifference < closestTimeDifference) {
      closestMatch = serverMessage;
      closestTimeDifference = timeDifference;
    }
  }

  return closestMatch;
}

/**
 * Removes local optimistic user rows once a corresponding persisted turn is
 * available. Matches are one-to-one so repeated sends cannot claim one row.
 */
export function removeOptimisticUserEchoes(
  serverMessages: NormalizedMessage[],
  realtimeMessages: NormalizedMessage[],
): NormalizedMessage[] {
  const claimedServerIds = new Set<string>();

  return realtimeMessages.filter((message) => {
    if (typeof message.id !== 'string' || !message.id.startsWith('local_')) {
      return true;
    }

    const serverEcho = findServerEchoForLocalUser(message, serverMessages, claimedServerIds);
    if (!serverEcho) {
      return true;
    }

    claimedServerIds.add(serverEcho.id);
    return false;
  });
}
