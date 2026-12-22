import { readLinkedWorktree } from '@/shared/utils.js';

/**
 * naru: what a Claude turn running in a linked git worktree is told about it.
 *
 * The app's "merge into the original" button sends a one-line request; the
 * procedure it stands for lives here, in the system prompt, so it is the same
 * whether the request comes from the button, is typed, or is spoken from the
 * phone. Merging is left to Claude rather than done by the app because a
 * merge is only safe after things the app cannot judge: unsaved work has to be
 * committed, an overlap with the original resolved with both sides' intent in
 * mind, and the result checked before it lands.
 *
 * The one thing kept out of Claude's hands is deleting the worktree. It is the
 * session's own working directory, and removing it cannot be undone.
 *
 * Returns null when `cwd` is not the root of a linked worktree, or either side
 * is on a detached HEAD (there is then no branch to merge from or into).
 */
export async function buildWorktreeInstructions(
  cwd: string | null | undefined,
  options: { hasMergeTool?: boolean } = {},
): Promise<string | null> {
  if (!cwd) {
    return null;
  }

  const linked = await readLinkedWorktree(cwd);
  if (!linked || !linked.branch || !linked.baseBranch) {
    return null;
  }

  const { mainRoot, branch, baseBranch } = linked;
  const mergeStep = options.hasMergeTool
    ? `4. Merge into the original: call \`naru_tool({ action: "worktree.merge" })\` (or run \`git -C "${mainRoot}" merge --no-ff ${branch}\`). Never stash, reset, check out or otherwise touch uncommitted changes in the original; they belong to other conversations. If git refuses because of them, stop and report it.`
    : `4. Merge into the original: \`git -C "${mainRoot}" merge --no-ff ${branch}\`. Never stash, reset, check out or otherwise touch uncommitted changes in the original; they belong to other conversations. If git refuses because of them, stop and report it.`;
  return [
    '# Working in a git worktree',
    `This conversation runs in a linked git worktree at \`${cwd}\` on branch \`${branch}\`. The original checkout is \`${mainRoot}\` on branch \`${baseBranch}\`, and other conversations may be working there right now. Keep your edits inside this worktree.`,
    `If earlier parts of this conversation took place in the original checkout, file paths from then point there: use the same relative paths under this worktree instead. Edits made there that were never committed do not exist here.`,
    `When the user asks to merge this worktree into the original (for example "Merge this worktree into the original" or "원본에 합쳐 줘"), do exactly this, in order:`,
    '1. Commit any uncommitted work in this worktree with a short message that says what changed.',
    `2. Bring the original's latest commits here: \`git merge ${baseBranch}\` in this worktree. If files conflict, resolve them so that both sides' intent survives, then commit.`,
    '3. Run the checks or tests that cover what changed. If they fail, do not merge: stop and tell the user what failed.',
    mergeStep,
    '5. Tell the user in plain words what was merged. Do not delete this worktree or its branch; the user removes it from the app.',
  ].join('\n');
}
