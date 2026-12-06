import { authenticatedFetch } from '@/shared/api';
import type { HandoffStatus } from '@/modules/browser-live/protocol';

/**
 * naru (M13, docs/specs/browser-login.md §6.4): the card's REST calls. Every path
 * names the session, so the hub relays one about another computer's session there.
 */
export type Handoff = {
  id: string;
  sessionId: string;
  machine: string;
  browser: string;
  tab: string | null;
  site: string;
  why: string;
  whyText: string;
  tried: string | null;
  reason: string | null;
  status: HandoffStatus;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  finishedAt: string | null;
};

const base = (sessionId: string, id: string) => `/api/browser-login/sessions/${encodeURIComponent(sessionId)}/handoffs/${encodeURIComponent(id)}`;

async function read(response: Response): Promise<Handoff | null> {
  const body = await response.json().catch(() => null) as { handoff?: Handoff } | null;
  return body?.handoff ?? null;
}

export async function fetchHandoff(sessionId: string, id: string): Promise<Handoff | null> {
  const response = await authenticatedFetch(base(sessionId, id));
  if (!response.ok) return null;
  return read(response);
}

/** 다 했어요 / 안 할래요 / 다시 열기. A 409 means another device ended it first; its state comes back anyway. */
export async function actOnHandoff(sessionId: string, id: string, action: 'done' | 'fail' | 'reopen'): Promise<Handoff | null> {
  const response = await authenticatedFetch(`${base(sessionId, id)}/${action}`, { method: 'POST', body: '{}' });
  if (!response.ok && response.status !== 409) throw new Error(`HTTP ${response.status}`);
  return read(response);
}

export const isOpenHandoff = (status: HandoffStatus | null | undefined) => status === 'waiting' || status === 'user';
