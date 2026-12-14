/**
 * naru (docs/specs/theme-pictures.md §4-D, §4-F, 2026-12-10): pictures being made for each
 * board, counted in memory. The board shows "그림 2장 만드는 중" and keeps [이대로 바꾸기]
 * shut while any is in progress; the server refuses /apply meanwhile. A job always ends
 * (finally), and one that somehow stays longer than the longest picture run is not counted.
 */
// Only a guard against a job that never ended through a bug: queue waits plus retries can take many minutes.
const LONGEST_MS = 40 * 60_000;
const jobs = new Map<string, Map<number, number>>();
let nextId = 1;

/** Starts counting one picture for a draft; call the returned function when it ends. */
export function startPictureJob(draftId: string, now: () => number = Date.now): () => void {
  const id = nextId++;
  const forDraft = jobs.get(draftId) ?? new Map<number, number>();
  forDraft.set(id, now());
  jobs.set(draftId, forDraft);
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    const current = jobs.get(draftId);
    current?.delete(id);
    if (current && !current.size) jobs.delete(draftId);
  };
}

/** Pictures in progress for a draft. */
export function runningPictures(draftId: string, now: () => number = Date.now): number {
  const forDraft = jobs.get(draftId);
  if (!forDraft) return 0;
  let count = 0;
  for (const [id, at] of forDraft) {
    if (now() - at > LONGEST_MS) forDraft.delete(id);
    else count += 1;
  }
  if (!forDraft.size) jobs.delete(draftId);
  return count;
}

/** Pictures that could not be made in the background (the board names them; the AI is not waiting for them). */
export type PictureFailure = { name: string; why: string; at: string };
const failures = new Map<string, PictureFailure[]>();

export function notePictureFailure(draftId: string, name: string, why: string, now: () => number = Date.now): void {
  const list = [...(failures.get(draftId) ?? []), { name: name.slice(0, 40), why: why.slice(0, 200), at: new Date(now()).toISOString() }].slice(-8);
  failures.set(draftId, list);
}

/** The last background failures of a board, newest last (within the last hour). */
export function recentPictureFailures(draftId: string, now: () => number = Date.now): PictureFailure[] {
  const list = (failures.get(draftId) ?? []).filter((entry) => now() - Date.parse(entry.at) < 60 * 60_000);
  if (list.length) failures.set(draftId, list); else failures.delete(draftId);
  return list;
}
