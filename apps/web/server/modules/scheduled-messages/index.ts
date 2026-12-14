// The HTTP surface for scheduling a message to a session, mounted by the app.
export { default as scheduledMessagesRoutes } from './scheduled-messages.routes.js';

// The timer that sends them, started and stopped with the server.
export {
  initializeScheduledMessageDispatcher,
  closeScheduledMessageDispatcher,
  // naru (M13): the browser-login 다 했어요 sends its queued follow-up at once.
  dispatchQueuedMessages,
  // naru (claude-tools.md §2.4): a hand-off "now" goes without waiting for the next poll.
  dispatchDueScheduledMessages,
  pokeScheduledMessageDispatcher,
  runScheduleNow,
} from './services/scheduled-message-dispatcher.service.js';

// naru (claude-tools.md §2.4): work one conversation hands another is a schedule due now.
export { scheduledMessagesService } from './services/scheduled-messages.service.js';
export { HANDOFF_OPTION, TITLE_OPTION } from './schedule-time.js';

// naru (M11, everyday-flow §5.2): the entrypoint tells open lists when a session's schedules change.
export { setScheduledMessagesListener } from './services/scheduled-messages.service.js';
