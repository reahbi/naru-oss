import type { Project } from '@/shared/types';

export type ProjectSelectionMetadata = Pick<
  Project,
  'projectId' | 'displayName' | 'fullPath' | 'path' | 'isStarred'
  // naru: the owning computer (M7, uploads and relays) and the kanban auto-complete switch.
  | 'computerId' | 'computerName' | 'autoCompleteCards'
  // naru: whether it is a git checkout and whose worktree it is (the strip above a worktree's chat).
  | 'isGitRoot' | 'worktreeOf'
  // naru (oss): true for the auto-seeded naru install folder project.
  | 'isInstallProject'
>;

const valuesMatch = (left: unknown, right: unknown): boolean => (
  Object.is(left, right) || JSON.stringify(left) === JSON.stringify(right)
);

/**
 * Keep the project object consumed by the main workspace independent from the
 * sidebar's paginated session list. Session-only updates stay in `projects`;
 * this selected value changes only when workspace metadata changes.
 */
export function mergeProjectSelectionMetadata(
  current: Project,
  incoming: ProjectSelectionMetadata,
): Project {
  if (current.projectId !== incoming.projectId) {
    return current;
  }

  const nextPath = incoming.path ?? current.path;
  const nextIsStarred = incoming.isStarred ?? current.isStarred;
  const nextComputerId = incoming.computerId ?? current.computerId;
  const nextComputerName = incoming.computerName ?? current.computerName;
  const nextAutoComplete = incoming.autoCompleteCards ?? current.autoCompleteCards;
  // `null` is an answer ("not a worktree"); only a payload that does not say keeps what was known.
  const nextIsGitRoot = incoming.isGitRoot ?? current.isGitRoot;
  const nextWorktreeOf = incoming.worktreeOf !== undefined ? incoming.worktreeOf : current.worktreeOf;
  const nextIsInstallProject = incoming.isInstallProject ?? current.isInstallProject;

  if (
    current.displayName === incoming.displayName
    && current.fullPath === incoming.fullPath
    && current.path === nextPath
    && current.isStarred === nextIsStarred
    && current.computerId === nextComputerId
    && current.computerName === nextComputerName
    && current.autoCompleteCards === nextAutoComplete
    && current.isGitRoot === nextIsGitRoot
    && current.isInstallProject === nextIsInstallProject
    && valuesMatch(current.worktreeOf, nextWorktreeOf)
  ) {
    return current;
  }

  return {
    ...current,
    displayName: incoming.displayName,
    fullPath: incoming.fullPath,
    path: nextPath,
    isStarred: nextIsStarred,
    computerId: nextComputerId,
    computerName: nextComputerName,
    autoCompleteCards: nextAutoComplete,
    isGitRoot: nextIsGitRoot,
    isInstallProject: nextIsInstallProject,
    worktreeOf: nextWorktreeOf,
  };
}
