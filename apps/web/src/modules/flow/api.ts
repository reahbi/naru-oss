import { authenticatedFetch } from '@/shared/api';

/** naru (M10, docs/specs/flow.md §8.10): what the flow API returns. */

/** M11 (everyday-flow §4): 'scheduled' = waiting for a schedule the user or Claude set. 'mine' is a question or approval only (§5.3). */
export type FlowStatus = 'mine' | 'running' | 'limit' | 'scheduled' | 'idle';
export type FlowWaiting = 'question' | 'approval' | 'confirm' | null;

export type FlowDaySession = {
  sessionId: string;
  provider: string;
  title: string | null;
  archived: boolean;
  projectPath: string | null;
  projectId: string | null;
  projectName: string | null;
  status: FlowStatus;
  waiting: FlowWaiting;
  turnCount: number;
  firstStartedAt: string;
  lastEndedAt: string;
  /** `ask`: the newest request on one line (servers before 2026-11-10 leave it out). */
  latest: { index: number; head: string | null; preview: string; ask?: string; endedAt: string; outcome: string } | null;
  next: string | null;
  waitingFor: string | null;
  /** The user marked it done ("완료·숨기기") and nothing happened since. */
  done?: boolean;
  /**
   * Screen only (2026-11-29): the session's own folder when it works in a git worktree — the
   * row is then filed under the repository's project, and this keeps where it really works.
   */
  workPath?: string | null;
  /** Another computer's session, through the Mac hub (step 5). */
  computerId?: string;
  computerName?: string;
};

export type FlowDay = { date: string; from: string; to: string; sessions: FlowDaySession[] };

export type FlowTurn = {
  index: number;
  startedAt: string;
  endedAt: string;
  ask: string;
  answer: string;
  preview: string;
  toolCount: number;
  files: string[];
  commits: Array<{ hash: string; subject: string }>;
  outcome: string;
  waiting: string | null;
  asksUser: boolean;
  kind: string | null;
  head: string | null;
  body: string | null;
  topicChanged: boolean | null;
  summarizedAt: string | null;
  /** M11 §5.7: the chat's transcriptAnchorId of the message that opened the turn (null for old rows). */
  anchor?: string | null;
  /** M11 §5.8: deploy/preview addresses the turn's replies named (at most 3). */
  links?: string[];
};

export type FlowTopic = { name: string; fromTurn: number; toTurn: number; line: string };

export type FlowSessionDetail = {
  sessionId: string;
  title: string | null;
  nameSource: string | null;
  projectPath: string | null;
  projectId: string | null;
  projectName: string | null;
  status: FlowStatus;
  waiting: FlowWaiting;
  done?: boolean;
  summary: { title: string | null; status: string | null; next: string | null; waiting: string | null; topics: FlowTopic[]; lastTurnIndex: number; summarizedAt: string | null } | null;
  turns: FlowTurn[];
};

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

/** The hub's whole day (§9): one sentence over each computer's own day. */
export type OverallDigest = {
  sentence: string;
  computers: Array<{ computerId: string | null; name: string; digest: ComputerDigest | null }>;
};

/** The day's sessions grouped by what they were about ("주제별"). */
export type TopicsDigest = { topics: Array<{ name: string; line: string; sessionIds: string[] }> };

export type DigestView<T> = { date: string; scope: string; digest: T | null; madeAt: string | null; stale: boolean; building: boolean };

/** `previewDomains` (M11 §5.8): hosts the user added for result chips, besides the built-in ones. */
/** `route` is 'subscription' or the stored value of this computer's model gateway; `gateway` is present only where one is set up. */
export type SummarizerSettings = { enabled: boolean; quietMinutes: number; route: string; previewDomains?: string[]; gateway?: { name: string; route: string } };

/** naru (M11, everyday-flow §5.9): the morning briefing — made on the hub at `time` (local HH:MM). */
export type BriefingSettings = { enabled: boolean; time: string; isHub?: boolean; nextAt?: string };
export type Briefing = { date: string; script: string; longScript: string; madeAt: string; audioUrl: string | null; audioLink: string | null; audioError: string | null };
/**
 * The flow tab's "어제 정리" (2026-12-02): the briefing's material for the screen, read now —
 * what each computer wrote about yesterday, most-worked projects first, plus today's spoken
 * briefing once the hub made it.
 */
export type BriefingView = {
  date: string;
  yesterday: string;
  readAt: string;
  yesterdaySentences: string[];
  projects: Array<{ name: string; computerName: string | null; line: string; activity: number }>;
  offline: string[];
  mine: Array<{ title: string | null; kind: 'question' | 'approval' | null; computerName: string | null }>;
  finishedOvernight: number;
  schedules: Array<{ at: string; content: string; computerName: string | null }>;
  briefing: (Briefing & { longAudioLink: string | null }) | null;
};

async function getJson<T>(url: string): Promise<T | null> {
  try {
    const response = await authenticatedFetch(url);
    return response.ok ? ((await response.json()) as T) : null;
  } catch {
    return null;
  }
}

async function postJson<T>(url: string, body: unknown, method = 'POST'): Promise<T | null> {
  try {
    const response = await authenticatedFetch(url, { method, body: JSON.stringify(body ?? {}) });
    return response.ok ? ((await response.json()) as T) : null;
  } catch {
    return null;
  }
}

/** 2026-11-29 (answering from the flow): what a session waits on, shaped by the server (flow.answer.ts). */
export type PendingOption = { label: string; description: string | null };
export type PendingView =
  | { kind: 'pick'; requestId: string; question: string; header: string | null; options: PendingOption[]; multi: boolean }
  | { kind: 'approval'; requestId: string; toolName: string; summary: string | null }
  | { kind: 'plan'; requestId: string; summary: string | null }
  | { kind: 'chat'; requestId: string; toolName: string };

/** Sends and says whether it went: `error` is the server's words, or null when the call failed outright. */
async function send(url: string, body: unknown): Promise<{ ok: boolean; error: string | null }> {
  try {
    const response = await authenticatedFetch(url, { method: 'POST', body: JSON.stringify(body ?? {}) });
    if (response.ok) return { ok: true, error: null };
    const json = (await response.json().catch(() => null)) as { error?: string } | null;
    return { ok: false, error: json?.error ?? null };
  } catch {
    return { ok: false, error: null };
  }
}

export const flowApi = {
  /** Old computers answer 404: the screen falls back to the chat. */
  pending: (sessionId: string) => getJson<{ pending: PendingView[] }>(`/api/flow/sessions/${encodeURIComponent(sessionId)}/pending`),
  answer: (sessionId: string, body: { requestId: string; choices?: string[]; text?: string; allow?: boolean }) => send(`/api/flow/sessions/${encodeURIComponent(sessionId)}/answer`, body),
  reply: (sessionId: string, content: string) => send(`/api/flow/sessions/${encodeURIComponent(sessionId)}/reply`, { content }),
  day: (date: string | null) => getJson<FlowDay>(`/api/flow/day${date ? `?date=${date}` : ''}`),
  session: (sessionId: string) => getJson<FlowSessionDetail>(`/api/flow/sessions/${encodeURIComponent(sessionId)}/turns`),
  /** The chat's read of the same turns (M11 §5.7): never asks for a summary. */
  sessionTurns: (sessionId: string) => getJson<FlowSessionDetail>(`/api/flow/sessions/${encodeURIComponent(sessionId)}/turns?summarize=0`),
  projectDigest: (projectId: string, date: string) => getJson<DigestView<ProjectDigest>>(`/api/flow/digest?scope=project&projectId=${encodeURIComponent(projectId)}&date=${date}`),
  /** This computer's day, or another computer's through the hub relay (/c/:id). */
  computerDigest: (date: string, computerId: string | null = null) => getJson<DigestView<ComputerDigest>>(`${computerId ? `/c/${encodeURIComponent(computerId)}` : ''}/api/flow/digest?scope=computer&date=${date}`),
  overallDigest: (date: string) => getJson<DigestView<OverallDigest>>(`/api/flow/digest?scope=overall&date=${date}`),
  rebuildProject: (projectId: string, date: string) => postJson<DigestView<ProjectDigest>>('/api/flow/digest/rebuild', { scope: 'project', projectId, date }),
  rebuildComputer: (date: string, computerId: string | null = null) => postJson<DigestView<ComputerDigest>>(`${computerId ? `/c/${encodeURIComponent(computerId)}` : ''}/api/flow/digest/rebuild`, { scope: 'computer', date }),
  rebuildOverall: (date: string) => postJson<DigestView<OverallDigest>>('/api/flow/digest/rebuild', { scope: 'overall', date }),
  retitle: (sessionId: string, reset = false) => postJson<{ done: boolean; title: string | null }>(`/api/flow/sessions/${encodeURIComponent(sessionId)}/retitle`, { reset }),
  topics: (date: string) => getJson<DigestView<TopicsDigest>>(`/api/flow/digest?scope=topics&date=${date}`),
  rebuildTopics: (date: string) => postJson<DigestView<TopicsDigest>>('/api/flow/digest/rebuild', { scope: 'topics', date }),
  setDone: (sessionId: string, done: boolean) => postJson<{ sessionId: string; done: boolean }>(`/api/flow/sessions/${encodeURIComponent(sessionId)}/done`, { done }),
  settings: () => getJson<SummarizerSettings>('/api/flow/settings'),
  saveSettings: (value: Partial<SummarizerSettings>) => postJson<SummarizerSettings>('/api/flow/settings', value, 'PUT'),
  briefing: (date?: string) => getJson<Briefing>(`/api/flow/briefing${date ? `?date=${date}` : ''}`),
  briefingView: (fresh = false) => getJson<BriefingView>(`/api/flow/briefing/view${fresh ? '?fresh=1' : ''}`),
  briefingSettings: () => getJson<BriefingSettings>('/api/flow/briefing/settings'),
  saveBriefingSettings: (value: Partial<BriefingSettings>) => postJson<BriefingSettings>('/api/flow/briefing/settings', value, 'PUT'),
};

/** The local calendar day `date` shifted by `days` (YYYY-MM-DD). */
export function shiftDate(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  const shifted = new Date(year, month - 1, day + days, 12);
  return `${shifted.getFullYear()}-${String(shifted.getMonth() + 1).padStart(2, '0')}-${String(shifted.getDate()).padStart(2, '0')}`;
}
