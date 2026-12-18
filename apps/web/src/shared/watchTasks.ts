/**
 * naru (2026-12-16): a watch is not work — mirror of server/shared/watch-tasks.ts.
 *
 * A `Monitor` (including the artifact comment watch armed on every publish)
 * only waits for something to happen and is re-armed every 30 minutes, so it
 * can outlive the answer by hours. A session with nothing but watches left is
 * finished; the screens give it a small "watching" mark instead of "working".
 */
const WATCH_TASK_TYPE = /(?:^|_)monitor(?:_|$)/i;

export function isWatchTask(task: { taskType?: unknown } | null | undefined): boolean {
  return Boolean(task) && WATCH_TASK_TYPE.test(String(task?.taskType ?? ''));
}

/** The tasks that are real work: everything but watches. */
export function workTasks<T extends { taskType?: unknown }>(tasks: ReadonlyArray<T>): T[] {
  return tasks.filter((task) => !isWatchTask(task));
}

/** What a watch is waiting for, in a few words: the artifact comment watch gets a plain name. */
export function isArtifactCommentWatch(task: { description?: unknown }): boolean {
  return /live updates for artifact/i.test(String(task.description ?? ''));
}
