/**
 * naru: the desktop app's quick-ask shortcut (Alt+Space, electron/naru/main.js).
 *
 * The desktop app dispatches QUICK_ASK_EVENT on the page; CommandPalette opens
 * in quick-ask mode and, on Enter, leaves the typed text here and starts a new
 * chat. The chat picks it up once the new chat for that project is on screen
 * and sends it.
 */
export const QUICK_ASK_EVENT = 'naru:quick-ask';

/** A quick ask runs without permission prompts, and its session keeps that mode. */
export const QUICK_ASK_PERMISSION_MODE = 'bypassPermissions' as const;

type PendingQuickAsk = { projectId: string; text: string; at: number };

// A text older than this was never picked up (the chat did not mount): drop it
// rather than send it into some later new chat.
const PENDING_TTL_MS = 30_000;

let pending: PendingQuickAsk | null = null;

export function setPendingQuickAsk(projectId: string, text: string) {
  pending = { projectId, text, at: Date.now() };
}

/** The text waiting for this project's new chat, removed as it is returned. */
export function takePendingQuickAsk(projectId: string | null | undefined): string | null {
  if (!pending || !projectId) return null;
  if (Date.now() - pending.at > PENDING_TTL_MS) {
    pending = null;
    return null;
  }
  if (pending.projectId !== projectId) return null;
  const { text } = pending;
  pending = null;
  return text;
}
