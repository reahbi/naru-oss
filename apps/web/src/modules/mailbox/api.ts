import i18n from '@/modules/i18n/config';
import { api, authenticatedFetch } from '@/shared/api';
import { readPermissionModeDefault } from '@/shared/composerDefaults';

/** naru (M16, docs/specs/channels.md): what the hub's mailbox API returns. */
export type MailboxItemState = 'new' | 'working' | 'done';

export type MailboxItem = {
  id: string;
  channelId: string;
  channelName: string | null;
  projectPath: string | null;
  kind: string | null;
  label: string | null;
  todo: boolean;
  title: string;
  body: string | null;
  link: string | null;
  group: string | null;
  occurredAt: string | null;
  receivedAt: string;
  state: MailboxItemState;
  sessionId: string | null;
  sessionTitle: string | null;
  result: string | null;
  startedAt: string | null;
  doneAt: string | null;
  /** Started by this automatic-work rule (⚡). */
  ruleId?: string | null;
};

export type MailboxRule = { id: string; channelId: string; kind: string; instruction: string; enabled: boolean };

export type MailboxView = {
  connected: boolean;
  lastPollAt: string | null;
  lastError: string | null;
  channels: { id: string; name: string; projectPath: string }[];
  items: MailboxItem[];
  /** M16 3단계: automatic-work rules and the one switch that pauses them all. */
  rules?: MailboxRule[];
  autoPaused?: boolean;
};

async function call<T>(url: string, method = 'GET', body?: unknown): Promise<T | null> {
  try {
    const response = await authenticatedFetch(url, method === 'GET' ? undefined : { method, body: JSON.stringify(body ?? {}) });
    if (!response.ok) return null;
    const json = (await response.json()) as { data?: T };
    return json.data ?? null;
  } catch {
    return null;
  }
}

export const mailboxApi = {
  view: () => call<MailboxView>('/api/mailbox'),
  poll: () => call<MailboxView>('/api/mailbox/poll', 'POST'),
  /** Opens the channel-setup conversation in the user's usual mode (the one the composer last used). */
  channelChat: async (projectPath: string) => {
    let permissionMode: string | null = null;
    permissionMode = readPermissionModeDefault('claude');
    const started = await call<{ sessionId: string; title: string }>('/api/mailbox/channel-chat', 'POST', { projectPath, ...(permissionMode ? { permissionMode } : {}) });
    if (started && permissionMode) {
      try { localStorage.setItem(`permissionMode-${started.sessionId}`, permissionMode); } catch { /* the composer falls back to its own default */ }
    }
    return started;
  },
  setRuleEnabled: async (id: string, enabled: boolean) => (await call<{ changed: boolean }>(`/api/mailbox/rules/${encodeURIComponent(id)}/enabled`, 'POST', { enabled }))?.changed === true,
  removeRule: async (id: string) => (await call<{ removed: boolean }>(`/api/mailbox/rules/${encodeURIComponent(id)}`, 'DELETE'))?.removed === true,
  setAutoPaused: (paused: boolean) => call<MailboxView>('/api/mailbox/auto', 'POST', { paused }),
  removeChannel: async (id: string) => (await call<{ removed: boolean }>(`/api/mailbox/channels/${encodeURIComponent(id)}`, 'DELETE'))?.removed === true,
  /** A new conversation in the channel's project where Claude shows what the app sends and asks what to change. */
  editChat: async (channel: { id: string; name: string; projectPath: string }) => {
    try {
      const response = await api.scheduledMessages.createInNewChat({
        projectPath: channel.projectPath,
        title: i18n.t('common:mailbox.editChatTitle', { name: channel.name }),
        content: i18n.t('common:mailbox.editChatPrompt', { name: channel.name, id: channel.id }),
        scheduledFor: new Date().toISOString(),
      } as never);
      if (!response.ok) return null;
      const json = (await response.json()) as { data?: { sessionId?: string } };
      return json.data?.sessionId ? { sessionId: json.data.sessionId } : null;
    } catch {
      return null;
    }
  },
  start: (id: string) => call<{ sessionId: string; title: string }>(`/api/mailbox/items/${encodeURIComponent(id)}/start`, 'POST'),
  done: (id: string) => call<{ changed: boolean }>(`/api/mailbox/items/${encodeURIComponent(id)}/done`, 'POST'),
  reopen: (id: string) => call<{ changed: boolean }>(`/api/mailbox/items/${encodeURIComponent(id)}/reopen`, 'POST'),
};

/** The items that still want the user: to-dos nobody started yet. */
export const isOpen = (item: MailboxItem) => item.todo && item.state === 'new';
