import { useCallback, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';

import { computerScopedKey } from '@/shared/naruComputer';

/**
 * naru (2026-11-27): a divider inside the sidebar that can be dragged — the
 * project rail's width, the pinned "Working now / Recently finished" height.
 * The size is null until the user drags (the layout's own default applies),
 * is kept per browser once the drag ends, and a double-click on the divider
 * goes back to the default. The arrow keys move it in 16px steps.
 */

export const clampSize = (value: number, min: number, max: number): number =>
  Math.round(Math.min(Math.max(min, max), Math.max(min, value)));

const readSize = (key: string): number | null => {
  try {
    const value = Number(localStorage.getItem(key));
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
};

const writeSize = (key: string, value: number | null): void => {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, String(value));
  } catch {
    // Keep the drag working when storage is unavailable.
  }
};

type UseDragResizeArgs = {
  /** Storage name (made per computer). */
  name: string;
  axis: 'x' | 'y';
  min: number;
  /** The largest size now (it can depend on the space around the divider). */
  getMax: () => number;
  /** The size on screen when the drag starts and no size was set yet. */
  getCurrent: () => number;
};

export function useDragResize({ name, axis, min, getMax, getCurrent }: UseDragResizeArgs) {
  const key = computerScopedKey(name);
  const [size, setSize] = useState<number | null>(() => readSize(key));
  const origin = useRef<{ pointer: number; size: number } | null>(null);
  const latest = useRef<number | null>(size);

  const apply = useCallback((value: number | null, save: boolean) => {
    const next = value === null ? null : clampSize(value, min, getMax());
    latest.current = next;
    setSize(next);
    if (save) writeSize(key, next);
  }, [getMax, key, min]);

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    origin.current = { pointer: axis === 'x' ? event.clientX : event.clientY, size: latest.current ?? getCurrent() };
    document.body.style.userSelect = 'none';
  }, [axis, getCurrent]);

  const onPointerMove = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const start = origin.current;
    if (!start) return;
    const pointer = axis === 'x' ? event.clientX : event.clientY;
    apply(start.size + (pointer - start.pointer), false);
  }, [apply, axis]);

  const onPointerUp = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (!origin.current) return;
    origin.current = null;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    document.body.style.userSelect = '';
    writeSize(key, latest.current);
  }, [key]);

  const onKeyDown = useCallback((event: ReactKeyboardEvent<HTMLElement>) => {
    const back = axis === 'x' ? 'ArrowLeft' : 'ArrowUp';
    const forward = axis === 'x' ? 'ArrowRight' : 'ArrowDown';
    if (event.key !== back && event.key !== forward) return;
    event.preventDefault();
    apply((latest.current ?? getCurrent()) + (event.key === forward ? 16 : -16), true);
  }, [apply, axis, getCurrent]);

  const reset = useCallback(() => apply(null, true), [apply]);

  return {
    size,
    reset,
    handleProps: {
      role: 'separator' as const,
      'aria-orientation': (axis === 'x' ? 'vertical' : 'horizontal') as 'vertical' | 'horizontal',
      tabIndex: 0,
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel: onPointerUp,
      onKeyDown,
      onDoubleClick: reset,
    },
  };
}
