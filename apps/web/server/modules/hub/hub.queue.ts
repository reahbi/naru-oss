import WebSocket from 'ws';

import { sessionDraftsDb } from '@/modules/database/index.js';
import type { QueuedSessionMessageRecord } from '@/modules/database/index.js';
import { tasksHoldQueuedTurn } from '@/modules/scheduled-messages/services/queued-turn-wait.js';
import { readQueuedChatMessage } from '@/shared/utils.js';

import { ownerOfSession } from './hub.chat.js';
import { answering } from './hub.health.js';
import { findRemoteComputer, listRemoteComputers, type RemoteComputer } from './hub.registry.js';
import { openRemoteSocket, remoteJson } from './hub.relay.js';

/**
 * naru (2026-11-25): a message queued "for when this finishes" on another
 * computer's conversation. The screen stores every queued message on the hub
 * (`/api/user` is never relayed), and the hub's dispatcher only sends those of
 * its own sessions — so one queued on another computer's conversation waited on
 * the card forever.
 *
 * The hub now relays it the way the browser would have sent it: when that
 * computer reports the session idle, the hub claims the message and sends a
 * `chat.send` for it on a chat socket of its own to that computer. That
 * computer's own handling then applies — a turn whose process is held for
 * background work takes it as a turn of that process.
 */

const SEND_TIMEOUT_MS = 20_000;
/** A session whose computer refused the message is left alone this long, so a poll does not hammer it. */
const RETRY_AFTER_FAILURE_MS = 5 * 60_000;
const failedUntil = new Map<string, number>();
const UUID_ONLY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type RunningEntry = { sessionId?: string; background?: boolean; tasks?: Array<{ taskType?: unknown }> };
export type RemoteSendResult = 'started' | 'busy' | 'failed';

type Dependencies = {
  listCandidates: () => QueuedSessionMessageRecord[];
  ownerOf: (sessionId: string) => Promise<string | null>;
  findComputer: (computerId: string) => RemoteComputer | null | undefined;
  answeringComputers: () => RemoteComputer[];
  runningSessions: (computer: RemoteComputer) => Promise<RunningEntry[]>;
  send: (computer: RemoteComputer, sessionId: string, content: string, options: Record<string, unknown>) => Promise<RemoteSendResult>;
  claim: (candidate: QueuedSessionMessageRecord) => boolean;
  restore: (candidate: QueuedSessionMessageRecord) => void;
  cleanup: (candidate: QueuedSessionMessageRecord) => void;
};

/** Whether that computer's running list says the queued turn must keep waiting. */
export function remoteQueuedTurnBlocked(entry: RunningEntry | undefined): boolean {
  if (!entry) return false;
  // A turn is running (or the Claude CLI is busy with it outside naru).
  if (!entry.background) return true;
  return tasksHoldQueuedTurn(entry.tasks ?? []);
}

/** Sends one chat.send to the computer and waits for its first answer about that session. */
export async function sendChatToComputer(
  computer: RemoteComputer,
  sessionId: string,
  content: string,
  options: Record<string, unknown>,
): Promise<RemoteSendResult> {
  let socket: WebSocket;
  try {
    socket = await openRemoteSocket(computer, '/ws');
  } catch {
    return 'failed';
  }
  return new Promise<RemoteSendResult>((resolve) => {
    let settled = false;
    const finish = (result: RemoteSendResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // Closing only detaches this socket from the run; the turn carries on there.
      try { socket.close(); } catch { /* already closed */ }
      resolve(result);
    };
    // No answer at all: the frame went out on an open socket, so the turn most
    // likely started. Putting it back would risk running it twice.
    const timer = setTimeout(() => finish(socket.readyState === WebSocket.OPEN ? 'started' : 'failed'), SEND_TIMEOUT_MS);
    timer.unref?.();
    socket.on('open', () => {
      socket.send(JSON.stringify({ type: 'chat.send', sessionId, content, options }));
    });
    socket.on('message', (raw) => {
      let frame: { kind?: string; type?: string; code?: string; sessionId?: string | null };
      try {
        frame = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (frame.kind === 'protocol_error') {
        if (frame.sessionId && frame.sessionId !== sessionId) return;
        finish(frame.code === 'RUN_IN_PROGRESS' ? 'busy' : 'failed');
        return;
      }
      if (frame.sessionId === sessionId) finish('started');
    });
    socket.on('error', () => finish('failed'));
    socket.on('close', () => finish('failed'));
  });
}

const defaultDependencies: Dependencies = {
  listCandidates: () => sessionDraftsDb.listQueuedMessagesWithoutLocalSession(),
  ownerOf: ownerOfSession,
  findComputer: (computerId) => findRemoteComputer(computerId),
  answeringComputers: () => answering(listRemoteComputers()),
  runningSessions: async (computer) => {
    const body = await remoteJson<{ data?: { sessions?: RunningEntry[] } }>(computer, '/api/providers/sessions/running');
    return body?.data?.sessions ?? [];
  },
  send: sendChatToComputer,
  claim: (candidate) => sessionDraftsDb.claimQueuedMessage(candidate),
  restore: (candidate) => sessionDraftsDb.restoreQueuedMessage(candidate),
  cleanup: (candidate) => sessionDraftsDb.deleteEmptyDraft(candidate.userId, candidate.sessionId),
};

/** Relays every queued message of another computer's session that is idle now. Returns how many went. */
export function resetRemoteQueueBackoff(): void {
  failedUntil.clear();
}

export async function dispatchRemoteQueuedMessages(overrides: Partial<Dependencies> = {}): Promise<number> {
  const deps = { ...defaultDependencies, ...overrides };
  const candidates = deps.listCandidates().filter((candidate) => UUID_ONLY.test(candidate.sessionId));
  if (candidates.length === 0) return 0;

  const up = new Set(deps.answeringComputers().map((computer) => computer.id));
  if (up.size === 0) return 0;
  const byComputer = new Map<string, { computer: RemoteComputer; items: QueuedSessionMessageRecord[] }>();
  for (const candidate of candidates) {
    const owner = await deps.ownerOf(candidate.sessionId).catch(() => null);
    const computer = owner ? deps.findComputer(owner) : null;
    if (!computer || !up.has(computer.id)) continue;
    const group = byComputer.get(computer.id) ?? { computer, items: [] };
    group.items.push(candidate);
    byComputer.set(computer.id, group);
  }

  let sent = 0;
  for (const { computer, items } of byComputer.values()) {
    let running: RunningEntry[];
    try {
      running = await deps.runningSessions(computer);
    } catch {
      continue;
    }
    const bySession = new Map(running.filter((entry) => entry?.sessionId).map((entry) => [entry.sessionId as string, entry]));
    for (const candidate of items) {
      if ((failedUntil.get(candidate.sessionId) ?? 0) > Date.now()) continue;
      if (remoteQueuedTurnBlocked(bySession.get(candidate.sessionId))) continue;
      const message = readQueuedChatMessage(candidate.queuedMessage);
      if (!message) {
        deps.cleanup(candidate);
        continue;
      }
      if (!deps.claim(candidate)) continue;
      const result = await deps.send(computer, candidate.sessionId, message.content, {
        ...(message.options ?? {}),
        attachments: message.attachments,
      });
      const session = candidate.sessionId.slice(0, 8);
      if (result === 'started') {
        sent += 1;
        failedUntil.delete(candidate.sessionId);
        deps.cleanup(candidate);
        console.log(`[hub-queue] sent queued message session=${session} to ${computer.name}`);
      } else {
        // Not sent (busy after all, or the computer did not take it): the card
        // keeps it and the next poll tries again.
        deps.restore(candidate);
        if (result === 'failed') failedUntil.set(candidate.sessionId, Date.now() + RETRY_AFTER_FAILURE_MS);
        console.warn(`[hub-queue] queued message not taken session=${session} by ${computer.name}: ${result}`);
      }
    }
  }
  return sent;
}
