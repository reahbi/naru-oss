import { useEffect, useRef, useState } from 'react';

import {
  gearForVelocity,
  sampleSessionVelocity,
  type TokenRunnerGear,
} from '@/modules/chat/utils/tokenVelocityBus';

export type TokenVelocityState = {
  /** Smoothed real-time token burn rate (tokens/sec). */
  tokensPerSec: number;
  /** Accumulated tokens observed during the active turn. */
  turnTokens: number;
  /** Visual running gear derived from `tokensPerSec`. */
  gear: TokenRunnerGear;
};

const TICK_MS = 180;
/** Minimum gentle walking pace while the AI is busy thinking or waiting on a tool. */
const BUSY_FLOOR_TPS = 10;

/**
 * Samples the active session's live token velocity at ~5.5 Hz with exponential smoothing
 * so the runner cat accelerates smoothly during bursts and coasts gently to a stop.
 */
export function useTokenVelocity(
  sessionId: string | null | undefined,
  isProcessing: boolean,
): TokenVelocityState {
  const [state, setState] = useState<TokenVelocityState>({
    tokensPerSec: 0,
    turnTokens: 0,
    gear: 'idle',
  });
  const smoothedRef = useRef(0);

  useEffect(() => {
    smoothedRef.current = 0;
    setState({ tokensPerSec: 0, turnTokens: 0, gear: 'idle' });
  }, [sessionId]);

  useEffect(() => {
    if (!isProcessing && smoothedRef.current < 0.5) {
      return undefined;
    }

    const tick = () => {
      const { rawTokensPerSec, turnTokens } = sampleSessionVelocity(sessionId);
      const target = isProcessing
        ? Math.max(BUSY_FLOOR_TPS, rawTokensPerSec)
        : 0;

      // Faster attack when speeding up, softer coast when decelerating.
      const alpha = target > smoothedRef.current ? 0.42 : 0.24;
      let next = smoothedRef.current + (target - smoothedRef.current) * alpha;
      if (!isProcessing && next < 0.8) next = 0;
      smoothedRef.current = next;

      const rounded = Math.round(next);
      setState((prev) => {
        const gear = gearForVelocity(rounded);
        if (prev.tokensPerSec === rounded && prev.turnTokens === turnTokens && prev.gear === gear) {
          return prev;
        }
        return { tokensPerSec: rounded, turnTokens, gear };
      });
    };

    tick();
    const timer = window.setInterval(tick, TICK_MS);
    return () => window.clearInterval(timer);
  }, [sessionId, isProcessing]);

  return state;
}
