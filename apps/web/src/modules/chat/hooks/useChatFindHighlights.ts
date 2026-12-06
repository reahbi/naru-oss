import { useEffect } from 'react';
import type { RefObject } from 'react';

import { normalizeFindQuery } from '@/modules/chat/utils/chatFind';

/** Every occurrence on screen; the hit being looked at gets the second, stronger one. */
export const FIND_HIGHLIGHT = 'naru-find';
export const FIND_HIGHLIGHT_CURRENT = 'naru-find-current';

/** Anything marked with this attribute (the find panel itself) is not painted. */
export const FIND_UI_ATTRIBUTE = 'data-naru-find-ui';

/** A pathological query ("e") on a long rendered page should not stall the tab. */
const MAX_RANGES = 3000;

type HighlightRegistryLike = {
  set: (name: string, highlight: unknown) => void;
  delete: (name: string) => void;
};

function registry(): HighlightRegistryLike | null {
  const css = (globalThis as { CSS?: { highlights?: HighlightRegistryLike } }).CSS;
  const HighlightClass = (globalThis as { Highlight?: unknown }).Highlight;
  return css?.highlights && typeof HighlightClass === 'function' ? css.highlights : null;
}

function clear(highlights: HighlightRegistryLike) {
  highlights.delete(FIND_HIGHLIGHT);
  highlights.delete(FIND_HIGHLIGHT_CURRENT);
}

/**
 * Paints `query` in the rendered transcript with the CSS Custom Highlight API,
 * which marks text ranges without touching React's DOM. Rows mount and unmount
 * as they scroll near (lazy rows) and stream in, so it repaints on mutations.
 * Rows carrying `data-message-timestamp` equal to `currentTimestamp` are the
 * current hit's.
 */
export function useChatFindHighlights(
  containerRef: RefObject<HTMLElement>,
  query: string,
  currentTimestamp: string | null,
  active: boolean,
): void {
  useEffect(() => {
    const highlights = registry();
    const container = containerRef.current;
    if (!highlights) return undefined;
    const needle = normalizeFindQuery(query);
    if (!active || !needle || !container) {
      clear(highlights);
      return undefined;
    }

    const HighlightClass = (globalThis as unknown as { Highlight: new (...ranges: Range[]) => unknown }).Highlight;
    let frame = 0;

    const paint = () => {
      frame = 0;
      const all: Range[] = [];
      const current: Range[] = [];
      const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
        acceptNode: (node) => {
          const parent = node.parentElement;
          if (!parent || parent.closest(`[${FIND_UI_ATTRIBUTE}]`)) return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        },
      });
      while (walker.nextNode() && all.length + current.length < MAX_RANGES) {
        const node = walker.currentNode as Text;
        const lower = node.data.toLowerCase();
        let at = lower.indexOf(needle);
        if (at < 0) continue;
        const row = currentTimestamp
          ? node.parentElement?.closest('[data-message-timestamp]')
          : null;
        const isCurrent = Boolean(row && row.getAttribute('data-message-timestamp') === currentTimestamp);
        while (at >= 0) {
          const range = document.createRange();
          range.setStart(node, at);
          range.setEnd(node, Math.min(node.length, at + needle.length));
          (isCurrent ? current : all).push(range);
          at = lower.indexOf(needle, at + needle.length);
        }
      }
      highlights.set(FIND_HIGHLIGHT, new HighlightClass(...all));
      highlights.set(FIND_HIGHLIGHT_CURRENT, new HighlightClass(...current));
    };

    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(paint);
    };
    paint();
    const observer = new MutationObserver(schedule);
    observer.observe(container, { subtree: true, childList: true, characterData: true });

    return () => {
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
      clear(highlights);
    };
  }, [active, containerRef, currentTimestamp, query]);
}
