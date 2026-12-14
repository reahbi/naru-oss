// naru (docs/specs/memory.md §4.1 · §4.4 · §5.1): what runs on its own.
// On start: bring in Claude memories for projects not done yet. Then every half hour: once a
// day, after 04:00 on this computer's clock, commit the memory folders (the nightly backup).
// The daily tidy (§5) runs on the same tick, before the commit.
import { importClaudeMemories, type ImportProject, type ImportResult } from './memory.import.js';
import type { MemoryTidier } from './memory.daily.js';
import { localDay, type MemoryStore } from './memory.store.js';

export const DAILY_HOUR = 4;

export type MemoryServiceOptions = {
  store: MemoryStore;
  /** naru projects the user registered (archived ones too): id + folder */
  projects: () => ImportProject[];
  claudeProjectsDir?: string;
  /** The daily tidy (§5), run before the day's backup commit. */
  tidier?: MemoryTidier | null;
  now?: () => Date;
  log?: (line: string) => void;
};

export function createMemoryService(options: MemoryServiceOptions) {
  const { store } = options;
  const now = options.now ?? (() => new Date());
  const log = options.log ?? ((line: string) => console.log(line));
  let timer: ReturnType<typeof setInterval> | null = null;

  async function importNow(): Promise<ImportResult> {
    const result = importClaudeMemories(store, options.projects(), { claudeProjectsDir: options.claudeProjectsDir, now });
    if (result.imported > 0) {
      log(`[memory] Claude 기억 ${result.imported}개를 프로젝트 ${result.folders}곳에 들여옴(건너뜀: 이미 있음 ${result.skippedExisting} · 막힘 ${result.skippedUnsafe} · 못 읽음 ${result.skippedUnreadable})`);
      await store.commit(`들여오기: Claude 기억 ${result.imported}개`);
    }
    return result;
  }

  /** Once a day after 04:00: commit. Returns true when it ran today's commit (even if nothing changed). */
  async function daily(): Promise<boolean> {
    const t = now();
    const today = localDay(t);
    if (t.getHours() < DAILY_HOUR) return false;
    const state = store.readState<{ lastDay: string }>('daily');
    if (state.lastDay === today) return false;
    // Mark the day first: a tidy that throws must not run again every half hour.
    store.writeState('daily', { lastDay: today });
    if (options.tidier) {
      try {
        const run = await options.tidier.runOnce();
        const changed = run?.results.filter((r) => r.applied.length).length ?? 0;
        if (run && run.results.length) log(`[memory] 매일 정돈${run.dryRun ? '(만들기만)' : ''}: 프로젝트 ${run.results.length}곳 살핌 · ${changed}곳 바뀜`);
      } catch (error) {
        log(`[memory] 매일 정돈 실패: ${error instanceof Error ? error.message : error}`);
      }
    }
    await store.commit(`매일 백업 ${today}`);
    return true;
  }

  return {
    importNow,
    daily,
    start() {
      if (timer) return;
      void importNow()
        .then(() => daily())
        .catch((error) => log(`[memory] 시작 작업 실패: ${error instanceof Error ? error.message : error}`));
      timer = setInterval(() => {
        void daily().catch(() => null);
      }, 30 * 60e3);
      timer.unref?.();
    },
    close() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}

export type MemoryService = ReturnType<typeof createMemoryService>;
