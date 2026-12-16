/**
 * naru (M17, docs/specs/side-view.md §16): the rules that keep the side view from jumping
 * around while the AI works in several Aside tabs. Pure, so they are tested without a screen.
 */

/** After moving to a tab, stay at least this long before following to another one that is open. */
export const DWELL_MS = 3_000;
/** The shown tab counts as still being worked for this long: work going on in another tab does not take the view. */
export const BUSY_MS = 6_000;
/** A closed tab's last picture stays this long, waiting for the AI's next tab, before the "closed" screen. */
export const LINGER_MS = 15_000;

export type SteadyInput = {
  /** The tab on screen, or null before the first one. */
  shown: string | null;
  /** The tab the follow rule points at now. */
  wanted: string | null;
  /** False when the person picked `wanted` by hand. */
  follow: boolean;
  shownOpen: boolean;
  /** `wanted` has been on screen before in this panel. */
  seenBefore: boolean;
  switchedAt: number;
  /** When the AI last worked on the shown tab (0: never seen). */
  shownWorkedAt: number;
  now: number;
};

/** Which tab to show now, and after how long to ask again (null: no need). */
export function steadyTab(input: SteadyInput): { tab: string | null; againIn: number | null } {
  const { shown, wanted, now } = input;
  if (shown === wanted || !shown || !wanted || !input.follow || !input.shownOpen) return { tab: wanted, againIn: null };
  let until = input.switchedAt + DWELL_MS;
  // Two jobs at once: stay with the one on screen while it goes on. A tab never shown yet is worth a look.
  if (input.seenBefore) until = Math.max(until, input.shownWorkedAt + BUSY_MS);
  return now >= until ? { tab: wanted, againIn: null } : { tab: shown, againIn: until - now };
}

export type SideSource = 'real' | 'stream';

/**
 * The desktop app has two things to show: its own browser (`real`) and the AI's Aside tab
 * (`stream`). Aside work takes the view when the panel opens or nothing is being looked at;
 * it never pushes away a page the person has open in front of them.
 */
export function sourceOnOpen(input: { desktop: boolean; hand: SideSource | null; pages: number; streamedWork: boolean }): SideSource {
  if (!input.desktop) return 'stream';
  if (input.hand === 'real' && input.pages > 0) return 'real';
  return input.streamedWork ? 'stream' : 'real';
}

export function sourceOnAsideWork(input: { current: SideSource; hand: SideSource | null; pages: number }): SideSource {
  return input.current === 'real' && (input.pages > 0 || input.hand === 'real') ? 'real' : 'stream';
}

/** The AI started working in the app's own browser. */
export function sourceOnPaneWork(input: { hand: SideSource | null; streamedWork: boolean }): SideSource {
  return input.hand === 'stream' && input.streamedWork ? 'stream' : 'real';
}

/** What the person last chose in the [브라우저 | Aside] switch, per conversation, while the page lives. */
const hands = new Map<string, SideSource>();
export const handSource = (sessionId: string): SideSource | null => hands.get(sessionId) ?? null;
export const chooseSource = (sessionId: string, source: SideSource): void => void hands.set(sessionId, source);
