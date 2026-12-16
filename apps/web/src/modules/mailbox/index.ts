import { lazyView } from '@/shared/lazyView';
// naru (startup-speed S7): loads when first shown, not with every first screen (shared/lazyView).
export const MailboxView = lazyView(() => import('@/modules/mailbox/MailboxView'));
export { default as MailboxProjectBadge } from '@/modules/mailbox/MailboxProjectBadge';
export { useMailboxProjectMenuItem } from '@/modules/mailbox/useMailboxProjectMenuItem';
export { mailboxFocus, refreshMailbox, useMailbox, useMailboxFocus, useMailboxLive, useMailboxOpenCount } from '@/modules/mailbox/mailboxStore';
export { isOpen, mailboxApi } from '@/modules/mailbox/api';
export type { MailboxItem, MailboxView as MailboxData } from '@/modules/mailbox/api';
