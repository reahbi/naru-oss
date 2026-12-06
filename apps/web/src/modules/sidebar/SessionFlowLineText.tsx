import { GitBranch } from 'lucide-react';
import type { TFunction } from 'i18next';

import type { SessionWorkTree } from '@/shared/types';
import { cn } from '@/shared/utils';
import { sessionFlowLine, type SessionFlow } from '@/modules/sidebar/utils/sessionFlowLine';

/**
 * naru: the worktree a conversation branched off into, at the start of its
 * line. Inline, so the row does not grow a line for it.
 */
function WorkTreeTag({ workTree, t }: { workTree: SessionWorkTree; t: TFunction }) {
  return (
    <span
      data-naru="session-row-worktree"
      title={t('sessions.workTreeHint', { name: workTree.name, branch: workTree.branch ?? '-', path: workTree.path })}
      className="mr-1 inline-flex max-w-[70%] items-center gap-0.5 align-bottom font-medium text-primary"
    >
      <GitBranch className="h-3 w-3 flex-shrink-0" aria-hidden />
      <span className="truncate">{workTree.name}</span>
    </span>
  );
}

/**
 * naru (M11, docs/specs/everyday-flow.md §5.2): "where has it got to" under a
 * sidebar session title — in the project lists and in the top "Working now" and
 * "Finished" groups alike. Wraps to two lines before it is cut; hovering shows
 * the whole line. "To decide" is orange, the rest muted. Draws nothing when the
 * server sent no `flow` (a computer on older code).
 *
 * A conversation working in another git worktree than its project folder gets
 * the worktree's name in front (`workTree`), on its own line when it has no flow.
 */
export default function SessionFlowLineText({ flow, workTree, currentTime, t, className }: {
  flow: unknown;
  workTree?: SessionWorkTree | null;
  currentTime: Date;
  t: TFunction;
  className?: string;
}) {
  const line = sessionFlowLine(flow as SessionFlow | undefined, currentTime, t);
  if (!line && !workTree) return null;
  return (
    <div
      data-naru="session-flow-line"
      data-flow-tone={line?.tone}
      className={cn(
        'mt-0.5 line-clamp-2 min-w-0 break-words text-[12.5px] leading-4',
        line?.tone === 'decide' ? 'text-orange-600 dark:text-orange-400' : 'text-muted-foreground',
        className,
      )}
      title={line?.text}
    >
      {workTree && <WorkTreeTag workTree={workTree} t={t} />}
      {line?.text}
    </div>
  );
}

/** Whether a session has a line to draw (the rows lay out differently without one). */
export const hasSessionFlowLine = (flow: unknown, currentTime: Date, t: TFunction) =>
  sessionFlowLine(flow as SessionFlow | undefined, currentTime, t) !== null;
