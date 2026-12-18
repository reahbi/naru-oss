import webPush from 'web-push';

import { notificationPreferencesDb, pushSubscriptionsDb, sessionsDb, subagentRunsDb } from '@/modules/database/index.js';
import { sendDesktopNotification as sendDesktopNotificationToClients } from '@/modules/notifications/services/desktop-notification-clients.service.js';
import { createSnoozeToken } from '@/modules/notification-snooze/notification-snooze.service.js';
import { isRealPhoneDeviceId, isTestSession } from '@/modules/devices/test-device.js';
import { resolveUserLanguage } from '@/modules/user/user-language.js';
import { tr } from '@/shared/i18n/index.js';

const KIND_TO_PREF_KEY = {
  action_required: 'actionRequired',
  stop: 'stop',
  error: 'error',
  // naru (M6)
  review: 'review',
  resume_failed: 'resumeFailed'
};

const PROVIDER_LABELS = {
  claude: 'Claude',
  cursor: 'Cursor',
  codex: 'Codex',
  system: 'System'
};

// key -> the time until which the same key counts as a repeat
const recentEventKeys = new Map();
const DEDUPE_WINDOW_MS = 20000;
/**
 * naru (2026-11-25): "finished" only guards against the same turn being
 * reported twice, which happens within moments. With the 20-second window a
 * short follow-up turn in the same conversation that ended within 20 seconds
 * of the one before sent no notification at all.
 */
const STOP_DEDUPE_WINDOW_MS = 3000;

const cleanupOldEventKeys = () => {
  const now = Date.now();
  for (const [key, expiresAt] of recentEventKeys.entries()) {
    if (now >= expiresAt) {
      recentEventKeys.delete(key);
    }
  }
};

function isNotificationEventEnabled(preferences, event) {
  const prefEventKey = KIND_TO_PREF_KEY[event.kind];
  const eventEnabled = prefEventKey ? Boolean(preferences?.events?.[prefEventKey]) : true;

  return eventEnabled;
}

function isDuplicate(event) {
  cleanupOldEventKeys();
  const key = event.dedupeKey || `${event.provider}:${event.kind || 'info'}:${event.code || 'generic'}:${event.sessionId || 'none'}`;
  if (recentEventKeys.has(key)) {
    return true;
  }
  const windowMs = event.kind === 'stop' ? STOP_DEDUPE_WINDOW_MS : DEDUPE_WINDOW_MS;
  recentEventKeys.set(key, Date.now() + windowMs);
  return false;
}

function createNotificationEvent({
  provider,
  sessionId = null,
  kind = 'info',
  code = 'generic.info',
  meta = {},
  severity = 'info',
  dedupeKey = null,
  requiresUserAction = false
}) {
  return {
    provider,
    sessionId,
    kind,
    code,
    meta,
    severity,
    requiresUserAction,
    dedupeKey,
    createdAt: new Date().toISOString()
  };
}

function normalizeErrorMessage(error) {
  if (typeof error === 'string') {
    return error;
  }

  if (error && typeof error.message === 'string') {
    return error.message;
  }

  if (error == null) {
    return 'Unknown error';
  }

  return String(error);
}

function normalizeSessionName(sessionName) {
  if (typeof sessionName !== 'string') {
    return null;
  }

  const normalized = sessionName.replace(/\s+/g, ' ').trim();
  if (!normalized) {
    return null;
  }

  return normalized.length > 80 ? `${normalized.slice(0, 77)}...` : normalized;
}

function rowMatchesProvider(row, provider) {
  return row && (!provider || row.provider === provider);
}

function resolveSessionRow(sessionId, provider) {
  if (!sessionId) {
    return null;
  }

  const appSessionRow = sessionsDb.getSessionById(sessionId);
  if (rowMatchesProvider(appSessionRow, provider)) {
    return appSessionRow;
  }

  const providerSessionRow = sessionsDb.getSessionByProviderSessionId(sessionId);
  if (rowMatchesProvider(providerSessionRow, provider)) {
    return providerSessionRow;
  }

  return null;
}

function normalizeNotificationSession(event) {
  if (!event?.sessionId || !event.provider || event.provider === 'system') {
    return event;
  }

  const row = resolveSessionRow(event.sessionId, event.provider);
  // naru (codex-parity G14): naru's own notices (card review, resume failed, voice ready,
  // browser login) say `claude` for any conversation; a Codex or Gemini one gets its own
  // AI's name, and its title found under that AI.
  if (!row && event.provider === 'claude') {
    const own = resolveSessionRow(event.sessionId, null);
    if (own?.provider) {
      return { ...event, provider: own.provider, sessionId: own.session_id };
    }
  }
  if (!row || row.session_id === event.sessionId) {
    return event;
  }

  return {
    ...event,
    sessionId: row.session_id
  };
}

function resolveSessionName(event) {
  const explicitSessionName = normalizeSessionName(event.meta?.sessionName);
  if (explicitSessionName) {
    return explicitSessionName;
  }

  if (!event.sessionId || !event.provider) {
    return null;
  }

  return normalizeSessionName(sessionsDb.getSessionName(event.sessionId, event.provider));
}

const SUBAGENT_AI_NAMES = { claude: 'Claude', gemini: 'Gemini', codex: 'Codex' };
/** "Gemini · plan review": the AI and the job of a sub-agent, as its card shows them. */
function subagentName(meta) {
  const ai = SUBAGENT_AI_NAMES[meta?.subagentProvider] || meta?.subagentProvider || '';
  return [ai, meta?.subagentRole].filter(Boolean).join(' · ');
}

function buildNotificationPayload(event, lang = 'en') {
  const normalizedEvent = normalizeNotificationSession(event);
  const CODE_MAP = {
    'permission.required': normalizedEvent.meta?.toolName
      ? tr(lang, 'notify.permissionTool', { toolName: normalizedEvent.meta.toolName })
      : tr(lang, 'notify.permissionGeneric'),
    'run.stopped': normalizedEvent.meta?.stopReason || tr(lang, 'notify.runStopped'),
    'run.background_completed': tr(lang, 'notify.backgroundCompleted'),
    'run.failed': normalizedEvent.meta?.error
      ? tr(lang, 'notify.runFailedDetail', { error: normalizedEvent.meta.error })
      : tr(lang, 'notify.runFailedGeneric'),
    'agent.notification': normalizedEvent.meta?.message ? String(normalizedEvent.meta.message) : tr(lang, 'notify.generic'),
    'push.enabled': tr(lang, 'notify.pushEnabled'),
    // naru (M5): a spoken answer finished while no tab was playing it.
    'voice.ready': tr(lang, 'notify.voiceReady'),
    'card.review': normalizedEvent.meta?.detail
      ? tr(lang, 'notify.reviewDetail', { detail: normalizedEvent.meta.detail })
      : tr(lang, 'notify.reviewGeneric'),
    'resume.failed': normalizedEvent.meta?.reason
      ? tr(lang, 'notify.resumeFailedDetail', { reason: normalizedEvent.meta.reason })
      : tr(lang, 'notify.resumeFailedGeneric'),
    // naru (M16): outside news arrived in the mailbox.
    'mailbox.new': normalizedEvent.meta?.text || tr(lang, 'notify.mailboxDefault'),
    // naru (M13, browser-login §7): Claude handed a login to the user.
    'browser.login': normalizedEvent.meta?.text ? String(normalizedEvent.meta.text) : tr(lang, 'notify.browserLoginDefault'),
    // naru (cross-model-subagents): news of work this conversation handed another AI.
    'subagent.approval': tr(lang, 'notify.subagentApproval', { name: subagentName(normalizedEvent.meta), tool: normalizedEvent.meta?.detail || '' }),
    'subagent.stalled': tr(lang, 'notify.subagentStalled', { name: subagentName(normalizedEvent.meta), minutes: normalizedEvent.meta?.minutes ?? '' }),
    'subagent.wake_failed': tr(lang, 'notify.subagentWakeFailed', { name: subagentName(normalizedEvent.meta) })
  };
  const providerLabel = PROVIDER_LABELS[normalizedEvent.provider] || tr(lang, 'notify.providerFallback');
  const sessionName = resolveSessionName(normalizedEvent);
  const message = CODE_MAP[normalizedEvent.code] || tr(lang, 'notify.generic');

  // naru (M13): the login request reads as its own sentence (spec §7), and the
  // phone opens the browser screen straight from it by handoff id.
  const isBrowserLogin = normalizedEvent.code === 'browser.login';
  // naru (M16): mailbox news has no session; it reads "Mailbox · bookshop · review" / the item.
  const isMailbox = normalizedEvent.code === 'mailbox.new';
  const isSubagent = String(normalizedEvent.code || '').startsWith('subagent.');
  return {
    title: isMailbox ? tr(lang, 'notify.mailboxTitle', { source: normalizedEvent.meta?.source || '' }) : sessionName || 'naru',
    body: isBrowserLogin || isMailbox || isSubagent ? message : `${providerLabel}: ${message}`,
    data: {
      ...(isBrowserLogin && normalizedEvent.meta?.handoffId ? { handoffId: String(normalizedEvent.meta.handoffId) } : {}),
      ...(isMailbox && normalizedEvent.meta?.itemId ? { mailboxItemId: String(normalizedEvent.meta.itemId) } : {}),
      sessionId: normalizedEvent.sessionId || null,
      code: normalizedEvent.code,
      provider: normalizedEvent.provider || null,
      sessionName,
      speechId: normalizedEvent.meta?.speechId || null,
      tag: `${normalizedEvent.provider || 'assistant'}:${normalizedEvent.sessionId || 'none'}:${normalizedEvent.code}`
    }
  };
}

function sendWebPushPayload(userId, payload) {
  const subscriptions = pushSubscriptionsDb.getSubscriptions(userId);
  if (!subscriptions.length) return Promise.resolve({ attempted: 0, sent: 0 });

  const serializedPayload = JSON.stringify(payload);
  return Promise.allSettled(
    subscriptions.map((sub) =>
      webPush.sendNotification(
        {
          endpoint: sub.endpoint,
          keys: {
            p256dh: sub.keys_p256dh,
            auth: sub.keys_auth
          }
        },
        serializedPayload
      )
    )
  ).then((results) => {
    const failures = [];
    results.forEach((result, index) => {
      if (result.status === 'rejected') {
        const statusCode = result.reason?.statusCode;
        failures.push(statusCode ?? 'error');
        if (statusCode === 410 || statusCode === 404) {
          pushSubscriptionsDb.removeSubscription(subscriptions[index].endpoint);
        }
      }
    });
    return { attempted: results.length, sent: results.length - failures.length, failures };
  });
}

const notificationChannels = [
  {
    id: 'webPush',
    // TODO: Web push still uses push_subscriptions. Do not remove that table until
    // browser push subscriptions are migrated into notification_channel_endpoints.
    isEnabled: (preferences) => Boolean(preferences?.channels?.webPush),
    send: ({ userId, payload }) => sendWebPushPayload(userId, payload)
  },
  {
    id: 'desktop',
    isEnabled: (preferences) => Boolean(preferences?.channels?.desktop),
    send: ({ userId, payload, desktopPlatforms, testOnly }) => sendDesktopNotificationToClients(userId, payload, {
      platforms: desktopPlatforms,
      ...(testOnly ? { endpointFilter: (endpointId) => !isRealPhoneDeviceId(endpointId) } : {}),
    })
  }
];

/**
 * naru (2026-11-25): one line per notification, so a missed one can be traced
 * — before this nothing was logged on success and a failed web push was
 * swallowed. Only the code, a short session id and per-channel counts: no
 * title or body (they carry the conversation's name).
 */
function logDelivery(code, sessionId, outcome) {
  const session = sessionId ? String(sessionId).slice(0, 8) : '-';
  console.log(`[notify] ${code || 'generic'} session=${session} ${outcome}`);
}

function describeResult(result) {
  if (!result || typeof result.attempted !== 'number') return 'sent';
  const failed = Array.isArray(result.failures) && result.failures.length ? ` failed=${result.failures.join(',')}` : '';
  return `${result.sent}/${result.attempted}${failed}`;
}

function sendThroughChannels({ userId, event, payload, preferences, channels = null, desktopPlatforms = null, errorLabel = 'send' }) {
  const sends = [];
  // naru phone-isolation: a test session's notification skips the real phones in the device list (android endpoint
  // id = device id). Desktop endpoints, web push and the test phone still get it; real sessions notify everyone.
  const testOnly = isTestSession(payload?.data?.sessionId);
  for (const channel of notificationChannels) {
    if (!channel.isEnabled(preferences) || (channels && !channels.includes(channel.id))) {
      continue;
    }
    sends.push(
      Promise.resolve(channel.send({ userId, event, payload, desktopPlatforms, testOnly }))
        .then((result) => `${channel.id}=${describeResult(result)}`)
        .catch((err) => {
          console.error(`Notification channel "${channel.id}" ${errorLabel} error:`, err);
          return `${channel.id}=error`;
        })
    );
  }
  const code = payload?.data?.code;
  const sessionId = payload?.data?.sessionId;
  if (!sends.length) {
    logDelivery(code, sessionId, 'no channel enabled');
    return;
  }
  void Promise.all(sends).then((parts) => logDelivery(code, sessionId, parts.join(' ')));
}

// A child's approval request is sent by the cross-subagent watch as its parent's notification,
// so the one the child's own runtime sends (which would open the hidden child) is dropped too.
const SUBAGENT_QUIET_CODES = new Set(['run.stopped', 'run.background_completed', 'run.failed', 'permission.required']);

/**
 * naru (cross-model-subagents): a turn that ended having handed work to another AI is not done —
 * the conversation is woken with the report and that turn's end is the one notification. Only a
 * plain "completed" is held back; a failure or a stop still goes out.
 */
function waitsOnSubagent(event) {
  if (event.code !== 'run.stopped' || !event.sessionId) return false;
  if (event.meta?.stopReason && event.meta.stopReason !== 'completed') return false;
  try {
    return subagentRunsDb.listForParent(event.sessionId, 10).some((row) => row.status === 'running' && row.wake_parent);
  } catch {
    return false;
  }
}

function notifyUserIfEnabled({ userId, event }) {
  if (!event) {
    return;
  }
  if (!userId) {
    logDelivery(event.code, event.sessionId, 'skipped: no user');
    return;
  }

  const normalizedEvent = normalizeNotificationSession(event);
  // naru (cross-model-subagents): a run_agent child's turn ending is its parent's news — the
  // parent is woken with the report and notifies as usual. A child's approval request still goes out.
  if (SUBAGENT_QUIET_CODES.has(normalizedEvent.code) && normalizedEvent.sessionId && sessionsDb.isSubagentChild(normalizedEvent.sessionId)) {
    logDelivery(normalizedEvent.code, normalizedEvent.sessionId, 'skipped: sub-agent run');
    return;
  }
  if (waitsOnSubagent(normalizedEvent)) {
    logDelivery(normalizedEvent.code, normalizedEvent.sessionId, 'skipped: waiting on a sub-agent report');
    return;
  }
  const preferences = notificationPreferencesDb.getPreferences(userId);
  if (!isNotificationEventEnabled(preferences, normalizedEvent)) {
    logDelivery(normalizedEvent.code, normalizedEvent.sessionId, 'skipped: turned off in settings');
    return;
  }
  if (isDuplicate(normalizedEvent)) {
    logDelivery(normalizedEvent.code, normalizedEvent.sessionId, 'skipped: duplicate');
    return;
  }

  const lang = resolveUserLanguage(userId);
  const payload = withSnoozeToken(userId, buildNotificationPayload(normalizedEvent, lang));
  sendThroughChannels({ userId, event: normalizedEvent, payload, preferences });
}

// naru (M6): a signed token so the service worker can snooze this notification.
function withSnoozeToken(userId, payload) {
  try {
    if (payload?.data?.tag) payload.data.snooze = createSnoozeToken(userId, payload.data.tag);
  } catch (err) {
    console.error('Snooze token failed:', err);
  }
  return payload;
}

/**
 * naru (M6): send a snoozed notification again through the user's enabled channels.
 * The hub also sends another computer's notifications on through here; it limits
 * the desktop channel to the phone app (`desktopPlatforms`), see hub.notify.ts.
 */
/**
 * @param {number} userId
 * @param {any} payload
 * @param {{ channels?: string[] | null, desktopPlatforms?: string[] | null }} [opts]
 */
function resendNotificationPayload(userId, payload, { channels = null, desktopPlatforms = null } = {}) {
  const preferences = notificationPreferencesDb.getPreferences(userId);
  const fresh = withSnoozeToken(userId, { ...payload, data: { ...(payload.data || {}) } });
  sendThroughChannels({ userId, event: null, payload: fresh, preferences, channels, desktopPlatforms, errorLabel: 'resend' });
}

/**
 * @param {{ userId: number | string | null | undefined, provider: string, sessionId?: string | null, stopReason?: string, sessionName?: string | null }} input
 */
function notifyRunStopped({ userId, provider, sessionId = null, stopReason = 'completed', sessionName = null }) {
  notifyUserIfEnabled({
    userId,
    event: createNotificationEvent({
      provider,
      sessionId,
      kind: 'stop',
      code: 'run.stopped',
      meta: { stopReason, sessionName },
      severity: 'info',
      dedupeKey: `${provider}:run:stop:${sessionId || 'none'}:${stopReason}`
    })
  });
}

/**
 * Reports background work that finished after its turn had already completed.
 *
 * Uses the `stop` kind so it rides the existing "run stopped" preference rather
 * than needing a new opt-in that would default to off. No explicit dedupeKey, so
 * the default composite key collapses repeats inside the dedupe window.
 */
function notifyBackgroundWorkCompleted({ userId, provider, sessionId = null, sessionName = null }) {
  notifyUserIfEnabled({
    userId,
    event: createNotificationEvent({
      provider,
      sessionId,
      kind: 'stop',
      code: 'run.background_completed',
      meta: { sessionName },
      severity: 'info'
    })
  });
}

function notifyRunFailed({ userId, provider, sessionId = null, error, sessionName = null }) {
  const errorMessage = normalizeErrorMessage(error);

  notifyUserIfEnabled({
    userId,
    event: createNotificationEvent({
      provider,
      sessionId,
      kind: 'error',
      code: 'run.failed',
      meta: { error: errorMessage, sessionName },
      severity: 'error',
      dedupeKey: `${provider}:run:error:${sessionId || 'none'}:${errorMessage}`
    })
  });
}

export {
  resendNotificationPayload,
  buildNotificationPayload,
  createNotificationEvent,
  notifyUserIfEnabled,
  notifyRunStopped,
  notifyRunFailed,
  notifyBackgroundWorkCompleted
};
