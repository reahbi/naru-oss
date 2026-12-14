// naru (docs/specs/memory.md §5.1 · §5.5 · §5.6): which projects the daily tidy looks at, and the
// guard rails around it. Only projects whose memories changed or that had conversations since
// the last tidy; none → no model call. The first week only writes the journal ("만들기만").
// A project that fills the day's cap two days running is stopped (a runaway guard).
import crypto from 'node:crypto';

import { serializeMemory } from './memory.format.js';
import { localDay, type MemoryScope, type MemoryStore } from './memory.store.js';
import { tidyGlobal } from './memory.global.js';
import { readInstructionFiles } from './memory.instructions.js';
import { tidyProject, type TidyModel, type TidyProjectResult } from './memory.tidy.js';

export const DRY_RUN_DAYS = 7;

type ProjectState = { last?: string; fingerprint?: string; fullDays?: number; paused?: string | null };

/** What a project's memories look like now: any save, edit, forget or restore changes it. */
function fingerprint(store: MemoryStore, scope: MemoryScope): string {
  const hash = crypto.createHash('sha1');
  for (const m of store.list(scope)) hash.update(serializeMemory(m));
  for (const m of store.listForgotten(scope)) hash.update(`forgotten:${m.name}`);
  return hash.digest('hex').slice(0, 16);
}
export type TidyState = {
  firstDay?: string;
  projects?: Record<string, ProjectState>;
  /** What the last run did, for the "어제 정리" footnote (§4.6). */
  lastRun?: { day: string; dryRun: boolean; results: TidyProjectResult[]; global?: string[] };
  /** The last Sunday the global tidy ran. */
  lastGlobal?: string;
};

export type TidierDeps = {
  store: MemoryStore;
  model: TidyModel;
  /** Registered naru projects: id + folder. */
  projects: () => { projectId: string; projectPath: string }[];
  /** The user's own messages in this project's conversations since `sinceIso`, newest first. */
  userLines: (projectId: string, sinceIso: string) => Promise<{ day: string; text: string }[]>;
  /** Commit titles in the project since `sinceIso`, newest first. */
  commits: (projectPath: string, sinceIso: string) => Promise<string[]>;
  usage?: () => Record<string, Record<string, { uses: number; last: string }>>;
  now?: () => Date;
  /** Apply from the first day (tests, or NARU_MEMORY_TIDY_APPLY=1). */
  applyNow?: boolean;
  log?: (line: string) => void;
};

export function createMemoryTidier(deps: TidierDeps) {
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? ((line: string) => console.log(line));

  async function runOnce(): Promise<TidyState['lastRun']> {
    const t = now();
    const today = localDay(t);
    const state = deps.store.readState<TidyState>('tidy') as TidyState;
    const firstDay = state.firstDay ?? today;
    const ageDays = Math.round((Date.parse(today) - Date.parse(firstDay)) / 86_400_000);
    const dryRun = !deps.applyNow && ageDays < DRY_RUN_DAYS;
    const projects = { ...(state.projects ?? {}) };
    const known = new Map(deps.projects().map((p) => [p.projectId, p.projectPath]));
    const usage = deps.usage?.() ?? {};
    const results: TidyProjectResult[] = [];
    const journal: string[] = [];

    for (const projectId of deps.store.projectIds()) {
      const projectPath = known.get(projectId);
      if (!projectPath) continue;
      const ps: ProjectState = { ...(projects[projectId] ?? {}) };
      if (ps.paused) continue;
      const scope = { kind: 'project' as const, projectId };
      const active = deps.store.list(scope);
      if (!active.length) continue;
      const since = ps.last ?? new Date(t.getTime() - 86_400_000).toISOString();
      const changed = fingerprint(deps.store, scope) !== ps.fingerprint;
      const userLines = await deps.userLines(projectId, since).catch(() => []);
      if (!changed && userLines.length === 0) continue; // nothing happened: no model call
      const commits = await deps.commits(projectPath, since).catch(() => []);
      try {
        const result = await tidyProject({ store: deps.store, projectId, material: { userLines, commits, usage: usage[projectId] ?? {}, instructions: readInstructionFiles(projectPath) }, model: deps.model, dryRun, now: t });
        ps.last = t.toISOString();
        ps.fingerprint = fingerprint(deps.store, scope);
        ps.fullDays = result.full && result.applied.length > 0 ? (ps.fullDays ?? 0) + 1 : 0;
        if (!dryRun && (ps.fullDays ?? 0) >= 2) {
          ps.paused = today;
          result.paused = true;
          log(`[memory] ${projectId}: 이틀 연속 하루 상한을 채워 이 프로젝트의 정돈을 멈춤`);
        }
        const { prompt: _prompt, ops: _ops, ...summary } = result;
        results.push(summary);
        if (summary.applied.length || summary.paused) {
          journal.push(`## ${today} ${projectPath.split(/[\\/]/).pop()} (${projectId})${dryRun ? ' — 만들기만(첫 주)' : ''}`);
          journal.push(...summary.applied.map((line) => `- ${line}`));
          if (summary.paused) journal.push('- 이틀 연속 상한을 채워 정돈을 멈춤');
          journal.push('');
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        results.push({ projectId, ran: false, dryRun, applied: [], rejected: 0, full: false, error: message });
        log(`[memory] ${projectId} 정돈 실패(바뀐 것 없음): ${message}`);
      }
      projects[projectId] = ps;
    }

    // Sundays: facts several projects keep move to the global slot (§5.1).
    let global: string[] | undefined;
    let lastGlobal = state.lastGlobal;
    if (t.getDay() === 0 && lastGlobal !== today) {
      lastGlobal = today;
      try {
        // v2: the global tidy moves and removes project copies, so it only ever writes the journal.
        global = await tidyGlobal({ store: deps.store, projects: deps.projects(), model: deps.model, dryRun: true });
        if (global.length) journal.push(`## ${today} 전역 — 제안만`, ...global.map((line) => `- ${line}`), '');
      } catch (error) {
        log(`[memory] 전역 정돈 실패(바뀐 것 없음): ${error instanceof Error ? error.message : error}`);
      }
    }

    deps.store.journal(journal);
    const lastRun = { day: today, dryRun, results, ...(global ? { global } : {}) };
    deps.store.writeState('tidy', { ...state, firstDay, projects, lastRun, lastGlobal });
    return lastRun;
  }

  /** The user brought a project's tidy back (or a test): clear its stop. */
  function resume(projectId: string): void {
    const state = deps.store.readState<TidyState>('tidy') as TidyState;
    const projects = { ...(state.projects ?? {}) };
    projects[projectId] = { ...(projects[projectId] ?? {}), paused: null, fullDays: 0 };
    deps.store.writeState('tidy', { ...state, projects });
  }

  return { runOnce, resume };
}

export type MemoryTidier = ReturnType<typeof createMemoryTidier>;

export { userWordsOnly } from './memory.policy.js';
