import type { ReactNode } from 'react';

import { cn } from '@/shared/utils';

type SettingsSectionProps = {
  title: string;
  description?: string;
  children: ReactNode;
  className?: string;
  /** naru (one-settings §2): a small mark beside the title, e.g. "이 컴퓨터만 다름". */
  badge?: ReactNode;
};

/** Used by the settings module's appearance, browser-use, git, tasks and voice tabs to title a block of settings. */
export default function SettingsSection({ title, description, children, className, badge }: SettingsSectionProps) {
  return (
    <div className={cn('space-y-3', className)}>
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
            {title}
          </h3>
          {badge}
        </div>
        {description && (
          <p className="mt-1 text-sm text-muted-foreground">{description}</p>
        )}
      </div>
      {children}
    </div>
  );
}
