import type { Project, SessionWorkTree } from '@/shared/types';

export type WorktreeNesting = {
  /** The projects that keep a row of their own. */
  topLevel: Project[];
  /** Worktree projects drawn inside their repository, keyed by its projectId. */
  childrenByParent: Map<string, Project[]>;
};

/**
 * naru: splits the sidebar's projects into rows of their own and git worktrees
 * shown inside the repository they were made from.
 *
 * A worktree is nested only while its repository is one of the `visible` rows.
 * When a search hides the repository but matches the worktree, the worktree
 * stays a row of its own rather than vanishing with its parent.
 */
export function nestWorktreeProjects(
  projects: Project[],
  visible: Project[],
  options: { isFiltering?: boolean } = {},
): WorktreeNesting {
  const visibleIds = new Set(visible.map((project) => project.projectId));
  const childrenByParent = new Map<string, Project[]>();
  const nestedIds = new Set<string>();
  const source = options.isFiltering ? visible : projects;

  for (const project of source) {
    const parentId = project.worktreeOf?.projectId;
    if (!parentId || parentId === project.projectId || !visibleIds.has(parentId)) {
      continue;
    }
    const siblings = childrenByParent.get(parentId);
    if (siblings) {
      siblings.push(project);
    } else {
      childrenByParent.set(parentId, [project]);
    }
    nestedIds.add(project.projectId);
  }

  if (nestedIds.size === 0) {
    return { topLevel: visible, childrenByParent };
  }
  return {
    topLevel: visible.filter((project) => !nestedIds.has(project.projectId)),
    childrenByParent,
  };
}

const lastPathSegment = (value: string | undefined) =>
  (value ?? '').split(/[\\/]/).filter(Boolean).pop() ?? '';

/**
 * The worktree's name as shown under its repository. Worktree projects are
 * registered as "<repo> · <name>" so they read well in lists that are not
 * grouped; under the repository's own row the prefix would only repeat it.
 */
export function worktreeLabel(worktree: Project, repository: Project): string {
  const name = worktree.displayName ?? '';
  for (const prefix of [repository.displayName, lastPathSegment(repository.fullPath)]) {
    if (prefix && name.startsWith(`${prefix} · `)) {
      return name.slice(prefix.length + 3);
    }
  }
  return name;
}

/** Folder paths compared the way the file system does: either slash, no trailing one, any case on Windows drives. */
export function sameWorktreePath(a: string | undefined | null, b: string | undefined | null): boolean {
  const normalise = (value: string) => {
    const forward = value.replace(/\\/g, '/').replace(/\/+$/, '');
    return /^[a-z]:\//i.test(forward) ? forward.toLowerCase() : forward;
  };
  return Boolean(a && b) && normalise(a as string) === normalise(b as string);
}

/** A worktree Claude went into by itself: not a project, only a place several conversations work in. */
export type BorrowedWorktreeGroup<S> = {
  path: string;
  label: string;
  sessions: S[];
};

export type SessionsByWorktree<S> = {
  /** The repository's own conversations, as handed in when none moved. */
  original: S[];
  /** Conversations working in one of the app's worktree groups, keyed by that worktree's projectId. */
  intoWorktree: Map<string, S[]>;
  /** Claude's own worktrees that hold enough conversations to earn a heading. */
  borrowed: BorrowedWorktreeGroup<S>[];
};

/** A worktree of Claude's own gets a heading only when it gathers this many conversations. */
export const BORROWED_GROUP_MIN_SESSIONS = 2;

/**
 * naru: sorts a repository's conversations by the worktree they actually work
 * in (the server's `workTree` reading), so a conversation Claude branched off
 * on its own sits with that worktree like one started there.
 *
 * - A conversation working in one of the app's worktrees joins that group.
 * - A worktree Claude made by itself gets a heading of its own only once two
 *   conversations work there; a lone one stays under the original with its
 *   `⑂ name` tag, as a heading for one row would only lengthen the list.
 * - `placeOf` decides which reading counts (the caller holds it still while a
 *   conversation runs, so rows do not jump mid-turn).
 *
 * When nothing moves, `original` is the very array handed in.
 */
export function groupSessionsByWorktree<S>(
  sessions: S[],
  worktrees: Project[],
  placeOf: (session: S) => SessionWorkTree | null | undefined,
): SessionsByWorktree<S> {
  const intoWorktree = new Map<string, S[]>();
  const borrowedByPath = new Map<string, BorrowedWorktreeGroup<S>>();
  const placed = new Map<S, string>();

  for (const session of sessions) {
    const place = placeOf(session);
    if (!place?.path) continue;
    const appWorktree = worktrees.find((worktree) => sameWorktreePath(worktree.fullPath, place.path));
    if (appWorktree) {
      const list = intoWorktree.get(appWorktree.projectId);
      if (list) list.push(session); else intoWorktree.set(appWorktree.projectId, [session]);
      placed.set(session, appWorktree.projectId);
      continue;
    }
    const key = [...borrowedByPath.keys()].find((path) => sameWorktreePath(path, place.path)) ?? place.path;
    const group = borrowedByPath.get(key);
    if (group) group.sessions.push(session);
    else borrowedByPath.set(key, { path: place.path, label: place.name, sessions: [session] });
  }

  const borrowed = [...borrowedByPath.values()].filter((group) => group.sessions.length >= BORROWED_GROUP_MIN_SESSIONS);
  for (const group of borrowed) {
    for (const session of group.sessions) placed.set(session, group.path);
  }
  if (placed.size === 0) {
    return { original: sessions, intoWorktree, borrowed };
  }
  return { original: sessions.filter((session) => !placed.has(session)), intoWorktree, borrowed };
}
