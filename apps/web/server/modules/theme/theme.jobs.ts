/**
 * naru (docs/specs/theme-pictures.md §4-D, §4-F, 2026-12-10): pictures being made for each
 * board, counted in memory with per-slot metadata so the board can render live skeleton cards
 * inside each slot and offer one-click retry on failed pictures.
 */
// Only a guard against a job that never ended through a bug: queue waits plus retries can take many minutes.
const LONGEST_MS = 40 * 60_000;

export type PictureJobInfo = { id: number; slot?: string; name?: string; startedAt: number };
const jobs = new Map<string, Map<number, PictureJobInfo>>();
let nextId = 1;

/** Starts tracking one picture for a draft; call the returned function when it ends. */
export function startPictureJob(
  draftId: string,
  meta?: { slot?: string; name?: string },
  now: () => number = Date.now,
): () => void {
  const id = nextId++;
  const forDraft = jobs.get(draftId) ?? new Map<number, PictureJobInfo>();
  forDraft.set(id, {
    id,
    ...(meta?.slot ? { slot: meta.slot } : {}),
    ...(meta?.name ? { name: meta.name.slice(0, 40) } : {}),
    startedAt: now(),
  });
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

/** Active picture jobs for a draft, with per-slot metadata. */
export function runningPictureJobs(draftId: string, now: () => number = Date.now): PictureJobInfo[] {
  const forDraft = jobs.get(draftId);
  if (!forDraft) return [];
  const active: PictureJobInfo[] = [];
  for (const [id, info] of forDraft) {
    if (now() - info.startedAt > LONGEST_MS) forDraft.delete(id);
    else active.push(info);
  }
  if (!forDraft.size) jobs.delete(draftId);
  return active;
}

/** Pictures in progress for a draft. */
export function runningPictures(draftId: string, now: () => number = Date.now): number {
  return runningPictureJobs(draftId, now).length;
}

/** Pictures that could not be made in the background (the board names them and offers retry). */
export type PictureFailure = { id: string; slot?: string; name: string; why: string; at: string; canRetry: boolean };
type StoredPictureFailure = PictureFailure & { retry?: () => void };
const failures = new Map<string, StoredPictureFailure[]>();
let nextFailId = 1;

export function notePictureFailure(
  draftId: string,
  name: string,
  why: string,
  optionsOrNow?: { slot?: string; retry?: () => void; now?: () => number } | (() => number),
): string {
  const opts = typeof optionsOrNow === 'function' ? { now: optionsOrNow } : (optionsOrNow ?? {});
  const now = opts.now ?? Date.now;
  const id = `f${nextFailId++}`;
  const entry: StoredPictureFailure = {
    id,
    ...(opts.slot ? { slot: opts.slot } : {}),
    name: name.slice(0, 40),
    why: why.slice(0, 200),
    at: new Date(now()).toISOString(),
    canRetry: typeof opts.retry === 'function',
    ...(opts.retry ? { retry: opts.retry } : {}),
  };
  const list = [...(failures.get(draftId) ?? []), entry].slice(-8);
  failures.set(draftId, list);
  return id;
}

/** The last background failures of a board, newest last (within the last hour). */
export function recentPictureFailures(draftId: string, now: () => number = Date.now): PictureFailure[] {
  const list = (failures.get(draftId) ?? []).filter((entry) => now() - Date.parse(entry.at) < 60 * 60_000);
  if (list.length) failures.set(draftId, list); else failures.delete(draftId);
  return list.map(({ retry: _retry, ...pub }) => pub);
}

/** Retries one recorded picture failure by id, removing it from the failure list. */
export function retryPictureFailure(draftId: string, failureId: string): boolean {
  const list = failures.get(draftId);
  if (!list) return false;
  const idx = list.findIndex((entry) => entry.id === failureId);
  if (idx === -1) return false;
  const [target] = list.splice(idx, 1);
  if (!list.length) failures.delete(draftId);
  if (!target.retry) return false;
  target.retry();
  return true;
}
