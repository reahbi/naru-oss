import { useEffect, useSyncExternalStore } from 'react';

import { useWebSocket } from '@/shared/context/WebSocketContext';
import { isOpen, mailboxApi, type MailboxView } from '@/modules/mailbox/api';

/**
 * naru (M16): one shared copy of the mailbox for the tab count, the sidebar's
 * per-project numbers and the mailbox screen. It refreshes when the hub says
 * `mailbox_updated` and, as a fallback, every minute while anything shows it.
 */
let snapshot: MailboxView | null = null;
let inflight: Promise<void> | null = null;
const listeners = new Set<() => void>();

const emit = () => listeners.forEach((listener) => listener());

export function refreshMailbox(): Promise<void> {
  if (inflight) return inflight;
  inflight = mailboxApi.view().then((next) => {
    if (next) {
      snapshot = next;
      emit();
    }
  }).finally(() => { inflight = null; });
  return inflight;
}

/** For tests and optimistic updates. */
export function setMailboxSnapshot(next: MailboxView | null): void {
  snapshot = next;
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1 && !snapshot) void refreshMailbox();
  return () => listeners.delete(listener);
}

const getSnapshot = () => snapshot;

export function useMailbox(): MailboxView | null {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** New to-dos, all projects or one project folder. */
export function useMailboxOpenCount(projectPath?: string | null): number {
  const view = useMailbox();
  if (!view) return 0;
  return view.items.filter((item) => isOpen(item) && (projectPath === undefined || item.projectPath === projectPath)).length;
}

/** Mounted once (by the tab bar): keeps the shared copy fresh. */
export function useMailboxLive(): void {
  const { subscribe: subscribeServer } = useWebSocket();
  useEffect(() => subscribeServer((event) => {
    if ((event as { kind?: string } | null)?.kind === 'mailbox_updated') void refreshMailbox();
  }), [subscribeServer]);
  useEffect(() => {
    void refreshMailbox();
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void refreshMailbox();
    }, 60_000);
    const onVisible = () => {
      if (typeof document === 'undefined' || !document.hidden) void refreshMailbox();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);
}

/** "Open the mailbox on this project" — the sidebar sets it, the workspace takes it. */
type Focus = { projectPath: string | null; at: number };
let focus: Focus | null = null;
const focusListeners = new Set<() => void>();
export const mailboxFocus = {
  set(projectPath: string | null) {
    focus = { projectPath, at: Date.now() };
    focusListeners.forEach((listener) => listener());
  },
  get: () => focus,
  subscribe(listener: () => void) {
    focusListeners.add(listener);
    return () => focusListeners.delete(listener);
  },
};
export function useMailboxFocus(): Focus | null {
  return useSyncExternalStore(mailboxFocus.subscribe, mailboxFocus.get, mailboxFocus.get);
}
