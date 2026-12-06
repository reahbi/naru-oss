import type {
  CreateAndOpenWorktreeResult,
  ForkSessionToWorktreeInput,
  ForkSessionToWorktreeResult,
  RemoveWorktreeInput,
  RemoveWorktreeResult,
  StartWorktreeInput,
  WorktreeSessionGateway,
} from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

/**
 * naru: continues a copy of a conversation in a worktree of its own, leaving
 * the conversation it was copied from — and the folder that one works in —
 * exactly as they are.
 *
 * A running conversation is never *moved* into a worktree: what it has edited
 * but not committed would stay behind in the original folder, with nothing left
 * working on it. A copy has no such half-done state of its own to lose.
 *
 * The worktree is made first so a conversation is never left pointing at a
 * folder that does not exist; if the copy then fails, the worktree — which
 * nothing has used yet — is removed again.
 */
export async function forkSessionToWorktree(
  input: ForkSessionToWorktreeInput,
  dependencies: {
    sessions: WorktreeSessionGateway;
    start: (input: StartWorktreeInput) => Promise<CreateAndOpenWorktreeResult>;
    removeWorktree: (input: RemoveWorktreeInput) => Promise<RemoveWorktreeResult>;
  },
): Promise<ForkSessionToWorktreeResult> {
  const { removeWorktree, sessions, start } = dependencies;

  const source = sessions.getSession(input.sessionId);
  if (!source) {
    throw new AppError(`Session "${input.sessionId}" was not found.`, {
      code: 'SESSION_NOT_FOUND',
      statusCode: 404,
    });
  }
  if (!source.projectPath) {
    throw new AppError('This session has no project folder to make a worktree from.', {
      code: 'SESSION_PROJECT_UNKNOWN',
      statusCode: 409,
    });
  }

  const worktree = await start({ projectPath: source.projectPath, label: source.name });

  try {
    const forked = await sessions.forkSession(input.sessionId, { projectPath: worktree.worktreePath });
    return {
      ...worktree,
      sessionId: forked.sessionId,
      sessionName: forked.sessionName,
      projectId: worktree.project.projectId,
    };
  } catch (forkError) {
    try {
      await removeWorktree({
        projectPath: source.projectPath,
        worktreePath: worktree.worktreePath,
        force: true,
        deleteBranch: worktree.createdBranch,
      });
    } catch (cleanupError) {
      console.warn(
        '[Worktrees] the conversation could not be copied and its unused worktree could not be removed:',
        cleanupError instanceof Error ? cleanupError.message : cleanupError,
      );
    }
    throw forkError;
  }
}
