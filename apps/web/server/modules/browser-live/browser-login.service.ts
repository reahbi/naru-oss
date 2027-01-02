import crypto from 'node:crypto';

import { appConfigDb, browserHandoffsDb, sessionDraftsDb, userDb } from '@/modules/database/index.js';
import type { BrowserHandoffRow, BrowserHandoffStatus } from '@/modules/database/index.js';
import { readComputerInfo } from '@/modules/computer/index.js';
import { createNotificationEvent, notifyUserIfEnabled } from '@/modules/notifications/index.js';
import { resolveUserLanguage } from '@/modules/user/user-language.js';
import { tr } from '@/shared/i18n/index.js';

/**
 * naru (M13, docs/specs/browser-login.md §6.0, §6.4): logins Claude hands to the
 * user. A handoff waits up to 30 minutes; the user opens the tab (status `user`
 * while they drive it), then presses 다 했어요 (`done`) or 안 할래요 (`failed`).
 * Either sends one message into the same session through the queued-turn path,
 * which waits until the session is idle — Claude ended its turn when it asked.
 *
 * Endings follow browserless's reasons: userDone → done, userFailed → failed,
 * timeout → expired (can be reopened), viewerDisconnected → back to waiting.
 */

export const HANDOFF_TTL_MS = 30 * 60_000;
const SWEEP_INTERVAL_MS = 60_000;

export type HandoffOutcome = 'done' | 'failed';

/** The `why` words that have a line of their own (`browserLogin.why.<word>` in the message tables). */
export const WHY_WORDS: ReadonlySet<string> = new Set(['no_saved_login', 'login_failed', 'two_factor', 'captcha', 'not_logged_in']);

/** The card's small line for a `why` value (the LOGIN_RESULT word, or "other: <line>"). */
export function describeWhy(why: string, browser = 'aside', lang: unknown = 'ko'): string {
  const trimmed = why.trim();
  // naru Chrome has no vault: "no saved login" there means it is not logged in.
  if (browser === 'chrome' && trimmed === 'no_saved_login') return tr(lang, 'browserLogin.why.not_logged_in');
  if (WHY_WORDS.has(trimmed)) return tr(lang, `browserLogin.why.${trimmed}`);
  const other = /^other\s*:\s*(.+)$/is.exec(trimmed);
  if (other) return other[1].trim().slice(0, 200);
  return trimmed.slice(0, 200) || tr(lang, 'browserLogin.defaultWhy');
}

const NEXT: Record<BrowserHandoffStatus, BrowserHandoffStatus[]> = {
  waiting: ['user', 'done', 'failed', 'expired', 'cancelled'],
  user: ['waiting', 'done', 'failed', 'cancelled'],
  expired: ['waiting', 'cancelled'],
  done: [],
  failed: [],
  cancelled: [],
};

export function canTransition(from: BrowserHandoffStatus, to: BrowserHandoffStatus): boolean {
  return NEXT[from].includes(to);
}

const fromStates = (to: BrowserHandoffStatus) => (Object.keys(NEXT) as BrowserHandoffStatus[]).filter((from) => NEXT[from].includes(to));

export const isOpenStatus = (status: BrowserHandoffStatus) => status === 'waiting' || status === 'user';

/** What the screens get: never the user id or the saved run options. */
export type HandoffView = {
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
  status: BrowserHandoffStatus;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  finishedAt: string | null;
};

export function toView(row: BrowserHandoffRow, lang: unknown = resolveUserLanguage(row.user_id)): HandoffView {
  return {
    id: row.id,
    sessionId: row.session_id,
    machine: row.machine,
    browser: row.browser,
    tab: row.tab,
    site: row.site,
    why: row.why,
    whyText: describeWhy(row.why, row.browser, lang),
    tried: row.tried,
    reason: row.reason,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    expiresAt: row.expires_at,
    finishedAt: row.finished_at,
  };
}

/** The message sent into the session when the handoff ends (spec §6.4). */
export function continuationText(site: string, outcome: HandoffOutcome, lang: unknown = 'ko'): string {
  return outcome === 'done'
    ? tr(lang, 'browserLogin.continueDone', { site })
    : tr(lang, 'browserLogin.continueFailed');
}

/** Phone / desktop notification text (spec §7). */
export function notificationText(view: Pick<HandoffView, 'site' | 'machine' | 'whyText'>, lang: unknown = 'ko'): string {
  return tr(lang, 'browserLogin.notifyLine', { site: view.site, machine: view.machine, why: view.whyText });
}

type Listener = (view: HandoffView) => void;
const listeners = new Set<Listener>();
let queueKick: (() => void) | null = null;
let sweepTimer: NodeJS.Timeout | null = null;

/** The live view hears about status changes (a card's button ends a handoff a viewer has open). */
export function onHandoffChanged(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function emit(row: BrowserHandoffRow | null): void {
  if (!row) return;
  const view = toView(row);
  for (const listener of listeners) {
    try {
      listener(view);
    } catch (error) {
      console.warn('[browser-login] listener failed:', (error as Error)?.message || error);
    }
  }
}

/** Set at startup: sends queued turns now instead of on the next 30-second poll. */
export function setHandoffQueueKick(kick: (() => void) | null): void {
  queueKick = kick;
}

export function thisMachineName(): string {
  try {
    return readComputerInfo(appConfigDb, '').name;
  } catch {
    return 'this computer';
  }
}

const iso = (ms: number) => new Date(ms).toISOString();

export type CreateHandoffInput = {
  sessionId: string;
  userId: number | null;
  browser: 'aside' | 'chrome';
  tab?: string | null;
  site: string;
  why: string;
  tried?: string | null;
  reason?: string | null;
  runOptions?: Record<string, unknown>;
  machine?: string;
};

type Deps = { now?: () => number; notify?: (view: HandoffView, userId: number | null) => void };

function defaultNotify(view: HandoffView, userId: number | null): void {
  const owner = userId ?? userDb.getFirstUser()?.id ?? null;
  if (!owner) return;
  const lang = resolveUserLanguage(owner);
  const text = notificationText(view, lang);
  notifyUserIfEnabled({
    userId: owner,
    event: createNotificationEvent({
      provider: 'claude',
      sessionId: view.sessionId,
      kind: 'action_required',
      code: 'browser.login',
      meta: { text, site: view.site, machine: view.machine, whyText: view.whyText, handoffId: view.id },
      severity: 'warning',
      requiresUserAction: true,
      dedupeKey: `browser-login:${view.id}`,
    } as never),
  } as never);
}

export function createHandoff(input: CreateHandoffInput, deps: Deps = {}): HandoffView {
  const now = (deps.now ?? Date.now)();
  // One open request per session: a newer one replaces an older one still waiting.
  for (const open of browserHandoffsDb.listForSession(input.sessionId)) {
    if (open.status === 'waiting' || open.status === 'expired') {
      if (browserHandoffsDb.transition(open.id, [open.status], 'cancelled', iso(now), { finished: true })) emit(browserHandoffsDb.get(open.id));
    }
  }
  const row: BrowserHandoffRow = {
    id: crypto.randomUUID(),
    session_id: input.sessionId,
    user_id: input.userId,
    machine: (input.machine ?? thisMachineName()).slice(0, 80),
    browser: input.browser,
    tab: input.tab ? input.tab.slice(0, 2000) : null,
    site: input.site.trim().slice(0, 120),
    why: input.why.trim().slice(0, 240),
    tried: input.tried?.trim().slice(0, 300) || null,
    reason: input.reason?.trim().slice(0, 300) || null,
    run_options: JSON.stringify(input.runOptions ?? {}),
    status: 'waiting',
    created_at: iso(now),
    updated_at: iso(now),
    expires_at: iso(now + HANDOFF_TTL_MS),
    finished_at: null,
  };
  browserHandoffsDb.insert(row);
  const view = toView(row);
  try {
    (deps.notify ?? defaultNotify)(view, input.userId);
  } catch (error) {
    console.warn('[browser-login] notification failed:', (error as Error)?.message || error);
  }
  emit(row);
  return view;
}

/** Marks every waiting handoff whose 30 minutes are up as expired. */
export function sweepExpiredHandoffs(now: number = Date.now()): number {
  let count = 0;
  for (const row of browserHandoffsDb.listExpired(iso(now))) {
    if (browserHandoffsDb.transition(row.id, ['waiting'], 'expired', iso(now), { finished: false })) {
      count += 1;
      emit(browserHandoffsDb.get(row.id));
    }
  }
  return count;
}

export function getHandoff(id: string, now: number = Date.now()): HandoffView | null {
  sweepExpiredHandoffs(now);
  const row = browserHandoffsDb.get(id);
  return row ? toView(row) : null;
}

export function listHandoffs(sessionId: string, now: number = Date.now()): HandoffView[] {
  sweepExpiredHandoffs(now);
  return browserHandoffsDb.listForSession(sessionId).map(row => toView(row));
}

function move(id: string, to: BrowserHandoffStatus, now: number, extra: { expiresAt?: string; finished?: boolean } = {}): HandoffView | null {
  const changed = browserHandoffsDb.transition(id, fromStates(to), to, iso(now), extra);
  if (!changed) return null;
  const row = browserHandoffsDb.get(id);
  emit(row);
  return row ? toView(row) : null;
}

/** The user took the tab for this handoff (their time restarts: they are at it). */
export function markHandoffUser(id: string, now: number = Date.now()): HandoffView | null {
  return move(id, 'user', now, { expiresAt: iso(now + HANDOFF_TTL_MS) });
}

/** The user let go (cede, closed the viewer, lost the connection): still waiting, can open again. */
export function markHandoffWaiting(id: string, now: number = Date.now()): HandoffView | null {
  const row = browserHandoffsDb.get(id);
  if (!row || row.status !== 'user') return null;
  return move(id, 'waiting', now);
}

/** 시간이 지나 닫혔어요 · 다시 열기 — an expired handoff waits again for another 30 minutes. */
export function reopenHandoff(id: string, now: number = Date.now()): HandoffView | null {
  const row = browserHandoffsDb.get(id);
  if (!row || row.status !== 'expired') return null;
  return move(id, 'waiting', now, { expiresAt: iso(now + HANDOFF_TTL_MS) });
}

function readRunOptions(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

export type FinishResult =
  | { ok: true; handoff: HandoffView; queued: boolean }
  | { ok: false; code: 'not_found' | 'closed'; handoff: HandoffView | null };

/**
 * 다 했어요 / 안 할래요. Ends the handoff once (a second press, or the other
 * device's press, finds it closed) and queues the follow-up message for the session.
 */
export function finishHandoff(id: string, outcome: HandoffOutcome, options: { userId?: number | null; now?: number } = {}): FinishResult {
  const now = options.now ?? Date.now();
  sweepExpiredHandoffs(now);
  const before = browserHandoffsDb.get(id);
  if (!before) return { ok: false, code: 'not_found', handoff: null };
  // An expired one can still be finished: the user may have logged in just after the time ran out.
  const allowed: BrowserHandoffStatus[] = ['waiting', 'user', 'expired'];
  if (!allowed.includes(before.status)) return { ok: false, code: 'closed', handoff: toView(before) };
  const changed = browserHandoffsDb.transition(id, allowed, outcome, iso(now), { finished: true });
  const after = browserHandoffsDb.get(id);
  if (!changed || !after) return { ok: false, code: 'closed', handoff: after ? toView(after) : null };

  const userId = after.user_id ?? options.userId ?? userDb.getFirstUser()?.id ?? null;
  let queued = false;
  if (userId !== null && userId !== undefined) {
    const lang = resolveUserLanguage(Number(userId));
    const result = sessionDraftsDb.appendQueuedMessage(Number(userId), after.session_id, {
      content: continuationText(after.site, outcome, lang),
      options: readRunOptions(after.run_options),
      attachments: [],
    });
    queued = result !== null;
    if (!queued) console.warn('[browser-login] Could not queue the follow-up message (a slash command is waiting)', { handoff: id });
  }
  emit(after);
  if (queued) {
    try {
      queueKick?.();
    } catch (error) {
      console.warn('[browser-login] queue kick failed:', (error as Error)?.message || error);
    }
  }
  console.log('[browser-login] handoff finished', { handoff: id, outcome, queued });
  return { ok: true, handoff: toView(after), queued };
}

export function startHandoffExpiry(): void {
  if (sweepTimer) return;
  sweepTimer = setInterval(() => {
    try {
      sweepExpiredHandoffs();
    } catch (error) {
      console.warn('[browser-login] expiry sweep failed:', (error as Error)?.message || error);
    }
  }, SWEEP_INTERVAL_MS);
  sweepTimer.unref?.();
}

export function stopHandoffExpiry(): void {
  if (sweepTimer) clearInterval(sweepTimer);
  sweepTimer = null;
}
