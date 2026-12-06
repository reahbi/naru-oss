/**
 * naru: after a key or the wheel moved to another session, bring that
 * session's row in the sidebar's project list into view. A click needs none of
 * this (the row is under the pointer), but Alt + wheel and the jump keys land
 * anywhere in a long list, and without it the highlight is off screen.
 */

/** How long to wait for the row: its project opens a render or two after the session is selected. */
const WAIT_FOR_ROW_MS = 800;
const RETRY_MS = 50;
/** The list moves once more when the session leaves "Finished" above it; look again after that. */
const SETTLE_MS = 350;
/** A project's name sticks to the top of the list while its sessions scroll under it. */
const STICKY_HEADER_PX = 44;
const EDGE_PX = 6;

const attributeValue = (value: string) => value.replace(/["\\]/g, '\\$&');

const sessionRow = (sessionId: string) =>
  document.querySelector<HTMLElement>(`[data-naru-project-row] a[href="/session/${attributeValue(sessionId)}"]`);

const projectRow = (projectId: string) =>
  document.querySelector<HTMLElement>(`[data-naru-project-row="${attributeValue(projectId)}"]`);

function scrollParent(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const overflowY = getComputedStyle(node).overflowY;
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight) return node;
  }
  return null;
}

/** Scrolls only when the row is not already in full view, and then to the middle of the list. */
function bringIntoView(row: HTMLElement, block: ScrollLogicalPosition) {
  const container = scrollParent(row);
  if (container) {
    const box = container.getBoundingClientRect();
    const rect = row.getBoundingClientRect();
    // A project row is the whole project: its top is what has to show.
    const bottom = block === 'start' ? Math.min(rect.bottom, rect.top + STICKY_HEADER_PX) : rect.bottom;
    const top = block === 'start' ? rect.top : rect.top - STICKY_HEADER_PX;
    if (top >= box.top - 1 && bottom <= box.bottom - EDGE_PX) return;
  }
  row.scrollIntoView?.({ block });
}

let timer: number | null = null;

/**
 * Shows where the selection went: the session's own row, or, when its project
 * is folded (by hand, or inside a folded section) and has no row to show, the
 * project's. Folded things stay folded. A later call replaces an earlier one,
 * so a fast wheel only ever chases the last session.
 */
export function revealSessionInSidebar(sessionId: string, projectId?: string | null) {
  if (typeof window === 'undefined') return;
  if (timer !== null) window.clearTimeout(timer);
  const giveUpAt = Date.now() + WAIT_FOR_ROW_MS;

  const look = (settling: boolean) => {
    timer = null;
    const row = sessionRow(sessionId);
    if (row) {
      bringIntoView(row, 'center');
      if (!settling) timer = window.setTimeout(() => look(true), SETTLE_MS);
      return;
    }
    if (!settling && Date.now() < giveUpAt) {
      timer = window.setTimeout(() => look(false), RETRY_MS);
      return;
    }
    const fallback = projectId ? projectRow(projectId) : null;
    if (fallback) bringIntoView(fallback, 'start');
  };
  timer = window.setTimeout(() => look(false), 0);
}
