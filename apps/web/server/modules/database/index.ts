export { initializeDatabase } from '@/modules/database/init-db.js';
export { closeConnection, getConnection, getDatabasePath } from '@/modules/database/connection.js';
export { apiKeysDb } from '@/modules/database/repositories/api-keys.js';
export { appConfigDb } from '@/modules/database/repositories/app-config.js';
export { credentialsDb } from '@/modules/database/repositories/credentials.js';
export { githubTokensDb } from '@/modules/database/repositories/github-tokens.js';
export { notificationChannelEndpointsDb } from '@/modules/database/repositories/notification-channel-endpoints.js';
export { notificationPreferencesDb } from '@/modules/database/repositories/notification-preferences.js';
// providerModelsDb: used by Providers to persist user-managed custom model rows.
export { providerModelsDb } from '@/modules/database/repositories/provider-models.js';
// projectsDb: used by Projects, Worktrees, Git, WebSocket, and notification modules to persist and resolve project records.
export { projectsDb, readProjectDiscovery, registeredProjectClause } from '@/modules/database/repositories/projects.db.js';
export { pushSubscriptionsDb } from '@/modules/database/repositories/push-subscriptions.js';
export { scanStateDb } from '@/modules/database/repositories/scan-state.db.js';
// sessionDraftsDb: used by User for drafts and Scheduled Messages for server-owned queued turns.
export { sessionDraftsDb } from '@/modules/database/repositories/session-drafts.db.js';
export type {
  QueuedSessionMessageRecord,
  SessionDraftRecord,
} from '@/modules/database/repositories/session-drafts.db.js';
export { sessionsDb } from '@/modules/database/repositories/sessions.db.js';
export type { SessionNameSource } from '@/modules/database/repositories/sessions.db.js';
export { userDb } from '@/modules/database/repositories/users.js';
// userPreferencesDb: used by the User module to persist the settings that used to live in browser localStorage.
export { userPreferencesDb } from '@/modules/database/repositories/user-preferences.db.js';
export { vapidKeysDb } from '@/modules/database/repositories/vapid-keys.js';
export { isRepeatingRow, nextRepeatSlot, rowRepeatRule, scheduledMessagesDb } from './repositories/scheduled-messages.db.js';
export { inflightTurnsDb } from './repositories/inflight-turns.db.js';
// peerNotesDb: notes Claude sessions leave each other (docs/specs/claude-tools.md §2.3).
export { peerNotesDb } from './repositories/peer-notes.db.js';
// subagentRunsDb: run_agent calls, one conversation handing another AI work (docs/specs/cross-model-subagents.md).
export { subagentRunsDb } from './repositories/subagent-runs.db.js';
export type { SubagentRunRow, SubagentRunStatus } from './repositories/subagent-runs.db.js';
export { memorySnapshotsDb } from './repositories/memory-snapshots.db.js';
export type { MemorySnapshotRow, MemorySnapshotsDb } from './repositories/memory-snapshots.db.js';
export { sessionHandoffsDb } from './repositories/session-handoffs.db.js';
export type { CreateSessionHandoffInput, SessionHandoffRow, SessionHandoffsDb } from './repositories/session-handoffs.db.js';
export type { PeerNoteRow } from './repositories/peer-notes.db.js';
export { boardDb } from './repositories/board.db.js';
export type { BoardCardRow, BoardTransitionRow } from './repositories/board.db.js';
export type { InflightTurnRow } from './repositories/inflight-turns.db.js';
export type { ClaimRules, ScheduledMessageCreator, ScheduledMessageRow, ScheduledMessageStatus } from './repositories/scheduled-messages.db.js';
// workLogDb: the flow module's work log (docs/specs/flow.md §5.1).
export { isTestProjectPath, workLogDb } from './repositories/work-log.db.js';
// briefingDb: the morning briefing (docs/specs/everyday-flow.md §5.9).
export { briefingDb } from './repositories/briefing.db.js';
export type { BriefingRow, BriefingScheduleRow } from './repositories/briefing.db.js';
export type { SessionDigestLineRow, SessionDigestRow, TurnSummaryInput, WorkLogLineRow, WorkLogFileRow, WorkLogRow, WorkLogSessionSpan, WorkLogTurnInput } from './repositories/work-log.db.js';
// browserHandoffsDb: logins Claude handed to the user (docs/specs/browser-login.md §6.4).
export { browserHandoffsDb } from './repositories/browser-handoffs.db.js';
export type { BrowserHandoffRow, BrowserHandoffStatus } from './repositories/browser-handoffs.db.js';
// sideViewDb: the side view's tabs per session and its open/closed state (docs/specs/side-view.md).
export { sideViewDb } from './repositories/side-view.db.js';
// secretaryDb: the voice secretary's turn log (docs/specs/secretary.md).
export { secretaryDb, secretaryDispatchDb, secretaryItemDb, secretaryOrchDb, secretaryReportDb } from './repositories/secretary.db.js';
// devicesDb: the hub's device list and new-device codes (sec-devices, docs/specs/secretary.md §기기, "devices").
export { devicesDb, testSessionsDb } from './repositories/devices.db.js';
export type { DeviceRow, PairingRow } from './repositories/devices.db.js';
export type { SecretaryDispatchRow, SecretaryItemRow, SecretaryOrchRunRow, SecretaryReportRow, SecretaryTurnRow } from './repositories/secretary.db.js';
export type { SessionTabOwner, SessionTabRow, SessionViewRow } from './repositories/side-view.db.js';
export { mailboxDb } from './repositories/mailbox.db.js';
export type { MailboxChannelRow, MailboxConfigRow, MailboxItemRow, MailboxItemState, MailboxRuleRow } from './repositories/mailbox.db.js';
