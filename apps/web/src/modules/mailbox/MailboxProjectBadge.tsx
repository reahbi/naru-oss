import { useTranslation } from 'react-i18next';

import { cn } from '@/shared/utils';
import { mailboxFocus, useMailboxOpenCount } from '@/modules/mailbox/mailboxStore';

/**
 * naru (M16, channels.md §3): the red number beside a project's name — new
 * mailbox to-dos for that project. Clicking it opens the mailbox on that project.
 */
export default function MailboxProjectBadge({ projectPath, className }: { projectPath: string | null | undefined; className?: string }) {
  const { t } = useTranslation();
  const count = useMailboxOpenCount(projectPath ?? '');
  if (!projectPath || count === 0) return null;
  const label = t('mailbox.projectBadge', { defaultValue: '{{count}} new in the mailbox', count });
  return (
    <span
      role="button"
      tabIndex={0}
      title={label}
      aria-label={label}
      data-naru-mailbox-badge={count}
      className={cn('inline-grid h-[16px] min-w-[16px] flex-shrink-0 cursor-pointer place-items-center rounded-[3px] bg-red-700 px-1 font-sans text-[10px] font-semibold leading-none text-white tabular-nums dark:bg-red-500', className)}
      onClick={(event) => {
        event.stopPropagation();
        mailboxFocus.set(projectPath);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          event.stopPropagation();
          mailboxFocus.set(projectPath);
        }
      }}
    >
      {count}
    </span>
  );
}
