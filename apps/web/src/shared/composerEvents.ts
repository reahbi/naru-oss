/**
 * naru (M17, docs/specs/side-view.md §15.4): text and files another part of the page puts
 * into a conversation's composer, to go with the person's next message (they still send
 * it themselves). A browser-pane memo is the first user.
 */
export const COMPOSER_ADD_EVENT = 'naru:composer-add';

export type ComposerAddDetail = {
  /** The conversation it is for; another conversation's composer ignores it. */
  sessionId: string;
  text?: string;
  files?: File[];
};

export function addToComposer(detail: ComposerAddDetail): void {
  window.dispatchEvent(new CustomEvent<ComposerAddDetail>(COMPOSER_ADD_EVENT, { detail }));
}
