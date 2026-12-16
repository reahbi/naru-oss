import { appConfigDb, sessionsDb, workLogDb } from '@/modules/database/index.js';
import type { SessionDigestRow, WorkLogRow } from '@/modules/database/index.js';
import { GATEWAY_ROUTE } from '@/modules/providers/list/claude/claude-gateway.js';
import { resolveOwnerLanguage } from '@/modules/user/user-language.js';

import { normalizeDomainList } from './preview-links.js';
import type { SummaryModel, SummaryRoute, SummaryUsage } from './summarizer.model.js';
import { buildSummaryInput, parseSummaryOutput } from './summarizer.prompt.js';

/**
 * naru (M10, docs/specs/flow.md §6): the summarizer — layer 2.
 *
 * When (§6.1): a session's turns are summarized together once it has been
 * quiet for `quietMinutes` (default 5), at once when it waits on the user
 * (question/approval, or the last reply ends by asking), and after 30 minutes
 * of unbroken work. Nothing runs on a fixed schedule. One call at a time.
 * M15 (deck.md §7): with `onFinish`, a finished turn is summarized FINISH_SETTLE_MS
 * after it ends instead of after the quiet period, so the deck strip shows the
 * summary while it still announces the finish.
 */

const FORCE_AFTER_MS = 30 * 60 * 1000;
/** M15: how long a finished turn waits for a follow-up (a resumed turn, the next ask) before its summary. */
export const FINISH_SETTLE_MS = 20 * 1000;
/** Activity older than this is history, not news: it is summarized when its day or session is opened (§5.5). */
const LIVE_WINDOW_MS = 60 * 60 * 1000;
const MAX_ATTEMPTS = 3;
/** A first summary of a long session reads its last turns only. */
const FIRST_SUMMARY_TURNS = 12;

/**
 * The flow settings (설정 > 작업). `previewDomains` (M11 §5.8) are the user's
 * extra hosts for result chips; the defaults (pages.dev, vercel.app,
 * netlify.app, ts.net) always count and are not stored.
 */
export type SummarizerSettings = { enabled: boolean; quietMinutes: number; route: SummaryRoute; previewDomains?: string[]; onFinish?: boolean };

const SETTINGS_KEY = 'flow.summarizer';
export const DEFAULT_SUMMARIZER_SETTINGS: SummarizerSettings = { enabled: true, quietMinutes: 5, route: 'subscription', previewDomains: [], onFinish: true };

export function readSummarizerSettings(): SummarizerSettings {
  try {
    const stored = JSON.parse(appConfigDb.get(SETTINGS_KEY) ?? '{}') as Partial<SummarizerSettings>;
    return normalizeSettings(stored);
  } catch {
    return { ...DEFAULT_SUMMARIZER_SETTINGS, previewDomains: [] };
  }
}

export function normalizeSettings(value: Partial<SummarizerSettings>): SummarizerSettings {
  const quiet = Number(value.quietMinutes);
  return {
    enabled: typeof value.enabled === 'boolean' ? value.enabled : DEFAULT_SUMMARIZER_SETTINGS.enabled,
    quietMinutes: Number.isFinite(quiet) && quiet >= 1 && quiet <= 60 ? Math.round(quiet) : DEFAULT_SUMMARIZER_SETTINGS.quietMinutes,
    route: value.route === GATEWAY_ROUTE ? GATEWAY_ROUTE : value.route === 'gemini' ? 'gemini' : 'subscription',
    previewDomains: normalizeDomainList(value.previewDomains),
    onFinish: typeof value.onFinish === 'boolean' ? value.onFinish : DEFAULT_SUMMARIZER_SETTINGS.onFinish,
  };
}

export function writeSummarizerSettings(value: Partial<SummarizerSettings>): SummarizerSettings {
  const next = normalizeSettings({ ...readSummarizerSettings(), ...value });
  appConfigDb.set(SETTINGS_KEY, JSON.stringify(next));
  return next;
}

export type Topic = { name: string; fromTurn: number; toTurn: number; line: string };

export type SummarizeResult =
  | { done: true; titleChanged: boolean; usage: SummaryUsage }
  | { done: false; reason: string };

export type SummarizerDependencies = {
  model: SummaryModel;
  settings?: () => SummarizerSettings;
  now?: () => number;
  /** A summary was saved (the flow view re-reads that session). */
  onSummarized?: (sessionId: string) => void;
  /** The session's title changed (the sidebar re-reads it). */
  onTitleChanged?: (sessionId: string) => void;
  /** The language the summary is asked in (its labels and length limits). Defaults to the owner's. */
  language?: () => unknown;
};

function parseTopics(value: string | null | undefined): Topic[] {
  try {
    const parsed = JSON.parse(value ?? '[]') as unknown;
    return Array.isArray(parsed) ? (parsed as Topic[]) : [];
  } catch {
    return [];
  }
}

/**
 * Title rule (§6.5): the first summary names the session; after that the name
 * moves only when the model says "the topic changed" twice in a row, so one
 * side question does not rename it. A forced re-title takes the new name.
 */
export function decideTitle(input: { previous: SessionDigestRow | null; proposed: string; topicChanged: boolean; force: boolean }): { title: string; changed: boolean; streak: number } {
  const current = input.previous?.title ?? null;
  if (!input.proposed) return { title: current ?? '', changed: false, streak: 0 };
  if (!current || input.force) return { title: input.proposed, changed: input.proposed !== current, streak: 0 };
  if (!input.topicChanged) return { title: current, changed: false, streak: 0 };
  const streak = (input.previous?.topic_change_streak ?? 0) + 1;
  if (streak >= 2) return { title: input.proposed, changed: input.proposed !== current, streak: 0 };
  return { title: current, changed: false, streak };
}

/** Topic groups for the session's flow (§8.4): a new group starts where the title changed. */
export function nextTopics(topics: Topic[], input: { title: string; titleChanged: boolean; firstTurn: number; lastTurn: number; line: string }): Topic[] {
  const list = topics.map((topic) => ({ ...topic }));
  const last = list[list.length - 1];
  if (!last || input.titleChanged) {
    list.push({ name: input.title, fromTurn: input.firstTurn, toTurn: input.lastTurn, line: input.line });
  } else {
    last.toTurn = input.lastTurn;
    last.line = input.line || last.line;
  }
  return list.slice(-20);
}

export function createSummarizer(dependencies: SummarizerDependencies) {
  const settings = dependencies.settings ?? readSummarizerSettings;
  const now = dependencies.now ?? Date.now;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const queue: Array<{ sessionId: string; force: boolean }> = [];
  const queued = new Set<string>();
  let running = false;
  let stopped = false;

  const clearTimer = (sessionId: string) => {
    const timer = timers.get(sessionId);
    if (timer) clearTimeout(timer);
    timers.delete(sessionId);
  };

  const pump = async () => {
    if (running || stopped) return;
    const next = queue.shift();
    if (!next) return;
    queued.delete(next.sessionId);
    running = true;
    try {
      await summarize(next.sessionId, { force: next.force });
    } catch (error) {
      console.warn('[flow] summary failed', { sessionId: next.sessionId, error: error instanceof Error ? error.message : String(error) });
    } finally {
      running = false;
      void pump();
    }
  };

  const enqueue = (sessionId: string, force = false) => {
    clearTimer(sessionId);
    if (queued.has(sessionId)) return;
    queued.add(sessionId);
    queue.push({ sessionId, force });
    void pump();
  };

  const schedule = (sessionId: string, at: number) => {
    clearTimer(sessionId);
    const timer = setTimeout(() => {
      timers.delete(sessionId);
      enqueue(sessionId);
    }, Math.max(0, at - now()));
    timer.unref?.();
    timers.set(sessionId, timer);
  };

  /**
   * Summarizes what is new in one session. `force` re-titles even when
   * nothing is new ([제목 다시 짓기], §6.5).
   */
  async function summarize(sessionId: string, { force = false } = {}): Promise<SummarizeResult> {
    const config = settings();
    if (!config.enabled && !force) return { done: false, reason: 'disabled' };
    const session = sessionsDb.getSessionById(sessionId);
    if (!session) return { done: false, reason: 'no session' };
    const previous = workLogDb.getDigest(sessionId);
    let turns = workLogDb.listTurnsAfter(sessionId, previous?.last_turn_index ?? -1, 40);
    if (turns.length === 0 && force) turns = workLogDb.listTurns(sessionId, 6);
    if (turns.length === 0) return { done: false, reason: 'nothing new' };
    if (!previous?.title && turns.length > FIRST_SUMMARY_TURNS) turns = turns.slice(-FIRST_SUMMARY_TURNS);

    const topics = parseTopics(previous?.topics);
    const lang = (dependencies.language ?? resolveOwnerLanguage)();
    const prompt = buildSummaryInput({
      title: previous?.title ?? session.custom_name ?? null,
      topic: topics[topics.length - 1]?.name ?? null,
      turns,
    }, lang);
    let result;
    try {
      result = await dependencies.model(prompt, config.route);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      workLogDb.recordSummaryFailure(sessionId, message);
      // §6.2: the turns keep their preview; try once more at the next quiet time.
      if ((previous?.attempts ?? 0) + 1 < MAX_ATTEMPTS) schedule(sessionId, now() + config.quietMinutes * 60_000);
      return { done: false, reason: message };
    }
    const output = parseSummaryOutput(result.output, turns.map((turn) => turn.turn_index), lang);
    if (!output) {
      workLogDb.recordSummaryFailure(sessionId, 'unusable model output');
      return { done: false, reason: 'unusable model output' };
    }

    const title = decideTitle({ previous, proposed: output.title, topicChanged: output.topicChanged, force });
    const last = turns[turns.length - 1];
    const digest: SessionDigestRow = {
      session_id: sessionId,
      title: title.title || null,
      status_line: output.status || null,
      next: output.next || null,
      waiting: output.waiting || null,
      topics: JSON.stringify(nextTopics(topics, { title: title.title, titleChanged: title.changed && Boolean(previous?.title), firstTurn: turns[0].turn_index, lastTurn: last.turn_index, line: output.status })),
      last_turn_index: Math.max(previous?.last_turn_index ?? -1, last.turn_index),
      topic_change_streak: title.streak,
      summarized_at: new Date(now()).toISOString(),
      attempts: 0,
      last_error: null,
      last_usage: JSON.stringify(result.usage),
      deck_head: output.deckHead || previous?.deck_head || null,
      deck_line: output.deckLine || previous?.deck_line || null,
    };
    const latest = workLogDb.getLastTurn(sessionId);
    // "Needs your confirmation" (§6.1 rule 2) only on a finished last turn the summary covered.
    const confirmTurn = output.waiting && latest && latest.turn_index === last.turn_index && latest.outcome === 'done' ? last.turn_index : null;
    workLogDb.saveSummary(
      sessionId,
      output.turns.map((turn) => ({ turn_index: turn.index, kind: turn.kind, head: turn.head, body: turn.body, topic_changed: output.topicChanged && turn.index === last.turn_index })),
      digest,
      confirmTurn,
    );
    // flow-risky (shadow): the model's own "asks a hard-to-undo decision" on the finished last turn — written only, read by nothing yet
    if (latest && latest.turn_index === last.turn_index && latest.outcome === 'done') workLogDb.setRiskyModel(sessionId, last.turn_index, output.risky);

    let titleChanged = false;
    if (title.changed && title.title) {
      titleChanged = sessionsDb.setCardTitle(sessionId, title.title) !== null;
      if (titleChanged) dependencies.onTitleChanged?.(sessionId);
    }
    dependencies.onSummarized?.(sessionId);
    return { done: true, titleChanged, usage: result.usage };
  }

  /**
   * Called after the work log took new rows for a session (§6.1). Decides
   * whether to summarize now, later (after the quiet period) or not at all.
   */
  function noteActivity(sessionId: string): void {
    const config = settings();
    if (!config.enabled || stopped) return;
    const last = workLogDb.getLastTurn(sessionId);
    if (!last || now() - Date.parse(last.ended_at) > LIVE_WINDOW_MS) return;
    const digest = workLogDb.getDigest(sessionId);
    const pending = workLogDb.listTurnsAfter(sessionId, digest?.last_turn_index ?? -1, 40);
    if (pending.length === 0) return;
    if (!last.summarized_at && isHandBack(last)) {
      enqueue(sessionId);
      return;
    }
    if (last.outcome === 'running' && now() - Date.parse(pending[0].started_at) > FORCE_AFTER_MS) {
      enqueue(sessionId);
      return;
    }
    if (config.onFinish && last.outcome === 'done') {
      schedule(sessionId, Date.parse(last.ended_at) + FINISH_SETTLE_MS);
      return;
    }
    schedule(sessionId, Date.parse(last.ended_at) + config.quietMinutes * 60_000);
  }

  /** The session waits on the user right now (a board event: question or approval). */
  function waitingNow(sessionId: string): void {
    if (!settings().enabled || stopped) return;
    enqueue(sessionId);
  }

  /** Summaries asked for by opening a day or a session (§5.5): only quiet sessions, at most `limit`. */
  function requestQuiet(sessionIds: string[]): void {
    if (!settings().enabled || stopped) return;
    for (const sessionId of sessionIds) enqueue(sessionId);
  }

  return {
    summarize,
    noteActivity,
    waitingNow,
    requestQuiet,
    /** Runs a summary now and waits for it (the [제목 다시 짓기] button). */
    async summarizeNow(sessionId: string, force = true): Promise<SummarizeResult> {
      clearTimer(sessionId);
      return summarize(sessionId, { force });
    },
    pendingCount: () => queue.length + (running ? 1 : 0),
    stop() {
      stopped = true;
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      queue.length = 0;
      queued.clear();
    },
  };
}

export type Summarizer = ReturnType<typeof createSummarizer>;

/** The turn hands work back to the user: an open question/approval, or a reply that ends by asking (§6.1). */
export function isHandBack(turn: Pick<WorkLogRow, 'outcome' | 'waiting' | 'asks_user'>): boolean {
  return turn.waiting === 'question' || turn.waiting === 'approval' || (turn.outcome === 'done' && Number(turn.asks_user) === 1);
}
