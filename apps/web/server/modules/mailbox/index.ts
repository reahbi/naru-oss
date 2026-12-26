export { createMailboxService, firstMessage, presentItem, resolveUsualPermissionMode } from '@/modules/mailbox/mailbox.service.js';
export type { MailboxDeps, MailboxItemView, MailboxProgress, MailboxService } from '@/modules/mailbox/mailbox.service.js';
export { createMailboxRouter } from '@/modules/mailbox/mailbox.routes.js';
export {
  createMailboxTools,
  MAILBOX_INSTRUCTIONS,
  MAILBOX_INSTRUCTIONS_CLAUDE,
  MAILBOX_INSTRUCTIONS_OTHER,
  MAILBOX_PLUGIN_DIR,
  MAILBOX_SECURITY_NOTICE,
  MAILBOX_SKILL_FILE,
  MAILBOX_TOOL_NAMES,
  mailboxToolsAvailable,
  projectForCwd,
  setMailboxToolService,
} from '@/modules/mailbox/mailbox.tool.js';
