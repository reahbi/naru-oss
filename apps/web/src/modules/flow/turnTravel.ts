import { useSyncExternalStore } from 'react';

/**
 * naru (M11, everyday-flow §5.7 "왕복", "round trip"): the two one-shot requests between the
 * flow tab and the chat.
 *
 * - flow → chat: a turn row asks the chat to open its session scrolled to the
 *   turn's first message (`anchor`, the transcriptAnchorId the work log keeps;
 *   `startedAt` is the fallback for a turn logged without one).
 * - chat → flow: a turn line's "흐름에서 보기" asks the flow tab to show that
 *   session with the turn picked out.
 *
 * Each is a slot that holds the latest request until the receiving side takes
 * it, so a request made before the target screen mounted is not lost.
 */

export type TurnJump = { sessionId: string; anchor: string | null; startedAt: string | null };
export type FlowFocus = { sessionId: string; turnIndex: number | null; startedAt: string | null };

type Slot<T> = {
  get: () => T | null;
  set: (value: T) => void;
  /** Hands the request over once: later reads see nothing. */
  take: () => T | null;
  subscribe: (listener: () => void) => () => void;
};

function createSlot<T>(): Slot<T> {
  let value: T | null = null;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  return {
    get: () => value,
    set: (next) => {
      value = next;
      notify();
    },
    take: () => {
      const taken = value;
      if (taken !== null) {
        value = null;
        notify();
      }
      return taken;
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export const turnJumpSlot = createSlot<TurnJump>();
export const flowFocusSlot = createSlot<FlowFocus>();

export function useTurnJumpRequest(): TurnJump | null {
  return useSyncExternalStore(turnJumpSlot.subscribe, turnJumpSlot.get, turnJumpSlot.get);
}

export function useFlowFocusRequest(): FlowFocus | null {
  return useSyncExternalStore(flowFocusSlot.subscribe, flowFocusSlot.get, flowFocusSlot.get);
}

/** The flow day (04:00 to 04:00 local, flow.md §5.3) an instant belongs to, as YYYY-MM-DD. */
export function flowDayOf(iso: string, dayStartHour = 4): string | null {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return null;
  const shifted = new Date(time - dayStartHour * 60 * 60 * 1000);
  return `${shifted.getFullYear()}-${String(shifted.getMonth() + 1).padStart(2, '0')}-${String(shifted.getDate()).padStart(2, '0')}`;
}
