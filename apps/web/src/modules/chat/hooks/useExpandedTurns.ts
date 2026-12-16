import { useCallback, useState } from 'react';

/**
 * Which turn lines the user opened (naru M11 §5.1: the open state is remembered within the session).
 *
 * Kept per chat session for the life of the browser tab: leaving a session and
 * coming back, or the lazy rows unmounting off screen, does not fold a turn the
 * user opened. sessionStorage carries it over a reload of the same tab; when
 * storage is unavailable the in-memory copy still covers the tab's lifetime.
 */
const STORAGE_PREFIX = 'naru:turn-lines:';
const memory = new Map<string, Set<string>>();

function load(sessionKey: string): Set<string> {
  const known = memory.get(sessionKey);
  if (known) return new Set(known);
  try {
    const raw = window.sessionStorage.getItem(STORAGE_PREFIX + sessionKey);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    const keys = new Set(Array.isArray(parsed) ? parsed.filter((key): key is string => typeof key === 'string') : []);
    memory.set(sessionKey, keys);
    return new Set(keys);
  } catch {
    return new Set();
  }
}

function save(sessionKey: string, keys: Set<string>): void {
  memory.set(sessionKey, new Set(keys));
  try {
    window.sessionStorage.setItem(STORAGE_PREFIX + sessionKey, JSON.stringify([...keys]));
  } catch {
    // Private mode or a full quota: the in-memory copy is enough for this tab.
  }
}

export function useExpandedTurns(sessionId: string | null | undefined) {
  const sessionKey = sessionId || 'new';
  const [state, setState] = useState(() => ({ sessionKey, keys: load(sessionKey) }));
  // Another session's keys until the first toggle there re-keys the state;
  // reading them from the store meanwhile keeps the switch render-pure.
  const keys = state.sessionKey === sessionKey ? state.keys : load(sessionKey);

  const setExpanded = useCallback((turnKey: string, want: boolean | 'toggle') => {
    setState((current) => {
      const base = current.sessionKey === sessionKey ? current.keys : load(sessionKey);
      const expanded = want === 'toggle' ? !base.has(turnKey) : want;
      if (base.has(turnKey) === expanded) return current.sessionKey === sessionKey ? current : { sessionKey, keys: base };
      const next = new Set(base);
      if (expanded) next.add(turnKey);
      else next.delete(turnKey);
      save(sessionKey, next);
      return { sessionKey, keys: next };
    });
  }, [sessionKey]);

  // Stable, so memoized turn lines do not re-render when another one opens.
  const toggle = useCallback((turnKey: string) => setExpanded(turnKey, 'toggle'), [setExpanded]);

  return { expanded: keys, toggle, setExpanded };
}
