import { Suspense, lazy } from 'react';
import type { ComponentProps, ComponentType, JSX, ReactNode } from 'react';

/**
 * naru (startup-speed S7, 2026-12-02): a view that loads its code when it is
 * first shown. A module's index exports this in place of the view itself, so
 * callers keep importing from the index while the view's code (and what only
 * it uses — the editor, the terminal, settings…) stays out of the first screen.
 * Until the code arrives the view shows `fallback` (nothing, by default); that
 * is a moment, once, on first open.
 */
export function lazyView<T extends ComponentType<any>>(
  load: () => Promise<{ default: T }>,
  fallback: ReactNode = null,
): (props: ComponentProps<T>) => JSX.Element {
  const Lazy = lazy(load);
  function LazyView(props: ComponentProps<T>) {
    return (
      <Suspense fallback={fallback}>
        <Lazy {...props} />
      </Suspense>
    );
  }
  return LazyView;
}
