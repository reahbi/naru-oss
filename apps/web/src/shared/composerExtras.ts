import { useSyncExternalStore, type ComponentType } from 'react';

/**
 * naru (M17, docs/specs/side-view.md §15.4): things another part of the page holds for
 * a conversation's next message without putting them in the composer's text — the side
 * view's memo batch is the first. The composer asks for them as it sends, shows their
 * chip above the text, and can be told to send from outside ([모두 보내기]).
 *
 * The chat module stays unaware of who provides them; the provider registers here.
 */

export type ComposerExtras = {
  /** The whole message text: what the person typed, plus the extras. */
  text: string;
  files: File[];
  /** Set by the composer once the message has gone (sent or queued). */
  delivered: boolean;
  /** Puts the extras back where they came from (the send did not happen). */
  restore: () => void;
  /** The message went with them (the composer calls this after `delivered`). */
  done: () => void;
};

export type ComposerExtrasSource = {
  take: (sessionId: string, typed: string) => ComposerExtras | null;
  /** How many things wait for this conversation (0 = nothing to show or send). */
  count: (sessionId: string) => number;
  subscribe: (listener: () => void) => () => void;
  /** Drawn above the composer's text while something waits. */
  Slot: ComponentType<ComposerSlotProps>;
};

export type ComposerSlotProps = { sessionId: string; onSend: () => void; disabled: boolean };

let source: ComposerExtrasSource | null = null;

export function provideComposerExtras(next: ComposerExtrasSource): void {
  source = next;
}

/** Takes what is waiting for this conversation (it is no longer waiting), or null. */
export function takeComposerExtras(sessionId: string | null | undefined, typed: string): ComposerExtras | null {
  if (!sessionId || !source) return null;
  return source.take(sessionId, typed);
}

export function composerSlot(): ComponentType<ComposerSlotProps> | null {
  return source?.Slot ?? null;
}

const noSubscribe = () => () => undefined;

export function useComposerExtrasCount(sessionId: string | null | undefined): number {
  return useSyncExternalStore(
    source?.subscribe ?? noSubscribe,
    () => (sessionId && source ? source.count(sessionId) : 0),
    () => 0,
  );
}

export const COMPOSER_SEND_EVENT = 'naru:composer-send';

/** Asks the conversation's composer to send now (its text, if any, and the extras). */
export function sendFromComposer(sessionId: string): void {
  window.dispatchEvent(new CustomEvent<{ sessionId: string }>(COMPOSER_SEND_EVENT, { detail: { sessionId } }));
}
