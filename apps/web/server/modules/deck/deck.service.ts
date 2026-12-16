import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { appConfigDb, isTestProjectPath, projectsDb, sessionsDb, workLogDb } from '@/modules/database/index.js';
import type { WorkLogRow } from '@/modules/database/index.js';
import { readSessionFlows, scheduleWhen, sessionStatus } from '@/modules/flow/index.js';
import type { BoardSnapshot } from '@/modules/flow/index.js';

/**
 * naru (M15, docs/specs/deck.md §5–§6): what one computer tells the deck.
 *
 * Every computer answers GET /api/deck/sessions with its sessions of the last day,
 * each already put in a deck state and carrying what the strip shows. The hub merges
 * the answers (hub.aggregate.ts) and the desktop app hands them to the deck plugin,
 * which seats them on keys. Nothing here calls a model: the strip's own title and
 * line come from the summarizer (session_digest.deck_head / deck_line).
 */

/**
 * §6.1: wait = 정할 것 (to decide), run = 하는 중 (working), new = 끝남·안 봄 (done, unseen), seen = 끝남·봄 (done, seen; 잔잔한 물, "calm water"), stop = 멈춤
 * (stopped), limit = 예약 (scheduled).
 */
export type DeckState = 'wait' | 'run' | 'new' | 'seen' | 'stop' | 'limit';

export type DeckTurn = {
  index: number;
  startedAt: string;
  endedAt: string;
  /** What the user asked (≤ ASK_CHARS). */
  ask: string;
  /** First sentence of the turn's longest reply (free, at once). */
  preview: string | null;
  /** The summarizer's line for the turn, when it has one. */
  head: string | null;
  outcome: string;
  files: number;
  commits: number;
  lastCommit: string | null;
};

export type DeckSession = {
  sessionId: string;
  provider: string;
  /** The session's name (a name the user set wins; otherwise the summarizer's title). */
  title: string | null;
  projectName: string | null;
  state: DeckState;
  waiting: 'question' | 'approval' | 'confirm' | null;
  /** What the question or approval is about (the board's text), for the strip's 질문 page. */
  waitingDetail: string | null;
  /** When the session entered this state: the turn's start while running, its end otherwise. */
  since: string;
  turnCount: number;
  deckHead: string | null;
  deckLine: string | null;
  statusLine: string | null;
  next: string | null;
  waitingFor: string | null;
  /** A pending schedule the user or Claude set ("내일 09:00 · 리포트 보내기"); the state is then 예약 (`limit`). */
  schedule: string | null;
  latest: DeckTurn | null;
};

export const DECK_WINDOW_MS = 24 * 60 * 60 * 1000;
const ASK_CHARS = 120;

/**
 * naru (2026-11-21, "too much left-over work piles up on the dial"): a program on the
 * computer calling `claude -p` (one automation app made 77 one-turn calls in a day, each
 * ending with a question → 68 "정할 것" ("to decide") keys) writes a transcript like any session,
 * but nobody is waiting on it. Claude marks those lines `"entrypoint":"sdk-cli"`;
 * naru's own turns are `sdk-ts` and the terminal is `cli`. The deck goes by the
 * transcript's latest line, so a scripted session resumed in naru comes back.
 */
const SCRIPTED_TAIL_BYTES = 16 * 1024;
const scriptedCache = new Map<string, { size: number; scripted: boolean }>();

export function isScriptedTranscript(filePath: string | null | undefined): boolean {
  if (!filePath) return false;
  let fd: number | null = null;
  try {
    const { size } = fs.statSync(filePath);
    const cached = scriptedCache.get(filePath);
    if (cached && cached.size === size) return cached.scripted;
    fd = fs.openSync(filePath, 'r');
    const length = Math.min(size, SCRIPTED_TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, size - length);
    const found = [...buffer.toString('utf8').matchAll(/"entrypoint":"([a-z-]+)"/g)];
    const scripted = found.length > 0 && found[found.length - 1][1] === 'sdk-cli';
    if (scriptedCache.size > 2000) scriptedCache.clear();
    scriptedCache.set(filePath, { size, scripted });
    return scripted;
  } catch {
    return false;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

const oneLine = (text: string | null | undefined, max: number) => (text ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

function jsonArray<T>(value: string | null | undefined): T[] {
  try {
    const parsed = JSON.parse(value ?? '[]') as unknown;
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function presentTurn(row: WorkLogRow): DeckTurn {
  const commits = jsonArray<{ subject?: string }>(row.commits);
  return {
    index: row.turn_index,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    ask: oneLine(row.ask, ASK_CHARS),
    preview: row.preview || null,
    head: row.head || null,
    outcome: row.outcome,
    files: jsonArray<string>(row.files).length,
    commits: commits.length,
    lastCommit: commits.length ? oneLine(commits[commits.length - 1]?.subject, 80) || null : null,
  };
}

/**
 * The deck state of one session (§6.1), from the same rule the flow view uses
 * (sessionStatus) plus two things the deck needs: a stopped or failed last turn,
 * and whether a finished turn was opened since (the board's readAt).
 */
export function deckStateOf(last: WorkLogRow | null, board: BoardSnapshot, now = Date.now()): { state: DeckState; waiting: DeckSession['waiting'] } {
  const { status, waiting } = sessionStatus(last, board, now);
  if (status === 'mine') return { state: 'wait', waiting: waiting === 'question' ? 'question' : 'approval' };
  if (status === 'running') return { state: 'run', waiting: null };
  if (status === 'limit') return { state: 'limit', waiting: null };
  if (waiting === 'confirm') return { state: 'wait', waiting: 'confirm' };
  if (last && (last.outcome === 'stopped' || last.outcome === 'error')) return { state: 'stop', waiting: null };
  if (!last) return { state: 'seen', waiting: null };
  const readAt = board?.readAt ? Date.parse(board.readAt) : 0;
  return { state: readAt >= Date.parse(last.ended_at) ? 'seen' : 'new', waiting: null };
}

/**
 * `busy`: sessions this computer still has working — a turn running, or background agents and
 * shells that outlived their turn (the sidebar's running list). Without it a session whose turn
 * ended while its agents kept going showed "끝" ("done") on the deck (2026-11-16).
 */
export function buildDeckSessions(input: { boardSnapshot: (sessionId: string) => BoardSnapshot; now?: number; windowMs?: number; busy?: ReadonlySet<string> }): DeckSession[] {
  const now = input.now ?? Date.now();
  const from = new Date(now - (input.windowMs ?? DECK_WINDOW_MS)).toISOString();
  const to = new Date(now + 60_000).toISOString();
  const rows: DeckSession[] = [];
  const spans = workLogDb.listSessionsBetween(from, to);
  // The flow view's reading of each session, for its pending schedule (the user's or Claude's, not naru's own resumes).
  const flows = readSessionFlows(spans.map((span) => span.session_id), now);
  for (const span of spans) {
    const session = sessionsDb.getSessionById(span.session_id);
    // Archived in naru (also from the deck's bottom side key) = off the deck; new activity brings it back.
    if (!session || session.isArchived || session.subagent_parent_session_id) continue;
    if (session.provider === 'claude' && isScriptedTranscript(session.jsonl_path)) continue;
    const projectPath = session.project_path ?? span.project_path ?? null;
    if (isTestProjectPath(projectPath)) continue;
    const last = workLogDb.getLastTurn(span.session_id);
    const board = input.boardSnapshot(span.session_id);
    const decided = deckStateOf(last, board, now);
    const { waiting } = decided;
    const flow = flows.get(span.session_id);
    const schedule = flow?.scheduledAt ? (flow.lineKind === 'scheduled' && flow.lineText ? flow.lineText : scheduleWhen(flow.scheduledAt, flow.repeat, now)) : null;
    const idle = decided.state === 'new' || decided.state === 'seen' || decided.state === 'stop';
    // Agents still running after the turn: still working, not finished. Then a pending schedule: 예약, not finished
    // (2026-11-16). A question, a decision or a limit keeps its own state.
    const state: DeckState = idle && input.busy?.has(span.session_id) ? 'run' : idle && schedule ? 'limit' : decided.state;
    const digest = workLogDb.getDigest(span.session_id);
    const project = projectPath ? projectsDb.getProjectPath(projectPath) : null;
    rows.push({
      sessionId: span.session_id,
      provider: session.provider,
      title: session.custom_name || digest?.title || null,
      projectName: project?.custom_project_name || (projectPath ? path.basename(projectPath) : null),
      state,
      waiting,
      waitingDetail: waiting === 'question' || waiting === 'approval' ? oneLine(board?.waitingDetail, 120) || null : null,
      since: last ? (state === 'run' ? last.started_at : last.ended_at) : span.last_ended_at,
      turnCount: span.turn_count,
      deckHead: digest?.deck_head ?? null,
      deckLine: digest?.deck_line ?? null,
      statusLine: digest?.status_line ?? null,
      next: digest?.next ?? null,
      waitingFor: digest?.waiting ?? null,
      schedule,
      latest: last ? presentTurn(last) : null,
    });
  }
  return rows;
}

/**
 * The deck's settings (§10), kept on the computer the deck is plugged into.
 * `finishSummary` ("끝나면 바로 요약") is the wish; the desktop app's deck link copies it
 * into every computer's summarizer `onFinish` (§7), since each computer summarizes its own.
 */
export type DeckSettings = {
  /** theme (§21) = naru's theme: 수묵 wears the 한지 / 먹 boards below, any other theme its own colours. */
  style: 'theme' | 'sumuk' | 'plain';
  ground: 'hanji' | 'ink';
  titleFont: 'sans' | 'gungseo';
  nightInk: boolean;
  idleStrip: 'landscape' | 'count' | 'clock';
  scope: 'all' | 'local';
  /** Key order (§20.1): recent = latest finished first (default since 2026-12-07); urgent = 정할 것 first, seats kept. */
  order: 'recent' | 'urgent';
  keepSeats: boolean;
  seenHours: 1 | 3 | 24;
  finishBanner: boolean;
  /** After its loud seconds a note stays on the strip as a sheet until it is seen (§6.3); off = it goes, as before. */
  noteStay: boolean;
  sideBottom: 'usage' | 'clock' | 'running' | 'blank';
  finishSummary: boolean;
  /** The patched DeckBridge draws the strip as one 800-px picture (apps/deck/deckbridge); off = four separate zones. */
  stripJoined: boolean;
  /** Sessions hidden from the deck only (still in naru), until they do something new after `at`. */
  hidden: Array<{ key: string; at: string }>;
};

export const DEFAULT_DECK_SETTINGS: DeckSettings = {
  style: 'theme',
  ground: 'hanji',
  titleFont: 'sans',
  nightInk: true,
  idleStrip: 'landscape',
  scope: 'all',
  order: 'recent',
  keepSeats: true,
  seenHours: 3,
  finishBanner: true,
  noteStay: true,
  sideBottom: 'usage',
  finishSummary: true,
  stripJoined: true,
  hidden: [],
};

const SETTINGS_KEY = 'deck.settings';

const oneOf = <T extends string | number>(value: unknown, allowed: readonly T[], fallback: T): T => (allowed.includes(value as T) ? (value as T) : fallback);
const bool = (value: unknown, fallback: boolean) => (typeof value === 'boolean' ? value : fallback);

const HIDDEN_MAX = 300;
function hiddenList(value: unknown): DeckSettings['hidden'] {
  if (!Array.isArray(value)) return [];
  const byKey = new Map<string, string>();
  for (const entry of value) {
    const key = typeof entry?.key === 'string' ? entry.key.slice(0, 200) : '';
    const at = typeof entry?.at === 'string' && Number.isFinite(Date.parse(entry.at)) ? entry.at : '';
    if (key && at) byKey.set(key, at);
  }
  return [...byKey].map(([key, at]) => ({ key, at })).slice(-HIDDEN_MAX);
}

export function normalizeDeckSettings(value: Partial<Record<keyof DeckSettings, unknown>>): DeckSettings {
  const d = DEFAULT_DECK_SETTINGS;
  return {
    style: oneOf(value.style, ['theme', 'sumuk', 'plain'] as const, d.style),
    ground: oneOf(value.ground, ['hanji', 'ink'] as const, d.ground),
    titleFont: oneOf(value.titleFont, ['sans', 'gungseo'] as const, d.titleFont),
    nightInk: bool(value.nightInk, d.nightInk),
    idleStrip: oneOf(value.idleStrip, ['landscape', 'count', 'clock'] as const, d.idleStrip),
    scope: oneOf(value.scope, ['all', 'local'] as const, d.scope),
    order: oneOf(value.order, ['recent', 'urgent'] as const, d.order),
    keepSeats: bool(value.keepSeats, d.keepSeats),
    seenHours: oneOf(Number(value.seenHours), [1, 3, 24] as const, d.seenHours),
    finishBanner: bool(value.finishBanner, d.finishBanner),
    noteStay: bool(value.noteStay, d.noteStay),
    sideBottom: oneOf(value.sideBottom, ['usage', 'clock', 'running', 'blank'] as const, d.sideBottom),
    finishSummary: bool(value.finishSummary, d.finishSummary),
    stripJoined: bool(value.stripJoined, d.stripJoined),
    hidden: hiddenList(value.hidden),
  };
}

export function readDeckSettings(): DeckSettings {
  try {
    return normalizeDeckSettings(JSON.parse(appConfigDb.get(SETTINGS_KEY) ?? '{}'));
  } catch {
    return { ...DEFAULT_DECK_SETTINGS };
  }
}

export function writeDeckSettings(value: Partial<Record<keyof DeckSettings, unknown>>): DeckSettings {
  const next = normalizeDeckSettings({ ...readDeckSettings(), ...value });
  appConfigDb.set(SETTINGS_KEY, JSON.stringify(next));
  return next;
}

// ── Is a deck here? (§10: the settings show on the computer the deck is plugged into) ──

/** The Elgato app's plugin folder for the naru deck plugin on this computer. */
export function deckPluginDir(): string {
  const id = 'com.naru.deck.sdPlugin';
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Elgato', 'StreamDeck', 'Plugins', id);
  return path.join(os.homedir(), 'Library', 'Application Support', 'com.elgato.StreamDeck', 'Plugins', id);
}

/** OpenDeck's plugin folder on this computer (optional GPL-3.0 host, installed separately by the user). */
export function openDeckPluginDir(): string {
  const id = 'com.naru.deck.sdPlugin';
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'me.amankhanna.opendeck', 'plugins', id);
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'me.amankhanna.opendeck', 'plugins', id);
  return path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'me.amankhanna.opendeck', 'plugins', id);
}

let deckSeenAt: number | null = null;
/** The desktop app's deck link reads the settings only while the plugin is connected to it. */
export function noteDeckSeen(now = Date.now()): void {
  deckSeenAt = now;
}

let deckThemeSeq = 0;
let deckThemeTag = '0';
/**
 * D3 (deck-universal §5.1): bumped whenever a theme is applied or uiStyle changes so every
 * connected computer's DeckLink detects the change on its next 3 s tick instead of waiting 15 s.
 */
export function noteDeckThemeChanged(themeId?: string | null): string {
  deckThemeSeq += 1;
  deckThemeTag = `${deckThemeSeq}:${themeId || 'default'}`;
  return deckThemeTag;
}

export function getDeckThemeVersion(): string {
  return deckThemeTag;
}

export function deckStatus(now = Date.now()): { pluginInstalled: boolean; seenAt: string | null; connected: boolean } {
  let pluginInstalled = false;
  try {
    pluginInstalled = fs.existsSync(path.join(deckPluginDir(), 'manifest.json'))
      || fs.existsSync(path.join(openDeckPluginDir(), 'manifest.json'));
  } catch { /* not there */ }
  return { pluginInstalled, seenAt: deckSeenAt ? new Date(deckSeenAt).toISOString() : null, connected: deckSeenAt !== null && now - deckSeenAt < 60_000 };
}
