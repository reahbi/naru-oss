import { appConfigDb } from '@/modules/database/index.js';

/**
 * naru (M12, specs/handoff.md §5.4 D): background work (agents, commands,
 * workflows) lives in the Claude process, so a server restart cuts it off — and
 * until now it vanished without a word, leaving no way to tell "finished" from
 * "cut off". The user accepts the cut; naru only says it happened.
 *
 * While the server runs, the outstanding task list is kept in app_config on
 * every task start and end. At startup, whatever is still listed was cut off by
 * the stop and becomes a notice on that session. Nothing is run again.
 */
const OUTSTANDING_KEY = 'naru_background_work';
const NOTICES_KEY = 'naru_interrupted_work';
const NOTICE_KEPT_MS = 7 * 24 * 60 * 60 * 1000;

type TrackedTask = {
  taskId?: string;
  taskType?: string;
  description?: string;
  workflowName?: string;
  nested?: boolean;
};

export type InterruptedTask = { kind: 'agent' | 'command' | 'workflow' | 'task'; description: string };
export type InterruptedNotice = { sessionId: string; at: string; tasks: InterruptedTask[] };

let frozen = false;
let lastSaved: string | null = null;

function kindOf(task: TrackedTask): InterruptedTask['kind'] {
  if (task.workflowName || /workflow/i.test(task.taskType ?? '')) return 'workflow';
  if (task.taskType === 'local_agent' || task.taskType === 'remote_agent') return 'agent';
  if (task.taskType === 'local_bash') return 'command';
  return 'task';
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = appConfigDb.get(key);
    return raw ? JSON.parse(raw) as T : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    appConfigDb.set(key, JSON.stringify(value));
  } catch {
    // a notice is a courtesy; it must never break a run or the startup
  }
}

/**
 * Records what each session still has running. Tasks an agent started inside
 * its own transcript (`nested`) die with their agent, so only the session's own
 * are kept. Called by the Claude runtime whenever its task set changes.
 */
export function saveOutstandingWork(list: Array<{ sessionId: string; tasks: TrackedTask[] }>): void {
  if (frozen) return;
  const outstanding = list
    .map(({ sessionId, tasks }) => ({
      sessionId,
      tasks: tasks.filter((task) => !task.nested).map((task) => ({ kind: kindOf(task), description: String(task.description || task.workflowName || '').slice(0, 200) })),
    }))
    .filter((entry) => entry.tasks.length > 0);
  const json = JSON.stringify(outstanding);
  if (json === lastSaved) return;
  lastSaved = json;
  writeJson(OUTSTANDING_KEY, outstanding);
}

/**
 * Called as the server begins to stop: the processes it is about to end report
 * their tasks gone, and that must not erase the list the next start reads.
 */
export function freezeOutstandingWork(): void {
  frozen = true;
}

/** At startup: turns what the last run left outstanding into notices. Returns the new ones. */
export function collectInterruptedWork(now: Date = new Date()): InterruptedNotice[] {
  const left = readJson<Array<{ sessionId: string; tasks: InterruptedTask[] }>>(OUTSTANDING_KEY, []);
  writeJson(OUTSTANDING_KEY, []);
  lastSaved = '[]';
  frozen = false;
  const fresh: InterruptedNotice[] = (Array.isArray(left) ? left : [])
    .filter((entry) => entry && typeof entry.sessionId === 'string' && Array.isArray(entry.tasks) && entry.tasks.length > 0)
    .map((entry) => ({ sessionId: entry.sessionId, at: now.toISOString(), tasks: entry.tasks }));
  if (fresh.length === 0) return [];
  const kept = readNotices(now).filter((notice) => !fresh.some((entry) => entry.sessionId === notice.sessionId));
  writeJson(NOTICES_KEY, [...kept, ...fresh]);
  return fresh;
}

function readNotices(now: Date): InterruptedNotice[] {
  const notices = readJson<InterruptedNotice[]>(NOTICES_KEY, []);
  return (Array.isArray(notices) ? notices : []).filter((notice) => now.getTime() - Date.parse(notice.at) < NOTICE_KEPT_MS);
}

/** The notices still standing, for one session or all of them. */
export function listInterruptedWork(sessionId?: string | null, now: Date = new Date()): InterruptedNotice[] {
  const notices = readNotices(now);
  return sessionId ? notices.filter((notice) => notice.sessionId === sessionId) : notices;
}

/** The user has seen it (or the session moved on). */
export function dismissInterruptedWork(sessionId: string, now: Date = new Date()): boolean {
  const notices = readNotices(now);
  const kept = notices.filter((notice) => notice.sessionId !== sessionId);
  if (kept.length === notices.length) return false;
  writeJson(NOTICES_KEY, kept);
  return true;
}

/** For tests: forget the in-memory state between cases. */
export function resetInterruptedWorkForTest(): void {
  frozen = false;
  lastSaved = null;
}
