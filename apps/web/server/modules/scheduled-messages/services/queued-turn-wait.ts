/**
 * naru (2026-11-25): which background work a message queued "for when this
 * finishes" — and a voice reply / secretary report waiting for the real end —
 * waits for.
 *
 * It used to wait for any task, or skip only a fixed command/monitor list. A
 * backgrounded command, Monitor, or auto-armed artifact comment monitor can run
 * for as long as the process is held (30 minutes, re-armed by activity), so
 * queued messages and voice replies sat stuck for 30 minutes even after the
 * answer finished (observed 2026-12-03: artifact comment monitor delayed voice
 * reply by 31 minutes until the hold ceiling closed the process).
 *
 * Only agents and workflows report back with a work result of their own: those
 * are the tasks worth waiting for.
 */
const REPORTING_TASK_TYPE = /(?:^|_)agent$|(?:^|_)workflow$/i;

export function tasksHoldQueuedTurn(tasks: ReadonlyArray<{ taskType?: unknown; workflowName?: unknown } | null | undefined>): boolean {
  return tasks.some((task) => {
    if (!task) return false;
    if (typeof task.workflowName === 'string' && task.workflowName.length > 0) return true;
    return REPORTING_TASK_TYPE.test(String(task.taskType ?? ''));
  });
}
