import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';

import { saveProjectOrder } from '@/modules/sidebar/utils/projectOrderApi';
import {
  groupKeyOf,
  insertIndexAt,
  moveId,
  orderUpdates,
  sameMembers,
  sameOrder,
} from '@/modules/sidebar/utils/projectReorder';
import type { ReorderGroup, SidebarGroup } from '@/modules/sidebar/utils/projectReorder';

type DragState = {
  key: string;
  draggedId: string;
  /** The section's ids in display order when the drag started. */
  ids: string[];
  pointerId: number;
  /** Where the pointer went down, so the row can be carried by the same amount. */
  startY: number;
  /** Index among the section's *other* ids — where the dragged row would land. */
  insertIndex: number;
};

export type ProjectReorder = {
  groups: ReorderGroup[];
  /** The row being dragged, and the row the insertion line sits above (null: below the last row). */
  drag: { draggedId: string; insertBeforeId: string | null } | null;
  onReorderPointerDown: (projectId: string, event: ReactPointerEvent) => void;
  onReorderKeyDown: (projectId: string, event: ReactKeyboardEvent) => void;
};

/** How close to the scroll container's edge the pointer auto-scrolls the list, and by how much per frame. */
const EDGE_PX = 56;
const SCROLL_STEP_PX = 10;

const rowSelector = (projectId: string): string =>
  `[data-naru-project-row="${projectId.replace(/["\\]/g, '\\$&')}"]`;

/**
 * The middle of a project's own row, not of the row plus its session list: an
 * expanded project is many times taller than a collapsed one, and dropping
 * next to it has to mean the same thing either way.
 */
const rowMidpoint = (projectId: string): number => {
  const row = document.querySelector(rowSelector(projectId));
  const header = row?.querySelector('[data-naru-project]') ?? row;
  if (!header) {
    return Number.POSITIVE_INFINITY;
  }
  const rect = header.getBoundingClientRect();
  return rect.top + rect.height / 2;
};

/**
 * Carries the dragged row with the pointer.
 *
 * Written straight to the element rather than through React state: it changes
 * on every pointer move, and the row is only lifted, never re-laid-out — the
 * drop is still decided by the other rows' middles, which do not move. Nothing
 * in the tree sets `style` on this element, so React never fights it.
 */
const liftRow = (projectId: string, offsetY: number) => {
  const row = document.querySelector(rowSelector(projectId));
  if (!(row instanceof HTMLElement)) {
    return;
  }
  row.style.transform = `translateY(${Math.round(offsetY)}px)`;
  row.style.position = 'relative';
  row.style.zIndex = '30';
  row.style.pointerEvents = 'none';
};

const dropRow = (projectId: string) => {
  const row = document.querySelector(rowSelector(projectId));
  if (row instanceof HTMLElement) {
    row.style.transform = '';
    row.style.position = '';
    row.style.zIndex = '';
    row.style.pointerEvents = '';
  }
};

const scrollParentOf = (element: Element | null): HTMLElement | null => {
  for (let node = element?.parentElement ?? null; node; node = node.parentElement) {
    const overflowY = window.getComputedStyle(node).overflowY;
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight) {
      return node;
    }
  }
  return null;
};

/**
 * naru: drag (or arrow-key) reordering of the projects inside one sidebar
 * section, saved as `sort_order`.
 *
 * Pointer events rather than HTML5 drag-and-drop, which does not exist on
 * touch — the phone is a first-class surface here (docs/specs/multi-machine.md
 * §8). The grip captures the pointer and sets `touch-action: none`, so a drag
 * started on it never scrolls the sidebar and never needs a long press.
 *
 * While a drag is in flight the rows stay where they are and an insertion line
 * shows the drop: rows differ in height by an order of magnitude once a project
 * is expanded, so reordering them under the finger would make the list jump.
 */
export function useProjectReorder({
  groups,
  enabled,
  onSaved,
}: {
  groups: SidebarGroup[];
  enabled: boolean;
  onSaved: () => void;
}): ProjectReorder {
  // The order the user just dropped, shown until the refetch reports it so the
  // list does not snap back for a render. It stops applying as soon as the
  // section stops arriving in the order it had when the drop happened — by then
  // either the save landed or something else changed the section, and in both
  // cases what the computers hold is newer than this.
  const [pending, setPending] = useState<{ key: string; before: string[]; ids: string[] } | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);

  const keyedGroups = useMemo<ReorderGroup[]>(
    () =>
      groups.map((group) => {
        const key = groupKeyOf(group);
        const ids = group.projects.map((project) => project.projectId);
        const applies = pending?.key === key
          && sameOrder(pending.before, ids)
          && sameMembers(pending.ids, ids);
        const projects = applies
          ? [...group.projects].sort(
              (a, b) => pending.ids.indexOf(a.projectId) - pending.ids.indexOf(b.projectId),
            )
          : group.projects;
        return {
          ...group,
          key,
          projects,
          reorderable: enabled && !group.starred && projects.length > 1,
        };
      }),
    [groups, pending, enabled],
  );

  // The order the computers report, which is what a dropped order is measured
  // against — not the order on screen, which may still be showing a drop whose
  // save has not come back yet.
  const rawOrders = useMemo(
    () => new Map(groups.map((group) => [groupKeyOf(group), group.projects.map((project) => project.projectId)])),
    [groups],
  );

  const sortOrders = useMemo(() => {
    const orders = new Map<string, number | null>();
    for (const group of groups) {
      for (const project of group.projects) {
        orders.set(project.projectId, typeof project.sortOrder === 'number' ? project.sortOrder : null);
      }
    }
    return orders;
  }, [groups]);

  // Handlers read the current groups through refs so they stay referentially
  // stable: every project row is memoized, and a new callback per render would
  // re-render the whole sidebar on each websocket session delta.
  const groupsRef = useRef(keyedGroups);
  const sortOrderRef = useRef(sortOrders);
  const rawOrderRef = useRef(rawOrders);
  useEffect(() => {
    groupsRef.current = keyedGroups;
    sortOrderRef.current = sortOrders;
    rawOrderRef.current = rawOrders;
  }, [keyedGroups, sortOrders, rawOrders]);

  const persist = useCallback(
    async (key: string, ids: string[]) => {
      try {
        await saveProjectOrder(orderUpdates(ids, (projectId) => sortOrderRef.current.get(projectId) ?? null));
        onSaved();
      } catch {
        // Nothing was saved, or only part of it was: drop the preview and let
        // the next refetch show whatever the computers actually hold.
        setPending((current) => (current?.key === key ? null : current));
        onSaved();
      }
    },
    [onSaved],
  );

  const groupFor = useCallback((projectId: string): ReorderGroup | null =>
    groupsRef.current.find(
      (group) => group.reorderable && group.projects.some((project) => project.projectId === projectId),
    ) ?? null, []);

  const dragRef = useRef<DragState | null>(null);
  const pointerYRef = useRef(0);
  const scrollerRef = useRef<HTMLElement | null>(null);
  const frameRef = useRef(0);
  const captureRef = useRef<{ element: Element; pointerId: number } | null>(null);

  const measure = useCallback((state: DragState, pointerY: number) => {
    liftRow(state.draggedId, pointerY - state.startY);
    const midpoints = state.ids
      .filter((id) => id !== state.draggedId)
      .map((id) => rowMidpoint(id));
    const insertIndex = insertIndexAt(pointerY, midpoints);
    if (insertIndex === state.insertIndex) {
      return;
    }
    const next = { ...state, insertIndex };
    dragRef.current = next;
    setDrag(next);
  }, []);

  const stopDrag = useCallback(() => {
    window.cancelAnimationFrame(frameRef.current);
    frameRef.current = 0;
    if (dragRef.current) {
      dropRow(dragRef.current.draggedId);
    }
    const capture = captureRef.current;
    if (capture && 'releasePointerCapture' in capture.element) {
      try {
        (capture.element as Element & { releasePointerCapture: (id: number) => void })
          .releasePointerCapture(capture.pointerId);
      } catch {
        // The pointer was already released (its row re-rendered, or the drag was cancelled).
      }
    }
    captureRef.current = null;
    scrollerRef.current = null;
    dragRef.current = null;
    setDrag(null);
  }, []);

  const finishDrag = useCallback(
    (cancelled: boolean) => {
      const state = dragRef.current;
      stopDrag();
      if (!state || cancelled) {
        return;
      }
      const ids = moveId(state.ids, state.draggedId, state.insertIndex);
      if (sameOrder(ids, state.ids)) {
        return;
      }
      setPending({ key: state.key, before: rawOrderRef.current.get(state.key) ?? state.ids, ids });
      void persist(state.key, ids);
    },
    [persist, stopDrag],
  );

  const isDragging = drag !== null;

  useEffect(() => {
    if (!isDragging) {
      return;
    }

    // One loop for both jobs: it scrolls the sidebar while the pointer rests
    // near an edge, and re-measures afterwards, because scrolling moves every
    // row under a pointer that has not itself moved.
    const tick = () => {
      const state = dragRef.current;
      if (!state) {
        return;
      }
      const scroller = scrollerRef.current;
      if (scroller) {
        const bounds = scroller.getBoundingClientRect();
        const speed = pointerYRef.current < bounds.top + EDGE_PX
          ? -SCROLL_STEP_PX
          : pointerYRef.current > bounds.bottom - EDGE_PX
            ? SCROLL_STEP_PX
            : 0;
        if (speed !== 0) {
          scroller.scrollTop += speed;
        }
      }
      measure(state, pointerYRef.current);
      frameRef.current = window.requestAnimationFrame(tick);
    };
    frameRef.current = window.requestAnimationFrame(tick);

    const onPointerMove = (event: PointerEvent) => {
      const state = dragRef.current;
      if (!state || event.pointerId !== state.pointerId) {
        return;
      }
      pointerYRef.current = event.clientY;
      measure(state, event.clientY);
    };
    const onPointerUp = (event: PointerEvent) => {
      if (dragRef.current && event.pointerId !== dragRef.current.pointerId) {
        return;
      }
      finishDrag(false);
    };
    const onPointerCancel = () => finishDrag(true);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        finishDrag(true);
      }
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.cancelAnimationFrame(frameRef.current);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isDragging, measure, finishDrag]);

  // A drag that outlives its component (the sidebar closes mid-drag) would keep
  // the captured pointer and the animation frame.
  useEffect(() => () => {
    window.cancelAnimationFrame(frameRef.current);
  }, []);

  const onReorderPointerDown = useCallback(
    (projectId: string, event: ReactPointerEvent) => {
      if (event.button > 0 || dragRef.current) {
        return;
      }
      const group = groupFor(projectId);
      if (!group) {
        return;
      }
      // The grip sits inside the row's own button: without this, pressing it
      // would also select and expand the project.
      event.preventDefault();
      event.stopPropagation();
      const element = event.currentTarget as Element & { setPointerCapture?: (id: number) => void };
      if (typeof element.setPointerCapture === 'function') {
        try {
          element.setPointerCapture(event.pointerId);
          captureRef.current = { element, pointerId: event.pointerId };
        } catch {
          // No capture (a synthetic pointer, or a stale id): window listeners still see the move.
        }
      }
      const ids = group.projects.map((project) => project.projectId);
      const state: DragState = {
        key: group.key,
        draggedId: projectId,
        ids,
        pointerId: event.pointerId,
        startY: event.clientY,
        insertIndex: ids.indexOf(projectId),
      };
      pointerYRef.current = event.clientY;
      scrollerRef.current = scrollParentOf(document.querySelector(rowSelector(projectId)));
      dragRef.current = state;
      setDrag(state);
    },
    [groupFor],
  );

  const moveBy = useCallback(
    (projectId: string, delta: number) => {
      const group = groupFor(projectId);
      if (!group) {
        return;
      }
      const ids = group.projects.map((project) => project.projectId);
      const target = ids.indexOf(projectId) + delta;
      if (target < 0 || target >= ids.length) {
        return;
      }
      const next = moveId(ids, projectId, target);
      setPending({ key: group.key, before: rawOrderRef.current.get(group.key) ?? ids, ids: next });
      void persist(group.key, next);
    },
    [groupFor, persist],
  );

  // The grip is focusable, so the order can be changed without a pointer at all
  // — and on a phone without dragging a row the length of the list.
  const onReorderKeyDown = useCallback(
    (projectId: string, event: ReactKeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
        return;
      }
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      moveBy(projectId, event.key === 'ArrowDown' ? 1 : -1);
    },
    [moveBy],
  );

  const dragView = useMemo(() => {
    if (!drag) {
      return null;
    }
    const others = drag.ids.filter((id) => id !== drag.draggedId);
    return {
      draggedId: drag.draggedId,
      insertBeforeId: drag.insertIndex < others.length ? others[drag.insertIndex] : null,
    };
  }, [drag]);

  return { groups: keyedGroups, drag: dragView, onReorderPointerDown, onReorderKeyDown };
}
