import { api } from '@/shared/api';
import { PROJECTS_CHANGED_EVENT } from '@/shared/naruComputer';
import type { Project, SessionWorkTree } from '@/shared/types';
import type { WorktreeStatus } from '@/shared/hooks/useWorktreeStatus';

/**
 * naru (2026-11-19): what the sidebar does with a worktree on the person's
 * behalf — start a conversation in one Claude made, and delete one the app
 * knows. Both end by asking for the project list again, which is where the
 * group they change is drawn from.
 */

async function readError(response: Response): Promise<string> {
  const payload = await response.json().catch(() => null);
  return payload?.error?.message || payload?.message || `HTTP ${response.status}`;
}

/**
 * Makes a worktree Claude went into a worktree of the app's: a project of its
 * own, nested in its repository, so a new conversation can start in its folder
 * and it gets the strip with merge and delete. It keeps the name the sidebar
 * already showed for it. One already registered is simply returned.
 *
 * The answer carries the link to the repository itself, so the new
 * conversation's screen knows it is in a worktree before the list comes back.
 */
export async function adoptWorktree(repository: Project, place: SessionWorkTree): Promise<Project> {
  const response = await api.worktrees.open(repository.projectId, place.path, `${repository.displayName} · ${place.name}`);
  if (!response.ok) {
    throw new Error(await readError(response));
  }
  const payload = await response.json().catch(() => null);
  const view = payload?.data?.project;
  if (!view?.projectId || !view?.fullPath) {
    throw new Error('no project in the answer');
  }
  window.dispatchEvent(new CustomEvent(PROJECTS_CHANGED_EVENT));
  return {
    ...view,
    isGitRoot: true,
    worktreeOf: { projectId: repository.projectId, branch: place.branch ?? null },
    computerId: repository.computerId,
    computerName: repository.computerName,
  } as Project;
}

/** What deleting a worktree would cost, said before the person confirms. */
export type WorktreeRemovalRisk = 'none' | 'unmerged' | 'unsaved' | 'unknown';

export function worktreeRemovalRisk(status: WorktreeStatus | null): WorktreeRemovalRisk {
  if (!status) return 'unknown';
  if (status.uncommittedCount > 0) return 'unsaved';
  if (status.ahead > 0 && !status.merged) return 'unmerged';
  return 'none';
}

/**
 * Deletes a worktree the app knows: its folder goes, its project moves to the
 * archive with its conversations. Unsaved edits go with the folder — the
 * confirmation says so — and work that was saved and not merged keeps its
 * branch by default unless `options.deleteBranch` explicitly asks to drop it.
 */
export async function removeWorktreeProject(
  worktree: Project,
  status: WorktreeStatus | null,
  options?: { deleteBranch?: boolean },
): Promise<void> {
  // The branch goes only when it holds nothing the original lacks, unless the
  // user explicitly ticked "also delete its branch".
  const holdsUnmergedWork = !status || (status.ahead > 0 && !status.merged);
  const deleteBranch = options?.deleteBranch ?? !holdsUnmergedWork;
  const response = await api.worktrees.remove(worktree.projectId, worktree.fullPath, {
    force: true,
    deleteBranch,
  });
  if (!response.ok) {
    throw new Error(await readError(response));
  }
  window.dispatchEvent(new CustomEvent(PROJECTS_CHANGED_EVENT));
}

/**
 * Deletes a linked worktree by path through its repository (works for both
 * Claude-created worktrees that are not registered as projects and app worktrees).
 */
export async function removeWorktreeAtPath(
  repository: Project,
  worktreePath: string,
  options?: { deleteBranch?: boolean },
): Promise<void> {
  const response = await api.worktrees.remove(repository.projectId, worktreePath, {
    force: true,
    deleteBranch: options?.deleteBranch ?? false,
  });
  if (!response.ok) {
    throw new Error(await readError(response));
  }
  window.dispatchEvent(new CustomEvent(PROJECTS_CHANGED_EVENT));
}
