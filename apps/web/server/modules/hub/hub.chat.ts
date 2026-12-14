import WebSocket from 'ws';

import { sessionsDb } from '@/modules/database/index.js';

import { invalidateRemoteStatusCache } from './hub.aggregate.js';
import { indexFromPayload, ownerOf } from './hub.index.js';
import { findRemoteComputer, listRemoteComputers, type RemoteComputer } from './hub.registry.js';
import { openRemoteSocket } from './hub.relay.js';
import { remoteTargetFor } from './hub.routing.js';

/**
 * naru (M7): one chat socket per browser, every computer's sessions. For each
 * browser socket the hub keeps a socket of its own to every other computer; a
 * frame about a remote session (send, steer, abort, stop-task, subscribe,
 * permission-response) goes to that computer, and everything that computer sends
 * back comes to the browser unchanged. Ids are UUIDs, so the screen cannot tell.
 */
type Upstream = { socket: WebSocket | null; queue: string[]; closed: boolean };
const perClient = new WeakMap<WebSocket, Map<string, Upstream>>();
const requestOwners = new Map<string, string>(); // permission requestId -> computerId

const STATUS_INVALIDATING_EVENTS = new Set([
  'session_upserted',
  'card_updated',
  'session_flow',
  'complete',
  'chat.run-started',
  'chat.run-ended',
  'permission_request',
  'session-aborted',
  'error',
]);

function learnRequestIds(computerId: string, payload: unknown, depth = 0) {
  if (!payload || typeof payload !== 'object' || depth > 4) return;
  for (const [key, value] of Object.entries(payload as Record<string, unknown>)) {
    if (key === 'requestId' && typeof value === 'string') requestOwners.set(value, computerId);
    else if (value && typeof value === 'object') learnRequestIds(computerId, value, depth + 1);
  }
  if (requestOwners.size > 5000) requestOwners.delete(requestOwners.keys().next().value as string);
}

function connect(client: WebSocket, computer: RemoteComputer, upstreams: Map<string, Upstream>) {
  const entry: Upstream = upstreams.get(computer.id) ?? { socket: null, queue: [], closed: false };
  upstreams.set(computer.id, entry);
  void openRemoteSocket(computer, '/ws').then((socket) => {
    entry.socket = socket;
    socket.on('open', () => {
      for (const frame of entry.queue.splice(0)) socket.send(frame);
    });
    socket.on('message', (data) => {
      const text = data.toString();
      try {
        const parsed = JSON.parse(text) as { kind?: unknown; type?: unknown };
        indexFromPayload(computer.id, parsed);
        learnRequestIds(computer.id, parsed);
        const eventName = typeof parsed.kind === 'string' ? parsed.kind : typeof parsed.type === 'string' ? parsed.type : '';
        if (STATUS_INVALIDATING_EVENTS.has(eventName)) {
          invalidateRemoteStatusCache(computer.id);
        }
      } catch { /* not JSON */ }
      if (client.readyState === WebSocket.OPEN) client.send(text);
    });
    const retry = () => {
      entry.socket = null;
      invalidateRemoteStatusCache(computer.id);
      if (!entry.closed && client.readyState === WebSocket.OPEN) setTimeout(() => connect(client, computer, upstreams), 5000).unref();
    };
    socket.on('close', retry);
    socket.on('error', () => socket.close());
  }).catch(() => {
    if (!entry.closed && client.readyState === WebSocket.OPEN) setTimeout(() => connect(client, computer, upstreams), 10_000).unref();
  });
}

/** Called when a browser opens /ws on the hub. */
export function attachChatFederation(client: WebSocket) {
  const computers = listRemoteComputers();
  if (computers.length === 0) return;
  const upstreams = new Map<string, Upstream>();
  perClient.set(client, upstreams);
  for (const computer of computers) connect(client, computer, upstreams);
  client.on('close', () => {
    for (const entry of upstreams.values()) {
      entry.closed = true;
      entry.socket?.close();
    }
  });
}

function forward(client: WebSocket, computerId: string, frame: Record<string, unknown>) {
  const upstreams = perClient.get(client);
  const computer = findRemoteComputer(computerId);
  if (!upstreams || !computer) return false;
  if (!upstreams.has(computerId)) connect(client, computer, upstreams);
  const entry = upstreams.get(computerId) as Upstream;
  const text = JSON.stringify(frame);
  if (entry.socket?.readyState === WebSocket.OPEN) entry.socket.send(text);
  else entry.queue.push(text);
  return true;
}

export async function ownerOfSession(sessionId: string): Promise<string | null> {
  if (sessionsDb.getSessionById(sessionId)) return null;
  const known = ownerOf(sessionId);
  if (known) return known;
  // A session made on another computer a moment ago: same lookup as REST routing.
  const computer = await remoteTargetFor({ path: `/providers/sessions/${sessionId}`, query: {}, body: undefined } as never);
  return computer?.id ?? null;
}

/**
 * Handles a frame that belongs to another computer and returns true; returns
 * false (after trimming remote sessions out of a mixed subscribe) for the local
 * chat handler.
 */
export async function relayChatFrame(client: WebSocket, frame: Record<string, unknown>): Promise<boolean> {
  if (!perClient.has(client)) return false;
  const type = String(frame.type ?? '');
  if (type === 'chat.permission-response') {
    const owner = requestOwners.get(String(frame.requestId ?? ''));
    return owner ? forward(client, owner, frame) : false;
  }
  if (type === 'chat.subscribe' && Array.isArray(frame.sessions)) {
    const local: unknown[] = [];
    const remote = new Map<string, unknown[]>();
    for (const entry of frame.sessions as Array<{ sessionId?: string }>) {
      const owner = entry?.sessionId ? await ownerOfSession(entry.sessionId) : null;
      if (owner) remote.set(owner, [...(remote.get(owner) ?? []), entry]);
      else local.push(entry);
    }
    for (const [owner, sessions] of remote) forward(client, owner, { ...frame, sessions });
    if (local.length === 0) return true;
    frame.sessions = local;
    return false;
  }
  const sessionId = typeof frame.sessionId === 'string' ? frame.sessionId : null;
  if (!sessionId) return false;
  const owner = await ownerOfSession(sessionId);
  return owner ? forward(client, owner, frame) : false;
}
