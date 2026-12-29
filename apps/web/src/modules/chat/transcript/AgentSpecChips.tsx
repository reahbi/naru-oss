import { memo } from 'react';

import { formatAgentSpec } from '@/modules/chat/utils/modelLabel';
import { cn } from '@/shared/utils';

type AgentSpecChipsProps = {
  model?: string | null;
  effort?: string | null;
  className?: string;
};

/**
 * Compact model and optional think-level chips (Option 2 mockup) shared by the
 * right-hand agent rail cards, cross-agent cards, narrow strip and report rows.
 * Renders nothing when neither model nor effort is known; omits the effort chip
 * whenever no think level applies.
 */
export const AgentSpecChips = memo(({ model, effort, className }: AgentSpecChipsProps) => {
  const { modelLabel, effortLabel, title } = formatAgentSpec(model, effort);
  if (!modelLabel && !effortLabel) {
    return null;
  }

  return (
    <span
      data-naru="agent-spec-chips"
      title={title || undefined}
      className={cn('inline-flex min-w-0 items-center gap-1', className)}
    >
      {modelLabel && (
        <span
          data-naru="agent-spec-model"
          className="inline-flex max-w-full items-center truncate rounded bg-muted px-1.5 py-px text-[10.5px] font-medium leading-[1.35] text-foreground/85"
        >
          {modelLabel}
        </span>
      )}
      {effortLabel && (
        <span
          data-naru="agent-spec-effort"
          className="inline-flex flex-shrink-0 items-center whitespace-nowrap rounded border border-purple-500/20 bg-purple-500/15 px-1.5 py-px text-[10.5px] font-semibold leading-[1.35] text-purple-700 dark:border-purple-400/25 dark:bg-purple-400/20 dark:text-purple-300"
        >
          {effortLabel}
        </span>
      )}
    </span>
  );
});
AgentSpecChips.displayName = 'AgentSpecChips';
