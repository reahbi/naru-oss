// naru (M17, docs/specs/side-view.md §15.6): the desktop app lends this computer the
// real browser pane of a conversation, so Claude's browser tools work in the very tab
// the person sees. The app opens `/side-view-pane?sessionId=…` (through the hub as
// `/c/<id>/side-view-pane`) and speaks CDP for a "browser" that holds only that
// pane's tabs (electron/naru/browser-pane-cdp.js). Playwright needs a ws:// URL to
// `connectOverCDP`, so each link gets a loopback endpoint on 127.0.0.1 with a random
// path, which relays to the app.
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';

import { WebSocket, WebSocketServer, type RawData } from 'ws';

/** How long after a click or key in the pane Claude's next action waits (spec §15.4). */
export const USER_IDLE_MS = 2000;
/** The longest Claude waits for the person to let go. */
export const USER_WAIT_MAX_MS = 15 * 60 * 1000;

type LinkMessage =
  | { type: 'cdp'; data: unknown }
  | { type: 'input'; at?: number }
  /** `openedAgoMs`: how long ago the person opened this conversation there (newer apps). */
  | { type: 'state'; activeTargetId?: string | null; computer?: string | null; openedAgoMs?: number };

export type PaneLink = {
  sessionId: string;
  /** The computer the pane is on (its name, for Claude's instructions). */
  computer: string | null;
  connectedAt: number;
  /** When the person last opened this conversation in that app (older apps do not say: the first connection). */
  openedAt: number;
  lastUserInputAt: number;
  activeTargetId: string | null;
  /** ws:// URL for Playwright, made on first use. */
  endpoint(): Promise<string>;
  close(): void;
  readonly closed: boolean;
};

/**
 * Every app that has the conversation's pane, per conversation. The hub's app and the one on
 * another computer often hold the same conversation; until 2026-12-16 a new link closed the
 * older one, whose app connected again a second later and closed the new one, without end
 * (190,000 connections in three weeks). Now they all stay, and the one the person used last is Claude's.
 */
const links = new Map<string, PaneLink[]>();
/** More apps than this on one conversation: the least recently used link is let go. */
const MAX_LINKS_PER_SESSION = 6;
/** A link whose computer went to sleep answers no ping and is dropped. */
const PING_MS = 30_000;
const listeners = new Set<(sessionId: string, link: PaneLink | null) => void>();

const usedAt = (link: PaneLink) => Math.max(link.openedAt, link.lastUserInputAt);

/** The pane Claude works in: of the apps holding this conversation, the one the person used last. */
export function paneLinkFor(sessionId: string | null | undefined): PaneLink | null {
  if (!sessionId) return null;
  let best: PaneLink | null = null;
  for (const link of links.get(sessionId) ?? []) {
    if (!link.closed && (!best || usedAt(link) >= usedAt(best))) best = link;
  }
  return best;
}

export function onPaneLinkChange(listener: (sessionId: string, link: PaneLink | null) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const emit = (sessionId: string, link: PaneLink | null) => {
  for (const listener of listeners) {
    try {
      listener(sessionId, link);
    } catch { /* a listener's own problem */ }
  }
};

/** Waits until the person has not touched the pane for USER_IDLE_MS (Claude goes second). */
export async function waitForPaneIdle(sessionId: string, now: () => number = Date.now, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))): Promise<number> {
  const started = now();
  for (;;) {
    const link = paneLinkFor(sessionId);
    if (!link) return now() - started;
    const quietFor = now() - link.lastUserInputAt;
    if (quietFor >= USER_IDLE_MS || now() - started >= USER_WAIT_MAX_MS) return now() - started;
    await sleep(Math.min(500, USER_IDLE_MS - quietFor));
  }
}

const sessionIdOf = (url: string | undefined) => {
  const value = new URL(url ?? '/', 'http://localhost').searchParams.get('sessionId') ?? '';
  return /^[\w.-]{1,128}$/.test(value) ? value : null;
};

type CdpEvent = { method?: string; sessionId?: string; params?: { sessionId?: string; targetId?: string; targetInfo?: { targetId?: string } } };

/**
 * Lets each target's `Target.attachedToTarget` reach Playwright once. Desktop apps built before
 * the fix announced a tab twice when it opened, and Playwright answers a second announcement
 * with an uncaught "Duplicate target" that ends the naru server. Installed desktop apps are not
 * replaced by Settings > Update, so the server keeps this guard for them.
 */
export function createAttachFilter(): { pass(message: unknown): boolean; reset(): void } {
  const announced = new Map<string, string>();
  return {
    reset() {
      announced.clear();
    },
    pass(message) {
      const event = message as CdpEvent | null;
      if (event?.method === 'Target.attachedToTarget') {
        const targetId = event.params?.targetInfo?.targetId;
        if (!targetId) return true;
        const key = `${event.sessionId ?? ''}|${targetId}`;
        if (announced.has(key)) return false;
        announced.set(key, String(event.params?.sessionId ?? ''));
      } else if (event?.method === 'Target.detachedFromTarget') {
        const parent = `${event.sessionId ?? ''}|`;
        for (const [key, child] of announced) {
          if ((event.params?.sessionId && child === event.params.sessionId) || (event.params?.targetId && key === parent + event.params.targetId)) announced.delete(key);
        }
      }
      return true;
    },
  };
}

export function handlePaneLink(ws: WebSocket, url: string | undefined, log: (line: string) => void = () => {}, pingMs = PING_MS): void {
  const sessionId = sessionIdOf(url);
  if (!sessionId) {
    ws.close(4400, 'sessionId');
    return;
  }
  let closed = false;
  let server: WebSocketServer | null = null;
  let endpoint: Promise<string> | null = null;
  let client: WebSocket | null = null;
  const attachFilter = createAttachFilter();

  const link: PaneLink = {
    sessionId,
    computer: null,
    connectedAt: Date.now(),
    openedAt: Date.now(),
    lastUserInputAt: 0,
    activeTargetId: null,
    get closed() {
      return closed;
    },
    endpoint() {
      if (!endpoint) {
        endpoint = new Promise<string>((resolve, reject) => {
          const secret = crypto.randomBytes(16).toString('hex');
          const wss = new WebSocketServer({ host: '127.0.0.1', port: 0, path: `/devtools/browser/${secret}` });
          server = wss;
          wss.once('error', reject);
          wss.once('listening', () => resolve(`ws://127.0.0.1:${(wss.address() as AddressInfo).port}/devtools/browser/${secret}`));
          wss.on('connection', (socket) => {
            // One Playwright at a time; a new one starts the app's side afresh.
            client?.close();
            client = socket;
            attachFilter.reset();
            if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'cdp-reset' }));
            socket.on('message', (data: RawData) => {
              if (ws.readyState !== WebSocket.OPEN) return;
              let parsed: unknown;
              try {
                parsed = JSON.parse(String(data));
              } catch {
                return;
              }
              ws.send(JSON.stringify({ type: 'cdp', data: parsed }));
            });
            socket.on('close', () => {
              if (client === socket) client = null;
            });
          });
        });
      }
      return endpoint;
    },
    close() {
      if (closed) return;
      closed = true;
      clearInterval(pinger);
      const wasUsed = paneLinkBefore();
      client?.close();
      server?.close();
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close();
      const rest = (links.get(sessionId) ?? []).filter((other) => other !== link);
      if (rest.length > 0) links.set(sessionId, rest);
      else links.delete(sessionId);
      // Claude was working through this one: its browser session ends (the next call takes another app's pane).
      if (wasUsed) emit(sessionId, null);
      log(`[side-view pane] ${sessionId} unlinked`);
    },
  };

  /** Whether Claude uses (or would use) this link: it has a Playwright connection, or it is the one in use. */
  function paneLinkBefore(): boolean {
    if (client) return true;
    return (links.get(sessionId!) ?? []).every((other) => other === link || other.closed || usedAt(other) < usedAt(link));
  }

  let answered = true;
  const pinger = setInterval(() => {
    if (!answered) {
      ws.terminate();
      link.close();
      return;
    }
    answered = false;
    if (ws.readyState === WebSocket.OPEN) ws.ping();
  }, pingMs);
  pinger.unref?.();
  ws.on('pong', () => { answered = true; });

  const held = [...(links.get(sessionId) ?? []), link];
  links.set(sessionId, held);
  if (held.length > MAX_LINKS_PER_SESSION) [...held].sort((a, b) => usedAt(a) - usedAt(b))[0].close();
  log(`[side-view pane] ${sessionId} linked (${links.get(sessionId)?.length ?? 0})`);
  emit(sessionId, link);

  ws.on('message', (data: RawData) => {
    let message: LinkMessage;
    try {
      message = JSON.parse(String(data));
    } catch {
      return;
    }
    if (message.type === 'cdp') {
      if (!attachFilter.pass(message.data)) {
        log(`[side-view pane] ${sessionId} dropped a repeated target announcement`);
        return;
      }
      if (client?.readyState === WebSocket.OPEN) client.send(JSON.stringify(message.data));
    } else if (message.type === 'input') {
      link.lastUserInputAt = Date.now();
    } else if (message.type === 'state') {
      if (message.activeTargetId !== undefined) link.activeTargetId = message.activeTargetId;
      if (message.computer !== undefined) link.computer = message.computer;
      if (typeof message.openedAgoMs === 'number' && message.openedAgoMs >= 0) link.openedAt = Date.now() - message.openedAgoMs;
    }
  });
  ws.on('close', () => link.close());
  ws.on('error', () => link.close());
}
