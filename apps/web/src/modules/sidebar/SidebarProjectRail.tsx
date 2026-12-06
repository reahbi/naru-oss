import type * as React from 'react';
import type { Ref } from 'react';
import type { TFunction } from 'i18next';
import { Layers, Plus, Star } from 'lucide-react';

import type { Project } from '@/shared/types';
import { cn } from '@/shared/utils';
import { projectColorClass, projectIconFor } from '@/modules/sidebar/utils/projectIcons';
import { RAIL_ALL, railInitials, type RailActivity } from '@/modules/sidebar/utils/projectRail';

type SidebarProjectRailProps = {
  starred: Project[];
  rest: Project[];
  selectedKey: string;
  activity: ReadonlyMap<string, RailActivity>;
  /** Finished-unread sessions across every project, on the "All" button. */
  unreadTotal: number;
  /** The project just lifted to under the stars: it glows for a moment so the move is seen. */
  liftedId: string | null;
  railRef: Ref<HTMLElement>;
  /** naru (2026-11-27, Settings > Screen): narrow seals with initials, or a wider column of full names. */
  variant?: 'seals' | 'names';
  /** The names rail's width once dragged (px); its default otherwise. */
  width?: number | null;
  onSelect: (key: string) => void;
  onCreateProject: () => void;
  t: TFunction;
};

const sealClass = 'relative flex h-9 w-9 items-center justify-center rounded-md border text-[12px] leading-none transition-colors';

function UnreadBadge({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <span
      className="absolute -right-1.5 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-foreground px-1 text-[10px] font-semibold tabular-nums text-background"
      data-naru="rail-unread"
    >
      {count > 9 ? '9+' : count}
    </span>
  );
}

/**
 * naru (2026-11-27): the column of projects at the sidebar's left edge. One
 * seal per project (its icon, else its initials), the computer it lives on
 * under the seal when that is not this one, a dot while it works (amber when
 * it waits on you) and the number finished unread. The panel beside it shows
 * the selected project's sessions; "All" shows every project as before.
 */
export default function SidebarProjectRail({
  starred,
  rest,
  selectedKey,
  activity,
  unreadTotal,
  liftedId,
  railRef,
  variant = 'seals',
  width = null,
  onSelect,
  onCreateProject,
  t,
}: SidebarProjectRailProps) {
  if (variant === 'names') {
    return (
      <NamesRail
        width={width}
        starred={starred}
        rest={rest}
        selectedKey={selectedKey}
        activity={activity}
        unreadTotal={unreadTotal}
        liftedId={liftedId}
        railRef={railRef}
        onSelect={onSelect}
        onCreateProject={onCreateProject}
        t={t}
      />
    );
  }

  const item = (project: Project) => {
    const state = activity.get(project.projectId);
    const selected = selectedKey === project.projectId;
    const Icon = projectIconFor(project.icon);
    const name = project.displayName || project.projectId;
    return (
      <button
        key={project.projectId}
        type="button"
        data-naru-rail={project.projectId}
        aria-current={selected ? 'true' : undefined}
        title={project.computerName ? `${name} · ${project.computerName}` : name}
        aria-label={project.computerName ? `${name} (${project.computerName})` : name}
        onClick={() => onSelect(project.projectId)}
        className="group/rail flex w-full flex-col items-center gap-1 rounded-md px-0.5 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span
          className={cn(
            sealClass,
            'font-heading',
            selected
              ? 'border-foreground bg-foreground text-background'
              : 'border-border bg-background text-foreground group-hover/rail:bg-accent',
            liftedId === project.projectId && 'ring-2 ring-sky-500/70 ring-offset-1 ring-offset-background',
          )}
        >
          {Icon
            ? <Icon className={cn('h-4 w-4', !selected && projectColorClass(project.color))} aria-hidden />
            : railInitials(name)}
          {(state?.running || state?.waiting) && (
            <span
              className={cn(
                'absolute -left-1 -top-1 h-2.5 w-2.5 rounded-full border-2 border-background',
                state.waiting ? 'bg-amber-500' : 'naru-running-dot animate-pulse bg-emerald-500',
              )}
              data-naru="rail-working"
              aria-hidden
            />
          )}
          <UnreadBadge count={state?.unread ?? 0} />
          {project.computerName && (
            <span
              className="absolute -bottom-1.5 left-1/2 max-w-[3.25rem] -translate-x-1/2 truncate rounded border border-border bg-card px-1 text-[9px] leading-[13px] text-muted-foreground"
              data-naru="rail-computer"
            >
              {project.computerName}
            </span>
          )}
        </span>
        <span
          className={cn(
            'flex max-w-full items-center gap-0.5 truncate text-[10px] leading-tight',
            project.computerName && 'mt-1',
            selected ? 'font-semibold text-foreground' : 'text-muted-foreground',
          )}
        >
          {project.isStarred && <Star className="h-2 w-2 shrink-0 fill-current text-yellow-600 dark:text-yellow-400" aria-hidden />}
          <span className="truncate">{name}</span>
        </span>
      </button>
    );
  };

  return (
    <nav
      ref={railRef}
      aria-label={t('rail.label', { defaultValue: 'Projects' })}
      data-naru="project-rail"
      className="flex w-[58px] shrink-0 flex-col items-stretch gap-0.5 overflow-y-auto overscroll-contain border-r border-border/60 px-0.5 py-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      <button
        type="button"
        data-naru-rail={RAIL_ALL}
        aria-current={selectedKey === RAIL_ALL ? 'true' : undefined}
        title={t('rail.allTitle', { defaultValue: 'All projects' })}
        onClick={() => onSelect(RAIL_ALL)}
        className="group/rail flex w-full flex-col items-center gap-1 rounded-md px-0.5 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span
          className={cn(
            sealClass,
            selectedKey === RAIL_ALL
              ? 'border-foreground bg-foreground text-background'
              : 'border-border bg-background text-muted-foreground group-hover/rail:bg-accent',
          )}
        >
          <Layers className="h-4 w-4" aria-hidden />
          <UnreadBadge count={unreadTotal} />
        </span>
        <span className={cn('text-[10px] leading-tight', selectedKey === RAIL_ALL ? 'font-semibold text-foreground' : 'text-muted-foreground')}>
          {t('rail.all', { defaultValue: 'All' })}
        </span>
      </button>
      {starred.length > 0 && <span className="mx-auto my-1 h-px w-7 shrink-0 bg-border" aria-hidden />}
      {starred.map(item)}
      {rest.length > 0 && <span className="mx-auto my-1 h-px w-7 shrink-0 bg-border" aria-hidden />}
      {rest.map(item)}
      <button
        type="button"
        onClick={onCreateProject}
        title={t('rail.addProject', { defaultValue: 'Add a project' })}
        aria-label={t('rail.addProject', { defaultValue: 'Add a project' })}
        className="group/rail mt-1 flex w-full flex-col items-center rounded-md px-0.5 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className={cn(sealClass, 'border-dashed border-border text-muted-foreground group-hover/rail:bg-accent')}>
          <Plus className="h-4 w-4" aria-hidden />
        </span>
      </button>
    </nav>
  );
}

/**
 * The same rail as a column of names (about 150px): a small seal, the full
 * project name, the computer tag, the working dot and the unread count on one
 * line. Grouped under "Starred" and "Projects". Same order and lift rules.
 */
function NamesRail({
  starred,
  rest,
  selectedKey,
  activity,
  unreadTotal,
  liftedId,
  railRef,
  width,
  onSelect,
  onCreateProject,
  t,
}: Omit<SidebarProjectRailProps, 'variant'>) {
  const row = (key: string, label: string, seal: React.ReactNode, extra: React.ReactNode, title: string, project?: Project) => {
    const selected = selectedKey === key;
    return (
      <button
        key={key}
        type="button"
        data-naru-rail={key}
        aria-current={selected ? 'true' : undefined}
        title={title}
        onClick={() => onSelect(key)}
        className={cn(
          'flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-[12.5px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          selected ? 'bg-foreground text-background' : 'text-foreground hover:bg-accent',
          liftedId === key && 'ring-2 ring-sky-500/70',
        )}
      >
        <span
          className={cn(
            'flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded border font-heading text-[10.5px] leading-none',
            selected ? 'border-background/60' : 'border-border bg-background',
            project?.color && !selected && projectColorClass(project.color),
          )}
        >
          {seal}
        </span>
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {extra}
      </button>
    );
  };
  const projectRow = (project: Project) => {
    const state = activity.get(project.projectId);
    const Icon = projectIconFor(project.icon);
    const name = project.displayName || project.projectId;
    const selected = selectedKey === project.projectId;
    return row(
      project.projectId,
      name,
      Icon ? <Icon className="h-3 w-3" aria-hidden /> : railInitials(name),
      <>
        {project.computerName && (
          <span
            className={cn('shrink-0 rounded border px-1 text-[9px] leading-[13px]', selected ? 'border-background/60' : 'border-border bg-card text-muted-foreground')}
            data-naru="rail-computer"
          >
            {project.computerName}
          </span>
        )}
        {(state?.running || state?.waiting) && (
          <span
            className={cn('h-2 w-2 shrink-0 rounded-full', state.waiting ? 'bg-amber-500' : 'naru-running-dot animate-pulse bg-emerald-500')}
            data-naru="rail-working"
            aria-hidden
          />
        )}
        {(state?.unread ?? 0) > 0 && (
          <span
            className={cn('flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full px-1 text-[10px] font-semibold tabular-nums', selected ? 'bg-background text-foreground' : 'bg-foreground text-background')}
            data-naru="rail-unread"
          >
            {(state?.unread ?? 0) > 9 ? '9+' : state?.unread}
          </span>
        )}
      </>,
      project.computerName ? `${name} · ${project.computerName}` : name,
      project,
    );
  };
  const heading = (label: string) => (
    <p className="px-1.5 pb-0.5 pt-2 font-heading text-[11px] text-muted-foreground">{label}</p>
  );
  return (
    <nav
      ref={railRef}
      aria-label={t('rail.label', { defaultValue: 'Projects' })}
      data-naru="project-rail"
      data-naru-rail-style="names"
      style={width ? { width } : undefined}
      className="flex w-[150px] shrink-0 flex-col gap-0.5 overflow-y-auto overscroll-contain border-r border-border/60 px-1.5 py-2 [scrollbar-width:thin]"
    >
      {row(
        RAIL_ALL,
        t('rail.all', { defaultValue: 'All' }),
        <Layers className="h-3 w-3" aria-hidden />,
        unreadTotal > 0 ? (
          <span className="flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-foreground px-1 text-[10px] font-semibold tabular-nums text-background" data-naru="rail-unread">
            {unreadTotal > 9 ? '9+' : unreadTotal}
          </span>
        ) : null,
        t('rail.allTitle', { defaultValue: 'All projects' }),
      )}
      {starred.length > 0 && heading(t('rail.starred', { defaultValue: 'Starred' }))}
      {starred.map(projectRow)}
      {rest.length > 0 && heading(t('rail.others', { defaultValue: 'Projects' }))}
      {rest.map(projectRow)}
      <button
        type="button"
        onClick={onCreateProject}
        className="mt-1 flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-[12px] text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <span className="flex h-[22px] w-[22px] items-center justify-center rounded border border-dashed border-border">
          <Plus className="h-3 w-3" aria-hidden />
        </span>
        {t('rail.addProject', { defaultValue: 'Add a project' })}
      </button>
    </nav>
  );
}
