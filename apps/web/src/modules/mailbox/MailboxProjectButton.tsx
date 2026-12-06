import { useState } from 'react';
import { Mailbox } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useInRouterContext, useNavigate } from 'react-router-dom';

import { cn } from '@/shared/utils';
import { mailboxApi } from '@/modules/mailbox/api';
import { mailboxFocus, useMailbox } from '@/modules/mailbox/mailboxStore';

/**
 * naru (M16, channels.md §3): the faint mailbox button among a project's hover
 * buttons. A project with a channel opens the mailbox on it; one without starts
 * a conversation there in which Claude asks what to connect (the 통로 붙이기 skill).
 * Hidden until the mailbox is connected, and for other computers' projects.
 */
type Props = { projectPath: string; remote: boolean };

/** Rendered only inside the app's router (sidebar tests mount the row without one). */
export default function MailboxProjectButton(props: Props) {
  return useInRouterContext() ? <MailboxProjectButtonInner {...props} /> : null;
}

function MailboxProjectButtonInner({ projectPath, remote }: Props) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const view = useMailbox();
  const [busy, setBusy] = useState(false);
  if (!view?.connected || remote) return null;
  const hasChannel = view.channels.some((channel) => channel.projectPath === projectPath);
  const label = hasChannel
    ? t('mailbox.button.open', { defaultValue: 'Open this project in the mailbox' })
    : t('mailbox.button.create', { defaultValue: 'Open a mailbox channel (Claude will ask what to connect)' });
  return (
    <div
      role="button"
      tabIndex={0}
      className={cn(
        'touch:opacity-100 flex h-6 w-6 cursor-pointer items-center justify-center rounded opacity-0 transition-all duration-200 hover:bg-accent group-hover:opacity-100',
        !hasChannel && 'text-muted-foreground/70',
        busy && 'pointer-events-none animate-pulse',
      )}
      title={label}
      aria-label={label}
      data-naru-mailbox-project-button={hasChannel ? 'open' : 'create'}
      onClick={async (event) => {
        event.stopPropagation();
        if (hasChannel) {
          mailboxFocus.set(projectPath);
          return;
        }
        setBusy(true);
        const started = await mailboxApi.channelChat(projectPath);
        setBusy(false);
        if (started) navigate(`/session/${started.sessionId}`);
      }}
    >
      <Mailbox className="h-3 w-3" />
    </div>
  );
}
