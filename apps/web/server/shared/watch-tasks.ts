/**
 * naru (2026-12-16): a watch is not work.
 *
 * A `Monitor` — including the artifact comment watch the artifacts tool arms
 * on every publish ("live updates for artifact … (auto-armed on publish)") —
 * runs for 30 minutes at a time and is re-armed when it expires, so it can
 * outlive the answer by hours. It only waits for something to happen; the
 * work itself is done. Lists that say what a session is still *doing*
 * (running sessions, "Working now", the deck, the secretary) leave it out, and
 * the screens mark the session as watching instead.
 *
 * The CLI reports these with task types `monitor`, `monitor_mcp` and
 * `monitor_ws` (checked in the CLI build pinned by the SDK).
 */
const WATCH_TASK_TYPE = /(?:^|_)monitor(?:_|$)/i;

export function isWatchTask(task: { taskType?: unknown } | null | undefined): boolean {
  return Boolean(task) && WATCH_TASK_TYPE.test(String(task?.taskType ?? ''));
}

/** The tasks that are real work: everything but watches. */
export function workTasks<T extends { taskType?: unknown }>(tasks: ReadonlyArray<T>): T[] {
  return tasks.filter((task) => !isWatchTask(task));
}
