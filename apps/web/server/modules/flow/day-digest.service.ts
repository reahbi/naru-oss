import path from 'node:path';

import { appConfigDb, projectsDb, sessionsDb, workLogDb } from '@/modules/database/index.js';
import type { WorkLogRow } from '@/modules/database/index.js';

import type { ModelJob, SummaryModel, SummaryUsage } from './summarizer.model.js';
import type { SummarizerSettings } from './summarizer.service.js';

/**
 * naru (M10, docs/specs/flow.md §7): layer 3 — a day's digest of one project
 * and of this computer, made from the session summaries only (never from the
 * transcripts). A digest is made again only when its inputs changed (a newer
 * session summary, a new session); a past day is served as stored, and the
 * day before is fixed once after 04:00.
 */

export type DayRange = { date: string; from: string; to: string };

export type ProjectDigest = {
  sentence: string;
  waiting: Array<{ sessionId: string; text: string }>;
  sessions: Array<{ sessionId: string; lines: string[] }>;
  decisions: string[];
  outputs: string[];
};

export type ComputerDigest = {
  sentence: string;
  projects: Array<{ projectPath: string; line: string; waiting: string[] }>;
};

/** §9: the hub's "오늘 전체" — one sentence over the computers' own days, which are kept as they came. */
export type OverallDigest = {
  sentence: string;
  computers: Array<{ computerId: string | null; name: string; digest: ComputerDigest | null }>;
};

export type DigestScope = { kind: 'project'; projectPath: string } | { kind: 'computer' } | { kind: 'overall' } | { kind: 'topics' };

/**
 * The flow view's "주제별" (§7 나중 → 2026-11-03): the day's sessions grouped by
 * what they were about, across projects and computers.
 */
export type TopicsDigest = { topics: Array<{ name: string; line: string; sessionIds: string[] }> };

/** One session of the day as the topic grouping reads it (another computer's comes from its day list). */
export type TopicRow = { sessionId: string; title: string; projectName: string; computerName: string | null; line: string };

/** Another computer's day, as its own server made it (null when it has none or did not answer). */
export type RemoteComputerDay = { computerId: string; name: string; digest: ComputerDigest | null; madeAt: string | null };

export type DigestView<T> = {
  date: string;
  scope: string;
  digest: T | null;
  madeAt: string | null;
  /** Inputs changed since it was made (a newer one is being made when `building`). */
  stale: boolean;
  building: boolean;
};

const PROJECT_JOB: ModelJob = {
  system: `한 프로젝트에서 하루 동안 한 일을 세션 요약들로 정리한다. 사용자가 쓴 언어로, 프로젝트 이름은 빼고 쓴다.
- sentence: 오늘 무엇을 했고 어디까지 왔는지 2~3줄 한 문단.
- waiting: 사용자가 정하거나 확인해야 하는 것(세션마다 '기다리는 것'에서만, 없으면 빈 배열). sessionId를 그대로 쓴다.
- sessions: 세션마다 한 일 1~3줄(짧은 문장).
- decisions: 그날 정한 것(없으면 빈 배열). outputs: 결과물 — 커밋·배포·테스트 숫자(없으면 빈 배열).`,
  schema: {
    type: 'object', additionalProperties: false,
    required: ['sentence', 'waiting', 'sessions', 'decisions', 'outputs'],
    properties: {
      sentence: { type: 'string' },
      waiting: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['sessionId', 'text'], properties: { sessionId: { type: 'string' }, text: { type: 'string' } } } },
      sessions: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['sessionId', 'lines'], properties: { sessionId: { type: 'string' }, lines: { type: 'array', items: { type: 'string' } } } } },
      decisions: { type: 'array', items: { type: 'string' } },
      outputs: { type: 'array', items: { type: 'string' } },
    },
  },
};

const COMPUTER_JOB: ModelJob = {
  system: `한 컴퓨터에서 하루 동안 프로젝트별로 한 일을 정리한다. 사용자가 쓴 언어로 쓴다.
- sentence: 오늘 전체를 한 문장으로(프로젝트 이름은 써도 된다).
- projects: 주어진 프로젝트마다 projectPath를 그대로 쓰고, line은 오늘 한 일 한 줄, waiting은 사용자를 기다리는 것 짧게(없으면 빈 배열).`,
  schema: {
    type: 'object', additionalProperties: false,
    required: ['sentence', 'projects'],
    properties: {
      sentence: { type: 'string' },
      projects: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['projectPath', 'line', 'waiting'], properties: { projectPath: { type: 'string' }, line: { type: 'string' }, waiting: { type: 'array', items: { type: 'string' } } } } },
    },
  },
};

const OVERALL_JOB: ModelJob = {
  system: `여러 컴퓨터에서 하루 동안 한 일을 컴퓨터별 정리로 받아 오늘 전체를 한 문장으로 쓴다. 사용자가 쓴 언어로, 컴퓨터·프로젝트 이름은 써도 된다. 사용자를 기다리는 것이 있으면 문장 끝에 짧게 넣는다.`,
  schema: { type: 'object', additionalProperties: false, required: ['sentence'], properties: { sentence: { type: 'string' } } },
};

const TOPICS_JOB: ModelJob = {
  system: `하루 동안의 코딩 에이전트 세션들을 '무슨 일이었나'로 묶는다. 사용자가 쓴 언어로 쓴다.
- 같은 일(예: 배포, 음성, 흐름 화면, 결제)이면 프로젝트·컴퓨터가 달라도 한 주제로 묶는다.
- 주제는 2~10개. name은 10자 안팎 명사구, line은 그 주제에서 한 일 한 줄.
- sessionIds에는 주어진 세션 id를 그대로 쓴다. 모든 세션은 정확히 한 주제에 넣는다.`,
  schema: {
    type: 'object', additionalProperties: false, required: ['topics'],
    properties: {
      topics: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['name', 'line', 'sessionIds'], properties: { name: { type: 'string' }, line: { type: 'string' }, sessionIds: { type: 'array', items: { type: 'string' } } } } },
    },
  },
};
/** Topics are regrouped at most this often while the day goes on (new sessions wait in "새로 생긴 세션"). */
const TOPICS_MIN_GAP_MS = 10 * 60 * 1000;

const INPUT_MAX_CHARS = 8000;
const clip = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const strings = (value: unknown, max: number, count: number) => (Array.isArray(value) ? value.map((item) => clip(item, max)).filter(Boolean).slice(0, count) : []);

function parseList<T>(value: string | null | undefined): T[] {
  try {
    const parsed = JSON.parse(value ?? '[]') as unknown;
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

export function scopeKey(scope: DigestScope): string {
  return scope.kind === 'project' ? `project:${scope.projectPath}` : scope.kind;
}

/** The sessions of one day (optionally one project) and what the summaries say about them. */
function daySessions(range: DayRange, projectPath?: string) {
  return workLogDb.listSessionsBetween(range.from, range.to).flatMap((span) => {
    const session = sessionsDb.getSessionById(span.session_id);
    const sessionProject = session?.project_path ?? span.project_path;
    if (!session || !sessionProject || (projectPath && sessionProject !== projectPath)) return [];
    return [{ sessionId: span.session_id, projectPath: sessionProject, title: session.custom_name, digest: workLogDb.getDigest(span.session_id), turns: workLogDb.listTurnsBetween(span.session_id, range.from, range.to) }];
  });
}

/**
 * What a digest is made from, as a fingerprint: each session's last summary
 * (and, for a session not summarized yet, its last turn). Equal fingerprints
 * mean nothing new to say (§7 "새 세션 요약이 있을 때만").
 */
function markerOf(sessions: ReturnType<typeof daySessions>): string {
  return sessions.map((item) => `${item.sessionId}:${item.digest?.summarized_at ?? `t${item.turns[item.turns.length - 1]?.turn_index ?? -1}`}`).sort().join('|');
}

function turnLine(turn: WorkLogRow): string {
  const commits = parseList<{ subject: string }>(turn.commits).map((commit) => commit.subject);
  return `- ${turn.started_at.slice(11, 16)} ${turn.head ? `${turn.head}: ${turn.body ?? ''}` : turn.preview}${commits.length ? ` [커밋: ${commits.join(' / ')}]` : ''}`;
}

export function buildProjectInput(sessions: ReturnType<typeof daySessions>): string {
  const blocks = sessions.map((item) => {
    const lines = [`## 세션 ${item.sessionId} — ${item.digest?.title ?? item.title ?? '(제목 없음)'}`];
    if (item.digest?.status_line) lines.push(`상태: ${item.digest.status_line}`);
    if (item.digest?.next) lines.push(`다음: ${item.digest.next}`);
    if (item.digest?.waiting) lines.push(`기다리는 것: ${item.digest.waiting}`);
    lines.push(...item.turns.slice(-8).map(turnLine));
    return lines.join('\n');
  });
  const text = blocks.join('\n\n');
  return text.length > INPUT_MAX_CHARS ? text.slice(0, INPUT_MAX_CHARS) : text;
}

export function parseProjectDigest(raw: unknown, sessionIds: string[]): ProjectDigest | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const known = new Set(sessionIds);
  const sentence = clip(value.sentence, 400);
  if (!sentence) return null;
  return {
    sentence,
    waiting: (Array.isArray(value.waiting) ? value.waiting : [])
      .map((item) => item as Record<string, unknown>)
      .filter((item) => known.has(item.sessionId as string))
      .map((item) => ({ sessionId: item.sessionId as string, text: clip(item.text, 160) }))
      .filter((item) => item.text),
    sessions: (Array.isArray(value.sessions) ? value.sessions : [])
      .map((item) => item as Record<string, unknown>)
      .filter((item) => known.has(item.sessionId as string))
      .map((item) => ({ sessionId: item.sessionId as string, lines: strings(item.lines, 160, 3) })),
    decisions: strings(value.decisions, 160, 8),
    outputs: strings(value.outputs, 160, 8),
  };
}

export function parseComputerDigest(raw: unknown, projectPaths: string[]): ComputerDigest | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const known = new Set(projectPaths);
  const sentence = clip(value.sentence, 300);
  if (!sentence) return null;
  return {
    sentence,
    projects: (Array.isArray(value.projects) ? value.projects : [])
      .map((item) => item as Record<string, unknown>)
      .filter((item) => known.has(item.projectPath as string))
      .map((item) => ({ projectPath: item.projectPath as string, line: clip(item.line, 160), waiting: strings(item.waiting, 120, 4) })),
  };
}

const projectName = (projectPath: string) => projectsDb.getProjectPath(projectPath)?.custom_project_name || path.basename(projectPath);

export type DayDigestDependencies = {
  model: SummaryModel;
  settings: () => SummarizerSettings;
  /** Today's range, for "is this a past day?" */
  today: () => DayRange;
  /** A digest was (re)made: the flow view re-reads it. */
  onDigest?: (scope: string, date: string) => void;
  /** The hub: the other computers' days (their own servers make them). Absent or empty off the hub. */
  remoteDays?: (date: string) => Promise<RemoteComputerDay[]>;
  /** This computer's name, for the overall digest. */
  localName?: () => string;
  /** The hub: the other computers' sessions of the day, for the topic grouping. */
  remoteTopicRows?: (date: string) => Promise<TopicRow[]>;
};

export function parseTopics(raw: unknown, sessionIds: string[]): TopicsDigest | null {
  if (!raw || typeof raw !== 'object') return null;
  const known = new Set(sessionIds);
  const used = new Set<string>();
  const topics = (Array.isArray((raw as { topics?: unknown }).topics) ? (raw as { topics: unknown[] }).topics : [])
    .map((item) => item as Record<string, unknown>)
    .map((item) => ({
      name: clip(item.name, 40),
      line: clip(item.line, 160),
      // A session goes to the first topic that names it.
      sessionIds: (Array.isArray(item.sessionIds) ? item.sessionIds : [])
        .filter((id): id is string => typeof id === 'string' && known.has(id) && !used.has(id) && Boolean(used.add(id))),
    }))
    .filter((topic) => topic.name && topic.sessionIds.length > 0);
  return topics.length ? { topics } : null;
}

export function createDayDigests(dependencies: DayDigestDependencies) {
  const building = new Map<string, Promise<unknown>>();
  let chain: Promise<unknown> = Promise.resolve();

  /** One digest call at a time (separate from the turn summarizer's queue). */
  const serial = <T>(task: () => Promise<T>): Promise<T> => {
    const next = chain.then(task, task);
    chain = next.catch(() => undefined);
    return next;
  };

  async function makeOverall(range: DayRange, remotes: RemoteComputerDay[]): Promise<SummaryUsage | null> {
    const local = workLogDb.getDayDigest('computer', range.date);
    const localDigest = local ? (JSON.parse(local.data) as ComputerDigest) : null;
    const computers = [{ computerId: null, name: dependencies.localName?.() ?? 'This computer', digest: localDigest }, ...remotes.filter((item) => item.digest).map((item) => ({ computerId: item.computerId, name: item.name, digest: item.digest }))];
    const marker = [`local:${local?.made_at ?? '-'}`, ...remotes.map((item) => `${item.computerId}:${item.madeAt ?? '-'}`)].join('|');
    const withDays = computers.filter((item) => item.digest);
    let sentence = localDigest?.sentence ?? '';
    let usage: SummaryUsage | null = null;
    // One computer with a day: its sentence is already the day's; no call.
    if (withDays.length > 1) {
      const input = withDays.map((item) => `## ${item.name}\n${item.digest!.sentence}\n${item.digest!.projects.map((project) => `- ${projectName(project.projectPath)}: ${project.line}${project.waiting.length ? ` (기다리는 것: ${project.waiting.join(' / ')})` : ''}`).join('\n')}`).join('\n\n').slice(0, INPUT_MAX_CHARS);
      const result = await dependencies.model(input, dependencies.settings().route, OVERALL_JOB);
      sentence = clip((result.output as { sentence?: unknown } | null)?.sentence, 400);
      if (!sentence) throw new Error('unusable digest output');
      usage = result.usage;
    } else if (withDays.length === 1) {
      sentence = withDays[0].digest!.sentence;
    }
    if (!sentence) return null;
    const digest: OverallDigest = { sentence, computers };
    workLogDb.saveDayDigest({ scope: 'overall', date: range.date, data: JSON.stringify(digest), input_marker: marker, made_at: new Date().toISOString(), usage: usage ? JSON.stringify(usage) : null });
    return usage ?? { ms: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, costUsd: 0, route: dependencies.settings().route };
  }

  async function topicRows(range: DayRange): Promise<TopicRow[]> {
    const local = daySessions(range).map((item) => {
      const last = item.turns[item.turns.length - 1];
      return {
        sessionId: item.sessionId,
        title: item.digest?.title ?? item.title ?? '',
        projectName: projectName(item.projectPath),
        computerName: null,
        line: item.digest?.status_line ?? last?.head ?? last?.preview ?? '',
      };
    });
    const remote = (await dependencies.remoteTopicRows?.(range.date).catch(() => [])) ?? [];
    return [...local, ...remote];
  }

  async function makeTopics(range: DayRange): Promise<SummaryUsage | null> {
    const rows = await topicRows(range);
    if (rows.length === 0) return null;
    const input = rows.map((row) => `- [${row.sessionId}] ${row.computerName ? `${row.computerName} · ` : ''}${row.projectName} · ${row.title} — ${row.line}`).join('\n').slice(0, INPUT_MAX_CHARS);
    const result = await dependencies.model(input, dependencies.settings().route, TOPICS_JOB);
    const digest = parseTopics(result.output, rows.map((row) => row.sessionId));
    if (!digest) throw new Error('unusable topics output');
    workLogDb.saveDayDigest({ scope: 'topics', date: range.date, data: JSON.stringify(digest), input_marker: rows.map((row) => row.sessionId).sort().join('|'), made_at: new Date().toISOString(), usage: JSON.stringify(result.usage) });
    return result.usage;
  }

  async function make(scope: DigestScope, range: DayRange): Promise<SummaryUsage | null> {
    const key = scopeKey(scope);
    if (scope.kind === 'topics') return makeTopics(range);
    if (scope.kind === 'overall') {
      // The overall day stands on this computer's day: make that first when it is missing or old.
      const local = workLogDb.getDayDigest('computer', range.date);
      const sessions = daySessions(range);
      if (sessions.length > 0 && (!local || local.input_marker !== markerOf(sessions))) await make({ kind: 'computer' }, range).catch(() => null);
      return makeOverall(range, (await dependencies.remoteDays?.(range.date).catch(() => [])) ?? []);
    }
    if (scope.kind === 'project') {
      const sessions = daySessions(range, scope.projectPath);
      if (sessions.length === 0) return null;
      const result = await dependencies.model(buildProjectInput(sessions), dependencies.settings().route, PROJECT_JOB);
      const digest = parseProjectDigest(result.output, sessions.map((item) => item.sessionId));
      if (!digest) throw new Error('unusable digest output');
      workLogDb.saveDayDigest({ scope: key, date: range.date, data: JSON.stringify(digest), input_marker: markerOf(sessions), made_at: new Date().toISOString(), usage: JSON.stringify(result.usage) });
      return result.usage;
    }
    const sessions = daySessions(range);
    if (sessions.length === 0) return null;
    const projects = [...new Set(sessions.map((item) => item.projectPath))];
    // §7: the computer's day is made from the projects' days; a project without one yet lends its session titles.
    const input = projects.map((projectPath) => {
      const stored = workLogDb.getDayDigest(`project:${projectPath}`, range.date);
      const parsed = stored ? (JSON.parse(stored.data) as ProjectDigest) : null;
      const own = sessions.filter((item) => item.projectPath === projectPath);
      const lines = [`## ${projectName(projectPath)} (projectPath: ${projectPath})`];
      if (parsed) {
        lines.push(parsed.sentence);
        if (parsed.waiting.length) lines.push(`기다리는 것: ${parsed.waiting.map((item) => item.text).join(' / ')}`);
      } else {
        lines.push(...own.map((item) => `- ${item.digest?.title ?? item.title ?? ''}: ${item.digest?.status_line ?? item.turns[item.turns.length - 1]?.preview ?? ''}${item.digest?.waiting ? ` (기다리는 것: ${item.digest.waiting})` : ''}`));
      }
      return lines.join('\n');
    }).join('\n\n').slice(0, INPUT_MAX_CHARS);
    const result = await dependencies.model(input, dependencies.settings().route, COMPUTER_JOB);
    const digest = parseComputerDigest(result.output, projects);
    if (!digest) throw new Error('unusable digest output');
    workLogDb.saveDayDigest({ scope: key, date: range.date, data: JSON.stringify(digest), input_marker: markerOf(sessions), made_at: new Date().toISOString(), usage: JSON.stringify(result.usage) });
    return result.usage;
  }

  /** Makes a digest (queued, one at a time); concurrent asks for the same one share it. */
  function rebuild(scope: DigestScope, range: DayRange): Promise<SummaryUsage | null> {
    const key = `${scopeKey(scope)}@${range.date}`;
    const existing = building.get(key) as Promise<SummaryUsage | null> | undefined;
    if (existing) return existing;
    const job = serial(() => make(scope, range))
      .then((usage) => {
        if (usage) dependencies.onDigest?.(scopeKey(scope), range.date);
        return usage;
      })
      .finally(() => building.delete(key));
    building.set(key, job);
    return job;
  }

  /**
   * The stored digest, and a rebuild started in the background when its
   * inputs changed. A past day is never rebuilt on its own once stored.
   */
  function get<T>(scope: DigestScope, range: DayRange, { autoBuild = true } = {}): DigestView<T> {
    const key = scopeKey(scope);
    if (scope.kind === 'overall') return getOverall<T>(range, autoBuild);
    if (scope.kind === 'topics') return getTopics<T>(range, autoBuild);
    const stored = workLogDb.getDayDigest(key, range.date);
    const sessions = daySessions(range, scope.kind === 'project' ? scope.projectPath : undefined);
    const isPast = range.date < dependencies.today().date;
    const stale = sessions.length > 0 && (!stored || (!isPast && stored.input_marker !== markerOf(sessions)));
    let isBuilding = building.has(`${key}@${range.date}`);
    if (stale && autoBuild && dependencies.settings().enabled && !isBuilding) {
      void rebuild(scope, range).catch((error) => console.warn('[flow] day digest failed', { scope: key, date: range.date, error: error instanceof Error ? error.message : String(error) }));
      isBuilding = true;
    }
    return {
      date: range.date,
      scope: key,
      digest: stored ? (JSON.parse(stored.data) as T) : null,
      madeAt: stored?.made_at ?? null,
      stale,
      building: isBuilding,
    };
  }

  /**
   * The day's topics: made when missing, and regrouped while the day goes on
   * when sessions came or went — at most every 10 minutes. A past day keeps
   * what it has. Sessions not in a topic yet show under "새로 생긴 세션".
   */
  function getTopics<T>(range: DayRange, autoBuild: boolean): DigestView<T> {
    const stored = workLogDb.getDayDigest('topics', range.date);
    const isPast = range.date < dependencies.today().date;
    const local = daySessions(range).map((item) => item.sessionId);
    const knownLocal = new Set(stored?.input_marker.split('|') ?? []);
    const changed = !stored || local.some((id) => !knownLocal.has(id));
    const tooSoon = Boolean(stored && Date.now() - Date.parse(stored.made_at) < TOPICS_MIN_GAP_MS);
    // On the hub, other computers' new sessions are only seen by rebuilding; the same 10-minute gap applies.
    const stale = (!stored && (local.length > 0 || Boolean(dependencies.remoteTopicRows))) || (!isPast && !tooSoon && (changed || Boolean(dependencies.remoteTopicRows)));
    let isBuilding = building.has(`topics@${range.date}`);
    if (stale && autoBuild && dependencies.settings().enabled && !isBuilding) {
      void rebuild({ kind: 'topics' }, range).catch((error) => console.warn('[flow] topics failed', { date: range.date, error: error instanceof Error ? error.message : String(error) }));
      isBuilding = true;
    }
    return { date: range.date, scope: 'topics', digest: stored ? (JSON.parse(stored.data) as T) : null, madeAt: stored?.made_at ?? null, stale, building: isBuilding };
  }

  /**
   * The overall day: rebuilt (in the background) when this computer's day
   * changed or another computer's day is newer than the stored one.
   */
  function getOverall<T>(range: DayRange, autoBuild: boolean): DigestView<T> {
    const stored = workLogDb.getDayDigest('overall', range.date);
    const local = workLogDb.getDayDigest('computer', range.date);
    const sessions = daySessions(range);
    const isPast = range.date < dependencies.today().date;
    const localStale = sessions.length > 0 && (!local || (!isPast && local.input_marker !== markerOf(sessions)));
    const missing = !stored && (sessions.length > 0 || Boolean(dependencies.remoteDays));
    const stale = missing || (!isPast && (localStale || Boolean(stored && local && !stored.input_marker.startsWith(`local:${local.made_at}`)) || Boolean(stored && dependencies.remoteDays)));
    const key = `overall@${range.date}`;
    let isBuilding = building.has(key);
    // Remote days change without this computer knowing; on the hub the overall is re-checked at most every 5 minutes.
    const recentlyMade = stored && Date.now() - Date.parse(stored.made_at) < 5 * 60 * 1000 && !localStale && (!local || stored.input_marker.startsWith(`local:${local.made_at}`));
    if (stale && !recentlyMade && autoBuild && dependencies.settings().enabled && !isBuilding) {
      void rebuild({ kind: 'overall' }, range).catch((error) => console.warn('[flow] overall digest failed', { date: range.date, error: error instanceof Error ? error.message : String(error) }));
      isBuilding = true;
    }
    return { date: range.date, scope: 'overall', digest: stored ? (JSON.parse(stored.data) as T) : null, madeAt: stored?.made_at ?? null, stale: Boolean(stale && !recentlyMade), building: isBuilding };
  }

  return { get, rebuild };
}

export type DayDigests = ReturnType<typeof createDayDigests>;

const CLOSED_KEY = 'flow.dayClosed';

/**
 * §7 하루 마감: once past 04:00, the day before is summarized (its quiet
 * sessions first) and its digests are made one last time, then left alone.
 */
export async function closeDay(input: {
  range: DayRange;
  digests: DayDigests;
  summarize: (sessionId: string) => Promise<unknown>;
}): Promise<{ sessions: number; projects: number }> {
  if (appConfigDb.get(CLOSED_KEY) === input.range.date) return { sessions: 0, projects: 0 };
  const sessionIds = workLogDb.listUnsummarizedSessions(input.range.from, input.range.to, input.range.to, 40);
  for (const sessionId of sessionIds) {
    await input.summarize(sessionId).catch(() => undefined);
  }
  const projects = [...new Set(workLogDb.listSessionsBetween(input.range.from, input.range.to).map((span) => sessionsDb.getSessionById(span.session_id)?.project_path ?? span.project_path).filter((value): value is string => Boolean(value)))];
  for (const projectPath of projects) {
    await input.digests.rebuild({ kind: 'project', projectPath }, input.range).catch(() => undefined);
  }
  await input.digests.rebuild({ kind: 'computer' }, input.range).catch(() => undefined);
  appConfigDb.set(CLOSED_KEY, input.range.date);
  return { sessions: sessionIds.length, projects: projects.length };
}
