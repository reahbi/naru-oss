import { useCallback, useRef } from 'react';

import type { SessionWithProvider, SessionWorkTree } from '@/shared/types';

/**
 * naru: where a conversation is listed, by the worktree it works in, held
 * still while it runs.
 *
 * The server's reading of a conversation's worktree can change in the middle
 * of a turn (Claude branches off, works a few commands there). The row's
 * `⑂ name` tag follows at once, but moving the row itself into another group
 * while the user watches it would make it jump; it moves when the turn ends.
 * A conversation first seen while running is placed where it is now.
 */
export function useHeldWorkTrees() {
  const held = useRef(new Map<string, SessionWorkTree | null>());
  return useCallback((session: SessionWithProvider, running: boolean): SessionWorkTree | null => {
    const id = String(session.id);
    const now = session.workTree ?? null;
    if (running && held.current.has(id)) {
      return held.current.get(id) ?? null;
    }
    held.current.set(id, now);
    return now;
  }, []);
}
