/**
 * naru (M4, docs/specs/kanban.md): work cards, one per session naru ran.
 * Automatic state transitions, per-field locks, completion proposals,
 * auto-complete with evidence, ordering. Claude updates a card with the
 * `update_card` tool.
 */

export const BOARD_STATES = Object.freeze({
  approval_wait: { label: 'Waiting on you', mine: true, order: 0 },
  review: { label: 'To review', mine: true, order: 1 },
  limit_wait: { label: 'Limit wait', mine: false, order: 2 },
  running: { label: 'Running', mine: false, order: 3 },
  idle: { label: 'Waiting for next step', mine: false, order: 4 },
  done: { label: 'Done', mine: false, order: 5 },
});

export type BoardState = keyof typeof BOARD_STATES;
export type TurnOutcome = 'done' | 'failed' | 'aborted';

/** A session whose turn ended and which the user has not opened since (sidebar "Finished"). */
export type FinishedUnread = { sessionId: string; projectPath: string | null; purpose: string | null; summary: string | null; finishedAt: string; outcome: TurnOutcome; state: BoardState };

/** States where the session is still busy or already in "Working now" (running, needs you, limit wait). */
const STILL_WORKING: ReadonlySet<BoardState> = new Set(['running', 'approval_wait', 'limit_wait']);

/** Whether a card counts as finished and unread: the turn ended after the last read and nothing is going on. */
export function isFinishedUnread(card: Card): boolean {
  if (!card.turnEndedAt || !card.turnOutcome || STILL_WORKING.has(card.state)) return false;
  return !card.readAt || Date.parse(card.readAt) < Date.parse(card.turnEndedAt);
}
export type ChecklistItem = { t: string; done: boolean };
export type CardLocks = { purpose?: boolean; doneCriteria?: boolean; closer?: boolean };
export type WaitingFor = { kind: 'approval' | 'question' | 'limit' | 'review'; detail: string; until?: string | null } | null;

export type Card = {
  sessionId: string;
  projectPath: string | null;
  purpose: string | null;
  purposeSource: 'user' | 'claude' | 'auto' | null;
  doneCriteria: string | null;
  criteriaSource: 'user' | 'claude' | 'auto' | null;
  closer: 'claude' | 'user' | null;
  checklist: ChecklistItem[];
  newTask: string | null;
  locks: CardLocks;
  state: BoardState;
  stateSince: string;
  waitingFor: WaitingFor;
  summary: string | null;
  nextStep: string | null;
  evidence: string[];
  decisions: Array<{ at: string; text: string }>;
  prUrl: string | null;
  pinned: boolean;
  failureStreak: number;
  lastActivityAt: string;
  completedAt: string | null;
  createdAt: string;
  /** naru: when the last turn ended and how — the sidebar's "Finished" group (unset on cards made before it). */
  turnEndedAt?: string | null;
  turnOutcome?: TurnOutcome | null;
  /** naru: when the user last opened the session after a turn ended. */
  readAt?: string | null;
  /** The last turn's permission mode / tools settings, reused when the board sends a reply. */
  lastRunOptions?: Record<string, unknown> | null;
};

/** What Claude passes to `update_card` (all optional). */
export type CardUpdate = {
  purpose?: string;
  doneCriteria?: string;
  closer?: 'claude' | 'user';
  checklist?: ChecklistItem[];
  newTask?: string;
  summary?: string;
  nextStep?: string;
  proposeDone?: boolean;
  evidence?: string[];
  decision?: string;
};

export type CardListOptions = { recentSinceIso?: string | null };

export type CardStore = {
  getCard(sessionId: string): Card | null;
  saveCard(card: Card): Card;
  listCards(projectPath?: string | null, options?: CardListOptions): Card[];
  dropCard(sessionId: string): void;
  recordTransition(sessionId: string, from: string | null, to: string, cause: string, at: string): void;
};

export type BoardServiceOptions = {
  store: CardStore;
  /** Whether a project auto-completes cards Claude closes with evidence (projects.autoCompleteCards). */
  autoCompleteFor?: (projectPath: string | null) => boolean;
  onChanged?: (card: Card, change: { from: string; cause: string } | null) => void;
  now?: () => number;
};

const clip = (value: unknown, max: number): string => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** Fields Claude proposed, applied where a person has not locked them (bridge claudeCardPatch). */
export function claudeCardPatch(card: Card, update: CardUpdate): Partial<Card> {
  const locks = card.locks ?? {};
  const patch: Partial<Card> = {};
  if (update.purpose && !locks.purpose) {
    patch.purpose = clip(update.purpose, 200);
    patch.purposeSource = 'claude';
  }
  if (update.doneCriteria && !locks.doneCriteria) {
    patch.doneCriteria = clip(update.doneCriteria, 500);
    patch.criteriaSource = 'claude';
  }
  if ((update.closer === 'claude' || update.closer === 'user') && !locks.closer) {
    patch.closer = update.closer;
  }
  if (Array.isArray(update.checklist) && update.checklist.length > 0) {
    patch.checklist = normalizeChecklist(update.checklist);
  }
  if (update.newTask) {
    patch.newTask = clip(update.newTask, 200);
  }
  return patch;
}

export function normalizeChecklist(items: unknown): ChecklistItem[] {
  if (!Array.isArray(items)) return [];
  return items
    .map((item) => {
      const record = (item ?? {}) as Record<string, unknown>;
      const text = clip(record.t ?? record.content ?? record.text ?? record.subject ?? '', 160);
      const done = record.done === true || record.status === 'completed';
      return { t: text, done };
    })
    .filter((item) => item.t)
    .slice(0, 30);
}

/** Checklist from a TodoWrite call (`todos: [{ content, status }]`). */
export function checklistFromTodoWrite(input: unknown): ChecklistItem[] | null {
  const todos = (input as { todos?: unknown } | null)?.todos;
  return Array.isArray(todos) ? normalizeChecklist(todos) : null;
}

/**
 * Checklist from the newer task tools (TaskCreate / TaskUpdate). TaskCreate's id
 * only arrives with its result, so creates wait for their tool_result; the list
 * lives for the session (tasks outlive a turn).
 */
export function createTaskChecklist() {
  const tasks = new Map<string, ChecklistItem>();
  const creating = new Map<string, string>();
  const list = () => normalizeChecklist([...tasks.values()]);
  return {
    /** An assistant tool_use block. Returns the new checklist when it changed. */
    onToolUse(block: { id?: string; name?: string; input?: Record<string, unknown> }): ChecklistItem[] | null {
      const input = block.input ?? {};
      if (block.name === 'TaskCreate' && block.id && typeof input.subject === 'string') {
        creating.set(block.id, input.subject);
        return null;
      }
      if (block.name !== 'TaskUpdate' || typeof input.taskId !== 'string') return null;
      const known = tasks.get(input.taskId);
      if (input.status === 'deleted') return tasks.delete(input.taskId) ? list() : null;
      if (!known && typeof input.subject !== 'string') return null;
      tasks.set(input.taskId, {
        t: typeof input.subject === 'string' ? input.subject : (known as ChecklistItem).t,
        done: input.status ? input.status === 'completed' : Boolean(known?.done),
      });
      return list();
    },
    /** A user tool_result block (with the SDK's structured tool_use_result when present). */
    onToolResult(block: { tool_use_id?: string; content?: unknown }, structured?: unknown): ChecklistItem[] | null {
      const subject = block.tool_use_id ? creating.get(block.tool_use_id) : undefined;
      if (subject === undefined) return null;
      creating.delete(block.tool_use_id as string);
      const text = typeof block.content === 'string'
        ? block.content
        : Array.isArray(block.content) ? block.content.map((part) => (part as { text?: string })?.text ?? '').join(' ') : '';
      const id = (structured as { task?: { id?: unknown } } | null)?.task?.id ?? text.match(/#\s*([\w-]+)/)?.[1];
      if (id === undefined || id === null) return null;
      tasks.set(String(id), { t: subject, done: false });
      return list();
    },
  };
}

export function checklistProgress(card: Pick<Card, 'checklist'>): { done: number; total: number } {
  const items = Array.isArray(card.checklist) ? card.checklist : [];
  return { done: items.filter((item) => item.done).length, total: items.length };
}

const TITLE_MAX = 60;
const DISPLAY_PATH_PATTERN = /(?:~|\/(?:Users|home|tmp|private|var|opt|Volumes))(?:\/[^\s/'"`,;:)]+)+/g;

/** A card's one-line name: purpose with paths cut to folder names (bridge compactTitle). */
export function compactTitle(text: string | null | undefined, maxLength = TITLE_MAX): string {
  const clean = String(text ?? '')
    .replace(DISPLAY_PATH_PATTERN, (match) => match.split(/[\\/]/).filter(Boolean).pop() ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean.length <= maxLength) return clean;
  const cut = clean.slice(0, maxLength);
  const space = cut.lastIndexOf(' ');
  return `${(space > maxLength / 2 ? cut.slice(0, space) : cut).replace(/[\s.,·:;-]+$/, '')}…`;
}

/** naru: the session's list title and who set it (sessions.name_source). */
export type SessionTitleInfo = { name: string | null; source: string | null };

function renderTitleLine(title: SessionTitleInfo | null | undefined): string | null {
  if (!title) return null;
  const name = title.name?.trim();
  if (name && title.source === 'manual') return `Title: ${name} (set by the user — do not change)`;
  if (name && title.source === 'card') return `Title: ${name} (yours — change it only when the work's topic changes)`;
  return name ? `Title: unset — set one (lists show "${name}" for now)` : 'Title: unset — set one';
}

/**
 * The card context Claude gets every turn through the UserPromptSubmit hook's
 * additionalContext — never part of the user's message, so it is not shown in
 * the chat or in other clients' history (kanban.md §3). `title` adds the
 * session's list title so Claude keeps it current (naru).
 */
export function renderCardContext(card: Card | null, title?: SessionTitleInfo | null): string {
  if (!card) return '';
  const locks = card.locks ?? {};
  const tag = (locked: boolean | undefined, source: string | null) =>
    locked || source === 'user' ? ' (set by the user — do not change)' : source === 'claude' ? ' (your earlier proposal)' : source === 'auto' ? ' (draft)' : '';
  const closer = card.closer === 'claude'
    ? 'Claude — attach evidence when you propose it is done'
    : card.closer === 'user' ? 'the user — show the result and get their approval or choice' : 'undecided';
  const progress = checklistProgress(card);
  const purpose = card.purposeSource === 'auto' && card.purpose
    // The board needs a title from the first turn on, so a draft is taken from
    // the prompt's first line; it is not an answer to "what is this session for".
    ? `undecided — the board shows a draft taken from your first line ("${card.purpose}"); set a real one`
    : `${card.purpose || 'undecided'}${card.purpose ? tag(locks.purpose, card.purposeSource) : ''}`;
  return [
    '[naru work card for this session]',
    renderTitleLine(title),
    `Purpose: ${purpose}`,
    `Done when: ${card.doneCriteria || 'undecided'}${card.doneCriteria ? tag(locks.doneCriteria, card.criteriaSource) : ''}`,
    `Closed by: ${closer}${card.closer && locks.closer ? ' (set by the user)' : ''}`,
    progress.total > 0 ? `Checklist: ${progress.done}/${progress.total} done` : null,
    'Update it with update_card as the last step of this turn, after your reply.',
  ].filter(Boolean).join('\n');
}

export function createBoardService({ store, autoCompleteFor = () => false, onChanged = () => {}, now = () => Date.now() }: BoardServiceOptions) {
  const iso = (ms = now()) => new Date(ms).toISOString();
  // Per session, what Claude reported this turn via update_card; applied when the turn settles.
  const turnReports = new Map<string, { proposeDone: boolean; evidence: string[] }>();
  // naru (perf-lightweight): `listFinishedUnread` runs on every 5s/3s status poll; keep its
  // result in memory and invalidate on every card write/drop so we never re-parse hundreds
  // of card JSON blobs when nothing changed.
  let finishedUnreadCache: FinishedUnread[] | null = null;
  const persistCard = (card: Card): Card => {
    finishedUnreadCache = null;
    return store.saveCard(card);
  };

  function emit(card: Card, change: { from: string; cause: string } | null = null) {
    try {
      onChanged(card, change);
    } catch {
      // a broadcast failure never breaks the turn
    }
  }

  function ensureCard(sessionId: string, defaults: { projectPath?: string | null; purpose?: string | null; doneCriteria?: string | null; closer?: Card['closer']; locks?: CardLocks; lastRunOptions?: Card['lastRunOptions'] } = {}): Card {
    const existing = store.getCard(sessionId);
    if (existing) return existing;
    const at = iso();
    const locks = { ...(defaults.locks ?? {}) };
    const purpose = defaults.purpose ? clip(defaults.purpose, 200) : null;
    const card = persistCard({
      sessionId,
      projectPath: defaults.projectPath ?? null,
      purpose,
      purposeSource: locks.purpose ? 'user' : purpose ? 'auto' : null,
      doneCriteria: defaults.doneCriteria ?? null,
      criteriaSource: defaults.doneCriteria ? (locks.doneCriteria ? 'user' : 'auto') : null,
      closer: defaults.closer ?? null,
      checklist: [],
      newTask: null,
      locks,
      state: 'idle',
      stateSince: at,
      waitingFor: null,
      summary: null,
      nextStep: null,
      evidence: [],
      decisions: [],
      prUrl: null,
      pinned: false,
      failureStreak: 0,
      lastActivityAt: at,
      completedAt: null,
      createdAt: at,
      ...(defaults.lastRunOptions ? { lastRunOptions: defaults.lastRunOptions } : {}),
    });
    store.recordTransition(sessionId, null, 'idle', 'created', at);
    emit(card, { from: 'none', cause: 'created' });
    return card;
  }

  function transition(sessionId: string, toState: BoardState, cause: string, patch: Partial<Card> = {}): Card | null {
    const card = store.getCard(sessionId);
    if (!card || !BOARD_STATES[toState]) return card;
    const at = iso();
    const changed = card.state !== toState;
    const next = persistCard({
      ...card,
      ...patch,
      state: toState,
      stateSince: changed ? at : card.stateSince,
      lastActivityAt: at,
      completedAt: toState === 'done' ? at : card.state === 'done' ? null : card.completedAt,
    });
    if (changed) store.recordTransition(sessionId, card.state, toState, cause, at);
    emit(next, changed ? { from: card.state, cause } : null);
    return next;
  }

  function update(sessionId: string, patch: Partial<Card>): Card | null {
    const card = store.getCard(sessionId);
    if (!card) return null;
    const next = persistCard({ ...card, ...patch });
    emit(next);
    return next;
  }

  // ── session events ────────────────────────────────────────────────
  function onTurnStarted(sessionId: string, { projectPath = null, firstLine = '', runOptions = null }: { projectPath?: string | null; firstLine?: string; runOptions?: Record<string, unknown> | null } = {}): Card | null {
    const card = ensureCard(sessionId, { projectPath, purpose: clip(firstLine.split('\n')[0], 80) || null });
    turnReports.delete(sessionId);
    return transition(sessionId, 'running', card.state === 'done' ? 'reopened_by_message' : 'turn_started', {
      waitingFor: null,
      ...(runOptions ? { lastRunOptions: runOptions } : {}),
    });
  }

  function onApprovalPending(sessionId: string, detail: string): Card | null {
    if (!store.getCard(sessionId)) return null;
    return transition(sessionId, 'approval_wait', 'approval_requested', { waitingFor: { kind: 'approval', detail: clip(detail, 120) } });
  }

  function onQuestionPending(sessionId: string, detail = ''): Card | null {
    if (!store.getCard(sessionId)) return null;
    return transition(sessionId, 'approval_wait', 'question_asked', { waitingFor: { kind: 'question', detail: clip(detail || "Claude's question", 120) } });
  }

  function onWaitResolved(sessionId: string): Card | null {
    const card = store.getCard(sessionId);
    if (card?.state !== 'approval_wait') return card;
    return transition(sessionId, 'running', 'wait_resolved', { waitingFor: null });
  }

  function onLimitHit(sessionId: string, resetsAt: string | null = null): Card | null {
    if (!store.getCard(sessionId)) return null;
    return transition(sessionId, 'limit_wait', 'limit_hit', { waitingFor: { kind: 'limit', detail: 'usage limit', until: resetsAt } });
  }

  function onChecklist(sessionId: string, checklist: ChecklistItem[]): Card | null {
    if (!store.getCard(sessionId) || checklist.length === 0) return null;
    return update(sessionId, { checklist });
  }

  /** Claude's update_card call: applied at once (respecting locks); proposeDone/evidence wait for the turn to settle. */
  function applyClaudeUpdate(sessionId: string, input: CardUpdate): Card | null {
    const card = store.getCard(sessionId);
    if (!card) return null;
    const patch: Partial<Card> = claudeCardPatch(card, input);
    if (input.summary) patch.summary = clip(input.summary, 300);
    if (typeof input.nextStep === 'string') patch.nextStep = clip(input.nextStep, 300) || null;
    if (Array.isArray(input.evidence) && input.evidence.length > 0) patch.evidence = input.evidence.map((item) => clip(item, 200)).filter(Boolean).slice(0, 10);
    if (input.decision) patch.decisions = [...(card.decisions ?? []), { at: iso(), text: clip(input.decision, 300) }].slice(-20);
    const report = turnReports.get(sessionId) ?? { proposeDone: false, evidence: [] };
    if (input.proposeDone) report.proposeDone = true;
    if (patch.evidence) report.evidence = patch.evidence;
    turnReports.set(sessionId, report);
    if (patch.purpose && patch.purpose !== card.purpose) store.recordTransition(sessionId, card.state, card.state, 'purpose_by_claude', iso());
    return update(sessionId, patch);
  }

  /** Turn ended: limit wait, auto-complete, review, or idle (bridge onTurnSettled). */
  function onTurnSettled(sessionId: string, outcome: 'done' | 'failed' | 'aborted', { fullText = '', limitHit = false, resetsAt = null }: { fullText?: string; limitHit?: boolean; resetsAt?: string | null } = {}): Card | null {
    const card = store.getCard(sessionId);
    if (!card) return null;
    const report = turnReports.get(sessionId) ?? { proposeDone: false, evidence: [] };
    turnReports.delete(sessionId);
    const patch: Partial<Card> = {};
    const prMatch = /https:\/\/github\.com\/[^\s)]+\/pull\/\d+/.exec(fullText);
    if (prMatch) patch.prUrl = prMatch[0];
    if (outcome === 'failed') patch.failureStreak = Number(card.failureStreak ?? 0) + 1;
    if (outcome === 'done') patch.failureStreak = 0;
    // A limit wait resumes by itself, so it does not end the work for the "Finished" group.
    if (!limitHit) Object.assign(patch, { turnEndedAt: iso(), turnOutcome: outcome });
    if (limitHit) {
      return transition(sessionId, 'limit_wait', 'limit_hit', { ...patch, waitingFor: { kind: 'limit', detail: 'usage limit', until: resetsAt } });
    }
    const evidence = report.evidence.length > 0 ? report.evidence : card.evidence;
    if (outcome === 'done' && report.proposeDone && card.closer === 'claude' && evidence.length > 0 && autoCompleteFor(card.projectPath)) {
      return transition(sessionId, 'done', 'auto_close_evidence', { ...patch, waitingFor: null });
    }
    if (outcome === 'done' && (report.proposeDone || (prMatch && !card.prUrl))) {
      return transition(sessionId, 'review', report.proposeDone ? 'propose_done' : 'pr_created', {
        ...patch,
        waitingFor: { kind: 'review', detail: report.proposeDone ? 'completion proposed' : 'PR created' },
      });
    }
    return transition(sessionId, 'idle', `turn_${outcome}`, { ...patch, waitingFor: null });
  }

  // ── people ────────────────────────────────────────────────────────
  /**
   * The card editor: a changed field is set and locked against Claude; an
   * emptied field is cleared and unlocked so Claude may propose it again.
   */
  function editCard(sessionId: string, fields: { purpose?: string; doneCriteria?: string; closer?: string }): Card | null {
    const card = store.getCard(sessionId);
    if (!card) return null;
    const locks = { ...(card.locks ?? {}) };
    const patch: Partial<Card> = {};
    if (fields.purpose !== undefined) {
      const value = clip(fields.purpose, 200);
      if (!value) { locks.purpose = false; } else if (value !== card.purpose) { Object.assign(patch, { purpose: value, purposeSource: 'user' }); locks.purpose = true; }
    }
    if (fields.doneCriteria !== undefined) {
      const value = clip(fields.doneCriteria, 500);
      if (!value) { Object.assign(patch, { doneCriteria: null, criteriaSource: null }); locks.doneCriteria = false; } else if (value !== card.doneCriteria) { Object.assign(patch, { doneCriteria: value, criteriaSource: 'user' }); locks.doneCriteria = true; }
    }
    if (fields.closer !== undefined) {
      const value = fields.closer === 'claude' || fields.closer === 'user' ? fields.closer : null;
      if (!value) { patch.closer = null; locks.closer = false; } else if (value !== card.closer) { patch.closer = value; locks.closer = true; }
    }
    patch.locks = locks;
    return update(sessionId, patch);
  }

  // Closing a card yourself means you have seen it.
  const markDone = (sessionId: string) => transition(sessionId, 'done', 'done_by_human', { waitingFor: null, readAt: iso() });

  /** The user opened the session (or dismissed it from "Finished"). No-op when already read. */
  function markRead(sessionId: string): Card | null {
    const card = store.getCard(sessionId);
    if (!card || !isFinishedUnread(card)) return card;
    return update(sessionId, { readAt: iso() });
  }

  /** Sessions in "Finished": newest first. */
  function listFinishedUnread(): FinishedUnread[] {
    if (finishedUnreadCache !== null) return [...finishedUnreadCache];
    finishedUnreadCache = store.listCards(null)
      .filter(isFinishedUnread)
      .map((card) => ({ sessionId: card.sessionId, projectPath: card.projectPath, purpose: card.purpose, summary: card.summary, finishedAt: card.turnEndedAt as string, outcome: card.turnOutcome as TurnOutcome, state: card.state }))
      .sort((a, b) => Date.parse(b.finishedAt) - Date.parse(a.finishedAt));
    return [...finishedUnreadCache];
  }
  const reopen = (sessionId: string) => transition(sessionId, 'idle', 'reopened', { waitingFor: null });

  /** The session itself is gone (permanent delete), so its card goes with it. */
  function dropCard(sessionId: string): void {
    if (!store.getCard(sessionId)) return;
    finishedUnreadCache = null;
    store.dropCard(sessionId);
    turnReports.delete(sessionId);
  }
  const setPinned = (sessionId: string, pinned: boolean) => update(sessionId, { pinned: Boolean(pinned) });

  /** Board order: pinned → state order → most recent activity (bridge renderBoard). */
  function listCards(projectPath?: string | null, options?: { recentDays?: number | null }): Card[] {
    const recentDays = options?.recentDays;
    const cutoffIso = typeof recentDays === 'number' && Number.isFinite(recentDays) && recentDays > 0
      ? new Date(now() - recentDays * 24 * 60 * 60 * 1000).toISOString()
      : null;
    const raw = store.listCards(projectPath, cutoffIso ? { recentSinceIso: cutoffIso } : undefined);
    const filtered = cutoffIso
      ? raw.filter((card) => card.state !== 'done' || card.lastActivityAt >= cutoffIso)
      : raw;
    return filtered.sort((a, b) =>
      Number(b.pinned) - Number(a.pinned)
      || BOARD_STATES[a.state].order - BOARD_STATES[b.state].order
      || Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt));
  }

  return {
    ensureCard,
    transition,
    update,
    onTurnStarted,
    onApprovalPending,
    onQuestionPending,
    onWaitResolved,
    onLimitHit,
    onChecklist,
    applyClaudeUpdate,
    onTurnSettled,
    editCard,
    markDone,
    reopen,
    dropCard,
    setPinned,
    markRead,
    listFinishedUnread,
    listCards,
    getCard: (sessionId: string) => store.getCard(sessionId),
  };
}

export type BoardService = ReturnType<typeof createBoardService>;
