/**
 * naru (M3, docs/specs/multi-machine.md §4): moving a project inside its
 * sidebar section.
 *
 * The section's display order is `projects.sort_order` (0, 1, 2 … per section,
 * see `sortProjects`). A move renumbers the whole section so the result is
 * exact even when some rows had no order yet, and only the rows whose number
 * actually changed are written back.
 */

import type { Project } from '@/shared/types';

export type ProjectOrderUpdate = { projectId: string; sortOrder: number };

/** One run of the sidebar list: the starred projects, or one section. */
export type SidebarGroup = { section: string | null; starred: boolean; projects: Project[] };

export type ReorderGroup = SidebarGroup & {
  /** Stable per section, so a dropped order survives a refetch. */
  key: string;
  /** False for the starred group, a lone row, or while a search filter hides rows. */
  reorderable: boolean;
};

/** Stable per run: the starred projects are one run, and each section appears once (`sortProjects`). */
export const groupKeyOf = (group: SidebarGroup): string =>
  group.starred ? 'starred' : `section:${group.section ?? ''}`;

/** The ids with `movedId` taken out and put back at `toIndex` — an index into the *other* ids. */
export const moveId = (ids: string[], movedId: string, toIndex: number): string[] => {
  const others = ids.filter((id) => id !== movedId);
  if (others.length === ids.length) {
    return ids;
  }
  const next = [...others];
  next.splice(Math.min(Math.max(toIndex, 0), others.length), 0, movedId);
  return next;
};

/**
 * Where the dragged row would land: the number of the section's other rows
 * whose middle the pointer has passed. A row that is not on screen counts as
 * below the pointer, so a missing measurement never moves anything.
 */
export const insertIndexAt = (pointerY: number, midpoints: number[]): number =>
  midpoints.filter((midpoint) => Number.isFinite(midpoint) && midpoint < pointerY).length;

export const sameOrder = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((id, index) => id === b[index]);

/** The same ids in any order? Only then may a stored order be applied to a group. */
export const sameMembers = (a: readonly string[], b: readonly string[]): boolean => {
  if (a.length !== b.length) {
    return false;
  }
  const seen = new Set(a);
  return b.every((id) => seen.has(id));
};

/** The section renumbered 0…n-1, minus the rows that already hold that number. */
export const orderUpdates = (
  ids: readonly string[],
  currentOrder: (projectId: string) => number | null,
): ProjectOrderUpdate[] =>
  ids
    .map((projectId, index) => ({ projectId, sortOrder: index }))
    .filter(({ projectId, sortOrder }) => currentOrder(projectId) !== sortOrder);
