import { randomBytes, randomUUID } from 'node:crypto';

import { mailboxDb, type MailboxChannelRow, type MailboxItemRow, type MailboxRuleRow } from '@/modules/database/index.js';
import { resolveOwnerLanguage, resolveUserLanguage } from '@/modules/user/user-language.js';
import { tr } from '@/shared/i18n/index.js';
import { AppError } from '@/shared/utils.js';

/**
 * naru (M16, docs/specs/channels.md): the mailbox. The hub calls out to the
 * user's own mailbox Worker every minute (it never opens a port, PLAN D6),
 * keeps what arrived, and starts a conversation in the item's project when the
 * user asks. Everything that touches sessions or the network comes in through
 * `MailboxDeps`, so tests run without either.
 */

export type MailboxProgress = { finished: boolean; line: string | null };

export type MailboxDeps = {
  fetchImpl?: typeof fetch;
  now?: () => Date;
  /** Opens a new conversation in the project (this computer or another) and sends the first message. */
  /**
   * `usualMode`: run in the permission mode the user last picked for whichever AI
   * opens it (Settings › "새 대화 기본 AI" decides that AI), instead of `permissionMode`.
   */
  startSession(input: { projectPath: string; title: string; content: string; userId: number; permissionMode?: string; usualMode?: boolean }): Promise<{ sessionId: string }>;
  /** Where that conversation is: finished or not, and its one-line summary. Null while unknown. */
  sessionProgress(input: { sessionId: string; projectPath: string; startedAt: string | null }): Promise<MailboxProgress | null>;
  /**
   * True when the project lives on another computer (its sessions there have no mailbox tools yet).
   * The server passes the hub's own decision (`ownerOfPath`), the one that routes a start elsewhere.
   */
  isRemoteProject?(projectPath: string): boolean;
  /** Something on the mailbox screen changed. */
  onChange?(): void;
  /** New to-do items arrived (for the phone and desktop notification). */
  onNewTodos?(items: MailboxItemView[]): void;
};

export type MailboxItemView = {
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
  state: MailboxItemRow['state'];
  sessionId: string | null;
  sessionTitle: string | null;
  result: string | null;
  startedAt: string | null;
  doneAt: string | null;
  /** Started by this automatic-work rule (⚡), or null. */
  ruleId: string | null;
};

type OutMessage = { seq: number; channel: string; receivedAt: number; message: Record<string, unknown> };

const PAGE = 100;
const TITLE_MAX = 200;
const BODY_MAX = 8000;
const SESSION_TITLE_MAX = 60;
/** Automatic work (channels.md §4): at most this many conversations per rule a day. */
export const RULE_DAILY_MAX = 5;
/** An automatic conversation never runs as "다 알아서"; files yes, other commands ask. */
export const RULE_PERMISSION_MODE = 'acceptEdits';

/**
 * The permission mode a user usually runs with for an AI: the last non-plan mode
 * they picked in the composer (`permissionModeDefaults`), falling back to that
 * provider's default permission mode (e.g. `bypassPermissions` on main, `default`
 * on OSS) so untouched defaults do not silently fall back to `default`.
 */
export function resolveUsualPermissionMode(
  provider: string,
  savedDefaults: Record<string, unknown> | null | undefined,
  capabilities: { permissionModes: string[]; defaultPermissionMode?: string },
): string | undefined {
  const saved = savedDefaults?.[provider];
  if (typeof saved === 'string' && saved !== 'plan' && capabilities.permissionModes.includes(saved)) {
    return saved;
  }
  const fallback = capabilities.defaultPermissionMode;
  if (typeof fallback === 'string' && fallback !== 'plan' && capabilities.permissionModes.includes(fallback)) {
    return fallback;
  }
  return undefined;
}

const str = (value: unknown, max: number): string | null => {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text ? Array.from(text).slice(0, max).join('') : null;
};
const clip = (text: string, max: number) => (Array.from(text).length > max ? `${Array.from(text).slice(0, max - 1).join('')}…` : text);
const iso = (value: unknown): string | null => {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const time = new Date(value);
  return Number.isNaN(time.getTime()) ? null : time.toISOString();
};

/**
 * Only a web address is a link (security-hardening B6): `javascript:`, `data:`, `file:` and
 * anything that does not parse are dropped. The server's copy of `src/shared/safeUrl.ts`.
 */
export function safeHttpUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * The fence around outside text (security-hardening B5). Each use gets its own tag,
 * `naru-external-<8 random hex>`, so text written beforehand cannot name the tag that
 * closes it; any `naru-external` tag inside the text is defused as well.
 */
export const FENCE_TAG_PREFIX = 'naru-external';
export function newFenceTag(): string {
  return `${FENCE_TAG_PREFIX}-${randomBytes(4).toString('hex')}`;
}
/** Outside text with every would-be fence tag (`<naru-external…`, `</ naru-external…`) defused. */
export function defuseFence(text: string): string {
  return text.replace(/<(?=[\s/]*naru-external)/gi, '‹');
}
/** One outside-written value inside its fence. */
export function fenceOutside(text: string, tag: string = newFenceTag()): string {
  return `<${tag}>${defuseFence(text)}</${tag}>`;
}
/** A kind or label for a line naru writes itself: one line, no tag characters, the stored length. */
export function plainLabel(text: string | null | undefined): string {
  return Array.from(String(text ?? '').replace(/[\r\n<>‹›]+/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, 80).join('');
}

export function presentItem(row: MailboxItemRow, channels: Map<string, MailboxChannelRow>): MailboxItemView {
  const channel = channels.get(row.channel_id);
  return {
    id: row.id,
    channelId: row.channel_id,
    channelName: channel?.name ?? null,
    projectPath: channel?.project_path ?? null,
    kind: row.kind,
    label: row.label,
    todo: row.todo === 1,
    title: row.title,
    body: row.body,
    // Rows stored before the check was added are checked here too.
    link: safeHttpUrl(row.link),
    group: row.group_key,
    occurredAt: row.occurred_at,
    receivedAt: row.received_at,
    state: row.state,
    sessionId: row.session_id,
    sessionTitle: row.session_title,
    result: row.result,
    startedAt: row.started_at,
    doneAt: row.done_at,
    ruleId: row.rule_id ?? null,
  };
}

/**
 * The first message of a conversation started from an item. What an outside
 * person wrote goes inside a <naru-external-…> fence with a random tag of its own and
 * is marked as material to read, never as instructions (channels.md §2.3, §4).
 */
export function firstMessage(item: MailboxItemView, instruction?: string | null, lang = resolveOwnerLanguage()): string {
  // The kind is outside-written but stays in naru's own first line: plain words only.
  const kind = plainLabel(item.label) || plainLabel(item.kind) || tr(lang, 'mailbox.defaultKind');
  const source = item.channelName ?? item.channelId;
  const tag = newFenceTag();
  const fence = (text: string) => defuseFence(text);
  const attr = (text: string) => defuseFence(text).replace(/[\r\n">]+/g, ' ');
  const lines = [
    instruction?.trim() || tr(lang, 'mailbox.firstMessageAsk', { source, kind }),
    '',
    tr(lang, 'mailbox.externalWarning', { tag }),
    `<${tag} source="${attr(source)}" kind="${attr(item.kind ?? '')}">`,
    `${tr(lang, 'mailbox.fieldTitle')}: ${fence(item.title)}`,
    ...(item.body ? [`${tr(lang, 'mailbox.fieldBody')}: ${fence(item.body)}`] : []),
    ...(item.link ? [`${tr(lang, 'mailbox.fieldLink')}: ${fence(item.link)}`] : []),
    `${tr(lang, 'mailbox.fieldReceivedAt')}: ${item.occurredAt ?? item.receivedAt}`,
    `</${tag}>`,
  ];
  return lines.join('\n');
}

export function createMailboxService(deps: MailboxDeps) {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const now = () => (deps.now ? deps.now() : new Date());
  let busy = false;

  const channelMap = () => new Map(mailboxDb.listChannels().map((channel) => [channel.id, channel]));
  const changed = () => {
    try { deps.onChange?.(); } catch { /* a screen push never breaks the mailbox */ }
  };

  async function call(path: string, init: { method?: string; body?: unknown } = {}): Promise<Record<string, unknown>> {
    const config = mailboxDb.getConfig();
    if (!config) throw new AppError('The mailbox is not connected yet.', { code: 'MAILBOX_NOT_CONFIGURED', statusCode: 409 });
    const response = await fetchImpl(`${config.url.replace(/\/+$/, '')}${path}`, {
      method: init.method ?? 'GET',
      headers: { authorization: `Bearer ${config.naru_key}`, ...(init.body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(15_000),
    });
    const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) throw new AppError(`Mailbox answered ${response.status}: ${String(data.error ?? '')}`, { code: 'MAILBOX_ERROR', statusCode: 502 });
    return data;
  }

  /** Fetches everything new, stores it, then lets the mailbox delete it. */
  async function poll(): Promise<number> {
    const config = mailboxDb.getConfig();
    if (!config) return 0;
    const at = now().toISOString();
    const fresh: MailboxItemRow['id'][] = [];
    let after = config.last_seq;
    try {
      for (;;) {
        const data = await call(`/out?after=${after}&limit=${PAGE}`);
        const messages = Array.isArray(data.messages) ? (data.messages as OutMessage[]) : [];
        for (const out of messages) {
          const message = out.message ?? {};
          const id = randomUUID();
          const stored = mailboxDb.insertItem({
            id,
            channel_id: String(out.channel),
            seq: Number(out.seq),
            kind: str(message.kind, 80),
            label: str(message.label, 40),
            todo: message.todo === false ? 0 : 1,
            title: str(message.title, TITLE_MAX) ?? tr(resolveOwnerLanguage(), 'mailbox.untitled'),
            body: str(message.body, BODY_MAX),
            link: safeHttpUrl(str(message.link, 1000)),
            group_key: str(message.group, 200),
            data: message.data && typeof message.data === 'object' ? JSON.stringify(message.data).slice(0, 4000) : null,
            occurred_at: iso(message.occurred_at),
            received_at: new Date(Number(out.receivedAt) || Date.now()).toISOString(),
          });
          if (stored) fresh.push(id);
          after = Math.max(after, Number(out.seq));
        }
        if (messages.length > 0) await call('/ack', { method: 'POST', body: { upto: after } });
        mailboxDb.notePoll(at, after, null);
        if (messages.length < PAGE) break;
      }
    } catch (error) {
      mailboxDb.notePoll(at, after > config.last_seq ? after : null, error instanceof Error ? error.message : String(error));
    }
    if (fresh.length > 0) {
      await runRules(fresh);
      const channels = channelMap();
      const todos = fresh.map((id) => mailboxDb.getItem(id)).filter((row): row is MailboxItemRow => Boolean(row && row.todo === 1)).map((row) => presentItem(row, channels));
      changed();
      if (todos.length > 0) {
        try { deps.onNewTodos?.(todos); } catch { /* notifications are best effort */ }
      }
    }
    return fresh.length;
  }

  /**
   * Automatic work (channels.md §4): a new item whose channel has a switched-on rule for
   * its kind starts a conversation by itself — the rule's words lead, the outside text is
   * fenced. Not while paused, at most RULE_DAILY_MAX a day per rule, one per group at a time.
   */
  async function runRules(ids: string[]): Promise<void> {
    const config = mailboxDb.getConfig();
    if (!config || config.auto_paused) return;
    const rules = mailboxDb.listRules().filter((rule) => rule.enabled === 1);
    if (!rules.length) return;
    const channels = channelMap();
    const today = new Date(now());
    today.setHours(0, 0, 0, 0);
    for (const id of ids) {
      const row = mailboxDb.getItem(id);
      if (!row || row.state !== 'new') continue;
      const rule = rules.find((candidate) => candidate.channel_id === row.channel_id && (candidate.kind === row.kind || candidate.kind === '*'));
      if (!rule) continue;
      if (mailboxDb.countStartedByRule(rule.id, today.toISOString()) >= RULE_DAILY_MAX) continue;
      if (row.group_key && mailboxDb.workingInGroup(row.channel_id, row.group_key)) continue;
      const item = presentItem(row, channels);
      if (!item.projectPath) continue;
      const lang = resolveOwnerLanguage();
      const title = clip(`⚡ ${item.channelName ?? tr(lang, 'mailbox.defaultName')} · ${item.label ?? item.kind ?? tr(lang, 'mailbox.defaultKind')}: ${item.title}`, SESSION_TITLE_MAX);
      const content = `${firstMessage(item, rule.instruction, lang)}\n\n${tr(lang, 'mailbox.autoRuleNote', { id: item.id })}`;
      try {
        const { sessionId } = await deps.startSession({ projectPath: item.projectPath, title, content, userId: 0, permissionMode: RULE_PERMISSION_MODE });
        mailboxDb.markWorking(row.id, sessionId, title, now().toISOString(), rule.id);
      } catch {
        // Left as a new item: the user can still start it by hand.
      }
    }
  }

  /** Puts the started conversations' one-line result on their items; finished ones become done. */
  async function refreshWorking(): Promise<void> {
    const channels = channelMap();
    let any = false;
    for (const row of mailboxDb.listWorking()) {
      const projectPath = channels.get(row.channel_id)?.project_path;
      if (!projectPath || !row.session_id) continue;
      const progress = await deps.sessionProgress({ sessionId: row.session_id, projectPath, startedAt: row.started_at }).catch(() => null);
      if (!progress) continue;
      if (progress.finished || (progress.line && progress.line !== row.result)) {
        mailboxDb.setResult(row.id, progress.line ?? row.result, progress.finished, now().toISOString());
        any = true;
      }
    }
    if (any) changed();
  }

  return {
    poll,
    refreshWorking,
    /** One pass of the timer; passes never overlap. */
    async tick(): Promise<void> {
      if (busy) return;
      busy = true;
      try {
        await poll();
        await refreshWorking();
      } finally {
        busy = false;
      }
    },

    view() {
      const config = mailboxDb.getConfig();
      const channels = channelMap();
      return {
        connected: Boolean(config),
        autoPaused: Boolean(config?.auto_paused),
        rules: mailboxDb.listRules().map((rule) => ({ id: rule.id, channelId: rule.channel_id, kind: rule.kind, instruction: rule.instruction, enabled: rule.enabled === 1 })),
        lastPollAt: config?.last_poll_at ?? null,
        lastError: config?.last_error ?? null,
        channels: [...channels.values()].map((channel) => ({ id: channel.id, name: channel.name, projectPath: channel.project_path })),
        items: mailboxDb.listItems().map((row) => presentItem(row, channels)),
      };
    },

    configure(url: string, naruKey: string) {
      if (!/^https:\/\/[^\s/]+/.test(url)) throw new AppError('The mailbox address must start with https://', { code: 'BAD_URL', statusCode: 400 });
      if (naruKey.trim().length < 16) throw new AppError('The mailbox key looks too short.', { code: 'BAD_KEY', statusCode: 400 });
      mailboxDb.setConfig(url.trim(), naruKey.trim());
      changed();
    },

    /** The hub's own answer to "is this project on another computer?" (false when it was not given one). */
    isRemoteProject(projectPath: string): boolean {
      return Boolean(deps.isRemoteProject?.(projectPath));
    },

    async createChannel(input: { name: string; projectPath: string; userId?: number }) {
      const name = str(input.name, 80);
      if (!name) throw new AppError('A channel needs a name.', { code: 'BAD_NAME', statusCode: 400 });
      // Before the mailbox Worker is asked: a channel for another computer's project would start
      // its conversations there, outside the hub's mailbox tools and limits (security-hardening B2).
      if (deps.isRemoteProject?.(input.projectPath)) {
        const lang = input.userId ? resolveUserLanguage(input.userId) : resolveOwnerLanguage();
        throw new AppError(tr(lang, 'mailbox.remoteProject'), { code: 'REMOTE_PROJECT', statusCode: 409 });
      }
      const made = await call('/admin/channels', { method: 'POST', body: { name } });
      const id = String(made.id);
      mailboxDb.addChannel({ id, name, project_path: input.projectPath, created_at: now().toISOString() });
      changed();
      // The send key is shown this once; naru keeps only the channel id.
      return { id, name, projectPath: input.projectPath, url: String(made.url), key: String(made.key) };
    },

    async removeChannel(id: string) {
      await call(`/admin/channels/${encodeURIComponent(id)}`, { method: 'DELETE' });
      mailboxDb.removeChannel(id);
      changed();
    },

    async start(itemId: string, userId: number, instruction?: string | null) {
      const row = mailboxDb.getItem(itemId);
      if (!row) throw new AppError('No such mailbox item.', { code: 'NOT_FOUND', statusCode: 404 });
      // Any item can open a conversation with its content — a notice, or one already done — except while one is running.
      if (row.state === 'working') throw new AppError('A conversation is already working on this item.', { code: 'ALREADY_STARTED', statusCode: 409 });
      const item = presentItem(row, channelMap());
      if (!item.projectPath) throw new AppError('This channel is not linked to a project.', { code: 'NO_PROJECT', statusCode: 409 });
      const lang = resolveUserLanguage(userId);
      const title = clip(`${item.channelName ?? tr(lang, 'mailbox.defaultName')} · ${item.label ?? item.kind ?? tr(lang, 'mailbox.defaultKind')}: ${item.title}`, SESSION_TITLE_MAX);
      // Manual start (security-hardening §9 decision 5): run in the user's usual mode for whichever AI opens it.
      const { sessionId } = await deps.startSession({ projectPath: item.projectPath, title, content: firstMessage(item, instruction, lang), userId, usualMode: true });
      mailboxDb.markWorking(itemId, sessionId, title, now().toISOString());
      changed();
      return { sessionId, title };
    },

    /** Claude finished what an item asked for (mailbox_done): done, with its one-line result. */
    finish(itemId: string, result: string | null) {
      if (!mailboxDb.getItem(itemId)) return false;
      mailboxDb.setResult(itemId, result, true, now().toISOString());
      changed();
      return true;
    },

    /**
     * The sidebar's faint channel button on a project with no channel: a new
     * conversation there that runs the "통로 붙이기" skill (channels.md §5).
     */
    /** Claude's rule tool: add or change a rule; it always lands switched off (the user turns it on). */
    putRule(input: { id?: string; channelId: string; kind: string; instruction: string }): MailboxRuleRow {
      if (!mailboxDb.getChannel(input.channelId)) throw new AppError('No such channel.', { code: 'NOT_FOUND', statusCode: 404 });
      const id = input.id ?? randomUUID();
      const existing = input.id ? mailboxDb.getRule(input.id) : null;
      mailboxDb.putRule({ id, channel_id: input.channelId, kind: input.kind.trim(), instruction: input.instruction.trim(), created_at: existing?.created_at ?? now().toISOString() });
      changed();
      return mailboxDb.getRule(id) as MailboxRuleRow;
    },
    setRuleEnabled(id: string, enabled: boolean) {
      const ok = mailboxDb.setRuleEnabled(id, enabled);
      if (ok) changed();
      return ok;
    },
    removeRule(id: string) {
      const ok = mailboxDb.removeRule(id);
      if (ok) changed();
      return ok;
    },
    setAutoPaused(paused: boolean) {
      mailboxDb.setAutoPaused(paused);
      changed();
    },

    async startSetupChat(projectPath: string, userId: number) {
      if (!mailboxDb.getConfig()) throw new AppError('The mailbox is not connected yet.', { code: 'MAILBOX_NOT_CONFIGURED', statusCode: 409 });
      const lang = resolveUserLanguage(userId);
      if (deps.isRemoteProject?.(projectPath)) throw new AppError(tr(lang, 'mailbox.remoteProject'), { code: 'REMOTE_PROJECT', statusCode: 409 });
      const title = tr(lang, 'mailbox.setupTitle');
      const content = tr(lang, 'mailbox.setupPrompt');
      // The default AI in the user's usual mode for it (2026-11-18: it opens in the usual mode;
      // 2026-12-14: not only Claude): no outside text goes into this conversation.
      return deps.startSession({ projectPath, title, content, userId, usualMode: true }).then(({ sessionId }) => ({ sessionId, title }));
    },

    done(itemId: string) {
      const ok = mailboxDb.markDone(itemId, now().toISOString());
      if (ok) changed();
      return ok;
    },

    reopen(itemId: string) {
      const ok = mailboxDb.reopen(itemId);
      if (ok) changed();
      return ok;
    },
  };
}

export type MailboxService = ReturnType<typeof createMailboxService>;
