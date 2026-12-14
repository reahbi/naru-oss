import { useEffect, useSyncExternalStore } from 'react';

import { authenticatedFetch } from '@/shared/api';
import { useWebSocket } from '@/shared/context/WebSocketContext';

import type { BoardCard } from './types';

/**
 * naru (M4): one in-memory copy of the board for the whole app — the kanban
 * tab, the chat's card badge and the sidebar badges read it; `card_updated`
 * events keep it current without reloading.
 */
let cards = new Map<string, BoardCard>();
let loaded = false;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

const emit = () => listeners.forEach((listener) => listener());

export async function refreshBoard(): Promise<void> {
  if (loading) return loading;
  loading = (async () => {
    try {
      const response = await authenticatedFetch('/api/board/cards?recentDays=7');
      if (!response.ok) return;
      const body = (await response.json()) as { cards?: BoardCard[] };
      cards = new Map((body.cards ?? []).map((card) => [card.sessionId, card]));
      loaded = true;
      emit();
    } catch {
      // offline: keep what we have
    } finally {
      loading = null;
    }
  })();
  return loading;
}

export function upsertCard(card: BoardCard): void {
  const previous = cards.get(card.sessionId);
  // card_updated carries the raw card; keep the names the list endpoint added.
  cards = new Map(cards);
  cards.set(card.sessionId, { ...previous, ...card, projectName: card.projectName ?? previous?.projectName ?? null, projectId: card.projectId ?? previous?.projectId ?? null, sessionTitle: card.sessionTitle ?? previous?.sessionTitle ?? null, computerId: card.computerId ?? previous?.computerId, computerName: card.computerName ?? previous?.computerName });
  emit();
}

const subscribeStore = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Installs the board's live updates; call once near the top of the workspace. */
export function useBoardSync(): void {
  const { subscribe } = useWebSocket();
  useEffect(() => {
    if (!loaded) void refreshBoard();
    return subscribe((event) => {
      const message = event as { kind?: string; card?: BoardCard };
      if (message.kind === 'card_updated' && message.card) {
        upsertCard(message.card);
      } else if (message.kind === 'websocket_reconnected') {
        void refreshBoard();
      }
    });
  }, [subscribe]);
}

let snapshot: BoardCard[] = [];
let snapshotOf: Map<string, BoardCard> | null = null;
const getAll = () => {
  if (snapshotOf !== cards) {
    snapshot = [...cards.values()];
    snapshotOf = cards;
  }
  return snapshot;
};

export function useBoardCards(): BoardCard[] {
  return useSyncExternalStore(subscribeStore, getAll, getAll);
}

export function useBoardCard(sessionId: string | null | undefined): BoardCard | null {
  return useSyncExternalStore(subscribeStore, () => (sessionId ? cards.get(sessionId) ?? null : null), () => null);
}

export const boardApi = {
  async post(path: string, body?: unknown) {
    const response = await authenticatedFetch(`/api/board${path}`, { method: 'POST', body: JSON.stringify(body ?? {}) });
    const payload = await response.json().catch(() => ({}));
    if (payload?.card) upsertCard(payload.card as BoardCard);
    return { ok: response.ok, payload };
  },
  async patch(sessionId: string, body: unknown) {
    const response = await authenticatedFetch(`/api/board/cards/${encodeURIComponent(sessionId)}`, { method: 'PATCH', body: JSON.stringify(body) });
    const payload = await response.json().catch(() => ({}));
    if (payload?.card) upsertCard(payload.card as BoardCard);
    return { ok: response.ok, payload };
  },
  async pending(sessionId: string) {
    const response = await authenticatedFetch(`/api/board/cards/${encodeURIComponent(sessionId)}/pending`);
    const payload = (await response.json().catch(() => ({}))) as { pending?: unknown[] };
    return Array.isArray(payload.pending) ? payload.pending : [];
  },
};

/**
 * [New session] on a card: the server makes the session and its card, the tab
 * opens it, and only then is the first message sent, so this tab is already
 * watching the session when the run starts (it gets the live stream).
 */
export async function startSessionFromCard(sessionId: string, openSession: (id: string) => void): Promise<boolean> {
  const { ok, payload } = await boardApi.post(`/cards/${encodeURIComponent(sessionId)}/new-session`);
  if (!ok || typeof payload?.sessionId !== 'string') return false;
  const newId: string = payload.sessionId;
  openSession(newId);
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline && !window.location.pathname.includes(newId)) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  await new Promise((resolve) => setTimeout(resolve, 1000));
  const sent = await boardApi.post(`/cards/${encodeURIComponent(newId)}/reply`, { content: payload.message });
  return sent.ok;
}
