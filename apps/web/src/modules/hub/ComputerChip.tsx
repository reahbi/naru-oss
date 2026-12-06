import { Monitor } from 'lucide-react';

import { cn } from '@/shared/utils';

/**
 * naru (M7): which computer a project, session or card belongs to, shown only
 * for the other computers the Mac hub brings in (this computer's rows stay as
 * they were).
 */
export default function ComputerChip({ name, className }: { name?: string | null; className?: string }) {
  if (!name) return null;
  return (
    <span
      className={cn('inline-flex max-w-[9rem] shrink-0 items-center gap-0.5 rounded border border-border/70 bg-muted/50 px-1 py-px text-[10px] font-normal leading-none text-muted-foreground', className)}
      title={name}
      data-naru="computer-chip"
    >
      <Monitor className="h-2.5 w-2.5 shrink-0" />
      <span className="truncate">{name}</span>
    </span>
  );
}
