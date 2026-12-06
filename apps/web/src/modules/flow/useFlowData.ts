import { useCallback, useContext, useEffect, useRef, useState } from 'react';

import WebSocketContext, { useWebSocket } from '@/shared/context/WebSocketContext';
import { flowApi, type BriefingView, type ComputerDigest, type DigestView, type FlowDay, type FlowSessionDetail, type OverallDigest, type ProjectDigest, type TopicsDigest } from '@/modules/flow/api';

/**
 * naru (M10, specs/flow.md §8.10): the flow view's data, kept live by server
 * events — a turn (`session_upserted`, `card_updated`) refreshes the map; a
 * summary or digest (`flow_updated`) refreshes only what is shown.
 */

type ServerEvent = { kind?: string; sessionId?: string; digest?: string; date?: string };

function useServerEvents(handler: (event: ServerEvent) => void): void {
  const { subscribe } = useWebSocket();
  const latest = useRef(handler);
  useEffect(() => {
    latest.current = handler;
  });
  useEffect(() => subscribe((event) => latest.current(event as ServerEvent)), [subscribe]);
}

/** Same, for a hook that also renders outside the app's socket (the chat pane in isolation): no socket, no live updates. */
function useOptionalServerEvents(handler: (event: ServerEvent) => void): void {
  const socket = useContext(WebSocketContext);
  const subscribe = socket?.subscribe;
  const latest = useRef(handler);
  useEffect(() => {
    latest.current = handler;
  });
  useEffect(() => (subscribe ? subscribe((event) => latest.current(event as ServerEvent)) : undefined), [subscribe]);
}

/** Calls `run` at most once per `ms` while events keep coming. */
function useDebounced(run: () => void, ms: number): () => void {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef(run);
  useEffect(() => {
    latest.current = run;
  });
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  return useCallback(() => {
    if (timer.current) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      latest.current();
    }, ms);
  }, [ms]);
}

export function useFlowDay(date: string | null) {
  const [day, setDay] = useState<FlowDay | null>(null);
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    const next = await flowApi.day(date);
    if (next) setDay(next);
    setLoading(false);
  }, [date]);
  useEffect(() => {
    setLoading(true);
    void load();
  }, [load]);
  const refresh = useDebounced(() => void load(), 1500);
  useServerEvents((event) => {
    if (event.kind === 'session_upserted' || event.kind === 'card_updated' || event.kind === 'flow_updated') refresh();
  });
  return { day, loading, reload: load };
}

export function useFlowSession(sessionId: string | null) {
  const [detail, setDetail] = useState<FlowSessionDetail | null>(null);
  const load = useCallback(async () => {
    if (!sessionId) {
      setDetail(null);
      return;
    }
    const next = await flowApi.session(sessionId);
    setDetail((previous) => (next ?? (previous?.sessionId === sessionId ? previous : null)));
  }, [sessionId]);
  useEffect(() => {
    setDetail(null);
    void load();
  }, [load]);
  const refresh = useDebounced(() => void load(), 1000);
  useServerEvents((event) => {
    if (!sessionId) return;
    if ((event.kind === 'flow_updated' && event.sessionId === sessionId) || event.kind === 'session_upserted' || event.kind === 'card_updated') refresh();
  });
  return { detail, reload: load };
}

/**
 * naru (M11, everyday-flow §5.7): the work-log turns of the session the chat
 * shows, for its turn lines — title, stopped, preview chips. Read with
 * `summarize=0` (opening a chat never costs a summary) and again when that
 * session's summary, stop or list line changes.
 */
export function useChatFlowTurns(sessionId: string | null) {
  const [detail, setDetail] = useState<FlowSessionDetail | null>(null);
  const load = useCallback(async () => {
    if (!sessionId) {
      setDetail(null);
      return;
    }
    const next = await flowApi.sessionTurns(sessionId);
    setDetail((previous) => (next ?? (previous?.sessionId === sessionId ? previous : null)));
  }, [sessionId]);
  useEffect(() => {
    setDetail(null);
    void load();
  }, [load]);
  const refresh = useDebounced(() => void load(), 1200);
  useOptionalServerEvents((event) => {
    if (!sessionId || event.sessionId !== sessionId) return;
    if (event.kind === 'flow_updated' || event.kind === 'session_flow' || event.kind === 'session_upserted') refresh();
  });
  return { detail, reload: load };
}

function useDigest<T>(key: string | null, fetcher: () => Promise<DigestView<T> | null>, matches: (event: ServerEvent) => boolean) {
  const [view, setView] = useState<DigestView<T> | null>(null);
  const load = useCallback(async () => {
    if (!key) return;
    const next = await fetcher();
    if (next) setView(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => {
    setView(null);
    void load();
  }, [load]);
  useServerEvents((event) => {
    if (event.kind === 'flow_updated' && matches(event)) void load();
  });
  return { view, setView, reload: load };
}

export function useProjectDigest(projectId: string | null, projectPath: string | null, date: string | null) {
  return useDigest<ProjectDigest>(
    projectId && date ? `${projectId}@${date}` : null,
    () => flowApi.projectDigest(projectId!, date!),
    (event) => event.digest === `project:${projectPath}` && event.date === date,
  );
}

/** This computer's day (computerId null) or another computer's (through the hub). */
export function useComputerDigest(date: string | null, computerId: string | null = null) {
  return useDigest<ComputerDigest>(
    date ? `computer:${computerId ?? 'local'}@${date}` : null,
    () => flowApi.computerDigest(date!, computerId),
    (event) => !computerId && event.digest === 'computer' && event.date === date,
  );
}

/** The whole day: on the hub, over every computer (§9). */
export function useOverallDigest(date: string | null) {
  return useDigest<OverallDigest>(
    date ? `overall@${date}` : null,
    () => flowApi.overallDigest(date!),
    (event) => (event.digest === 'overall' || event.digest === 'computer') && event.date === date,
  );
}

/** The day's topics — fetched only while the "주제별" view is shown. */
export function useTopics(date: string | null, enabled: boolean) {
  return useDigest<TopicsDigest>(
    enabled && date ? `topics@${date}` : null,
    () => flowApi.topics(date!),
    (event) => event.digest === 'topics' && event.date === date,
  );
}

/**
 * The flow tab's "어제 정리" (2026-12-02): read when today's whole day is shown, and again
 * when the hub made the spoken briefing (`briefing_ready`) or yesterday's digest changed.
 */
export function useBriefingView(enabled: boolean) {
  const [view, setView] = useState<BriefingView | null>(null);
  const [loaded, setLoaded] = useState(false);
  const load = useCallback(async (fresh = false) => {
    if (!enabled) return;
    const next = await flowApi.briefingView(fresh);
    if (next) setView(next);
    setLoaded(true);
  }, [enabled]);
  useEffect(() => {
    void load();
  }, [load]);
  const refresh = useDebounced(() => void load(true), 3000);
  useServerEvents((event) => {
    if (!enabled) return;
    if (event.kind === 'briefing_ready') void load();
    else if (event.kind === 'flow_updated' && event.digest && view && event.date === view.yesterday) refresh();
  });
  return { view, loaded };
}
