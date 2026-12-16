import { useContext, useRef } from 'react';
import { Mailbox } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { UNSAFE_NavigationContext } from 'react-router-dom';

import type { ActionMenuItem } from '@/shared/ui';
import { mailboxApi } from '@/modules/mailbox/api';
import { mailboxFocus, useMailbox } from '@/modules/mailbox/mailboxStore';

/**
 * naru (M16, channels.md §3): the mailbox entry in a project's ⋯ menu
 * (2026-12-14: it was a faint button of its own beside the menu). A project
 * with a channel opens the mailbox on it; one without starts a conversation
 * there, on the default AI, which asks what to connect (the 통로 붙이기 skill).
 * Null until the mailbox is connected, and for other computers' projects.
 */
export function useMailboxProjectMenuItem(projectPath: string, remote: boolean): ActionMenuItem | null {
  const { t } = useTranslation();
  // The navigator, not useNavigate: sidebar tests mount the row without a router.
  const navigator = useContext(UNSAFE_NavigationContext)?.navigator ?? null;
  const view = useMailbox();
  const starting = useRef(false);
  if (!view?.connected || remote) return null;
  if (view.channels.some((channel) => channel.projectPath === projectPath)) {
    return {
      key: 'mailbox',
      label: t('mailbox.button.open', { defaultValue: 'Open this project in the mailbox' }),
      icon: Mailbox,
      onSelect: () => mailboxFocus.set(projectPath),
    };
  }
  return {
    key: 'mailbox',
    label: t('mailbox.button.create', { defaultValue: 'Open a mailbox channel' }),
    description: t('mailbox.button.createHint', { defaultValue: 'The AI asks what to receive' }),
    icon: Mailbox,
    onSelect: () => {
      if (starting.current) return;
      starting.current = true;
      void mailboxApi.channelChat(projectPath).then((started) => {
        starting.current = false;
        if (started) navigator?.push(`/session/${started.sessionId}`);
      });
    },
  };
}
