import fs from 'node:fs';
import path from 'node:path';

import type { SessionTabOwner } from '@/modules/database/index.js';

/**
 * naru (M17, docs/specs/side-view.md §5.2): which Aside tabs belong to a session.
 *
 * Aside's tab list has no owner (measured 2026-11-19: Claude's REPL tabs and an Aside
 * agent's tabs both open as background tabs in the user's own window, and an agent's
 * session record does not name its tabs). So naru reads the tab list right before and
 * right after each of the session's Aside tool calls and keeps what appeared:
 *
 * - `mcp__aside__repl` (and `aside repl` in Bash): new tabs are Claude's; a tab the code
 *   attaches by id, or the active tab when it calls `attachActiveBrowserTab()`, is borrowed.
 * - `mcp__aside__exec` (and `aside exec` / `aside "<prompt>"` in Bash): new tabs are the
 *   agent's. The agent closes its tabs when it ends, so the list is also read every 2 s
 *   while it runs. Only one such run at a time on this computer, or two runs' tabs could
 *   not be told apart (a later one waits in its PreToolUse hook).
 * - Before any of these calls: if a person holds one of this session's tabs in the side
 *   view, the call waits until they let go.
 *
 * A REPL call owns only as many new tabs as Aside says it opened ("Opened a new tab …
 * (url)" in its result), the ones with those addresses first, and never a tab another
 * session already holds: tabs that other conversations or the user open while a long
 * call runs also appear in the list (seen 2026-11-22: two sessions took the same tab).
 * The side view opens only when a call really gave the session a tab to show, not when
 * an Aside call merely starts (2026-11-22: Gmail reads and tab-less calls opened an
 * empty side view). `aside repl` in a shell closes its tabs when the command exits, so
 * the list is also read every 2 s while it runs.
 *
 * Codex and Gemini cannot be held back before a call, so their "before" list is often read
 * when the new tab is already open (2026-12-16: a tab opened that way was taken for an old one and
 * never showed). For them a tab first seen since the call began, on the site its code opens,
 * counts as new all the same; with no earlier list to compare, the address Aside names decides.
 *
 * Only tab ids, owner kinds and times are kept; addresses and titles are compared in
 * memory and never stored or logged (they are the user's page data).
 */

export type ListedTab = { id: string; url: string; title: string; active: boolean };

export type AsideCall =
  | {
    kind: 'repl';
    borrowIds: string[];
    borrowActive: boolean;
    /** The code attaches a tab after its last `openTab(`: the call ends on that attached tab. */
    borrowLast: boolean;
    /** How many tabs the code opens (`openTab(` calls), or null when the code is not known (a shell file that does not exist yet). */
    opens: number | null;
    /** The addresses written in its `openTab('…')` calls (or URLs in a tab-opening snippet): a new tab on one of these sites is shown while the call still runs. */
    openTargets: string[];
    /** `aside repl` in a shell: its tabs close when the command exits. */
    shell: boolean;
    /** True when the snippet drives an existing page (click, goto, type…) without opening or borrowing a new tab. */
    pageWork?: true;
  }
  | { kind: 'agent'; background: boolean };

export type TrackerDeps = {
  listTabs(): Promise<ListedTab[]>;
  recordTab(sessionId: string, targetId: string, owner: SessionTabOwner): void;
  /** Another session already holds this tab. */
  claimedElsewhere?(sessionId: string, targetId: string): boolean;
  /** Aside named this tab's address for this session's call: other sessions let go of it. */
  releaseElsewhere?(sessionId: string, targetId: string): void;
  touchTab(sessionId: string, targetId: string): void;
  closeTab(sessionId: string, targetId: string): void;
  /** The session's known (not closed) Aside tab ids. */
  sessionTabIds(sessionId: string): Set<string>;
  /** A person holds one of this session's tabs in its side view. */
  isHeld(sessionId: string): boolean;
  /** Tell the screens. `turnStart`: the first screen work of this turn (the side view opens). */
  announce(event: { sessionId: string; reason: 'work' | 'tabs'; turnStart: boolean; focus: string | null; agent: boolean }): void;
  /**
   * Optional: a picture of a tab, and keeping it as the session's last scene. Claude's
   * REPL tabs close when its Aside connection ends (seen 2026-11-19 right after the
   * turn), so this is what the side view shows afterwards.
   */
  capture?(targetId: string): Promise<Buffer | null>;
  storeScene?(sessionId: string, targetId: string, picture: Buffer): void;
  now?(): number;
  sleep?(ms: number): Promise<void>;
  /** For tests: the agent poll interval. */
  pollMs?: number;
};

const HOLD_WAIT_MAX_MS = 15 * 60_000;
const AGENT_WAIT_MAX_MS = 10 * 60_000;
const AGENT_POLL_MS = 2_000;
/** A background agent run with no tab after this long frees the one-at-a-time slot. */
const AGENT_NO_TAB_RELEASE_MS = 60_000;
const AGENT_MAX_MS = 10 * 60_000;
const PENDING_MAX_MS = 20 * 60_000;
/** A call that is not held back may be told to us this long after it began. */
const LATE_START_MS = 2_000;
/** A shell REPL's code file bigger than this is not read (the call is then watched as if it opens tabs). */
const MAX_CODE_FILE_BYTES = 512 * 1024;

/** Flags of the `aside` CLI that take a value (aside help exec, 2.26.1215). */
const VALUE_FLAGS = new Set(['--account', '--agent', '--effort', '-m', '--model', '-p', '--provider', '--permission', '--profile', '-s', '--speed', '--timeout', '--title', '--host', '--file']);
const OTHER_SUBCOMMANDS = new Set(['mcp', 'session', 'host', 'account', 'login', 'logout', 'help', 'update']);

/** Splits a shell fragment into words, keeping quoted strings whole (enough to find the subcommand). */
function words(fragment: string): string[] {
  const out: string[] = [];
  const re = /"(?:\\.|[^"\\])*"|'[^']*'|\S+/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(fragment))) out.push(match[0]);
  return out;
}

const unquote = (word: string) => word.replace(/^(["'])(.*)\1$/s, '$2');

/** How many tabs a REPL snippet opens. */
export function countTabOpens(code: string): number {
  return (code.match(/\bopenTab\s*\(/g) ?? []).length;
}

/** The literal addresses a REPL snippet opens (`openTab('https://…')`; falls back to any http(s) URL in a tab-opening snippet, e.g. `const u = '…'; openTab(u)` or `openTab(); page.goto('…')`). */
export function readOpenTargets(code: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (url: string) => {
    if (!seen.has(url)) {
      seen.add(url);
      out.push(url);
    }
  };
  const re = /\bopenTab\s*\(\s*\\?(["'`])(https?:\/\/[^"'`\\\s]+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(code))) add(match[2]);
  if (out.length === 0 && countTabOpens(code) > 0) {
    const anyUrl = /\\?(["'`])(https?:\/\/[^"'`\\\s)]+)\1/g;
    while ((match = anyUrl.exec(code))) add(match[2]);
  }
  return out;
}

/** True when a REPL snippet interacts with an already-open page (`page.click`, `tabs[0].goto`, …), not Gmail/memory/listing. */
function codeWorksPage(code: string): boolean {
  return /\b(?:page|tabs\s*\[\s*\d+\s*\])\s*\.\s*(?:goto|click|dblclick|fill|type|press|hover|check|uncheck|selectOption|setInputFiles|locator|getBy\w+|mouse|keyboard|evaluate|waitFor\w*|goBack|goForward|reload|screenshot|scroll\w*)\b/.test(code)
    || /\b(?:click|fill|type|press|snapshot|navigate)\s*\(\s*(?:page|tabs\s*\[)/.test(code);
}

const isNavigableUrl = (url: string): boolean => /^https?:\/\//i.test(url);

const siteOf = (url: string): string | null => {
  try {
    return new URL(url).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return null;
  }
};

/** A tab on the same site as one the code opens (a redirect inside the site still counts). */
function onTargetSite(url: string, targets: string[]): boolean {
  const site = siteOf(url);
  return Boolean(site) && targets.some((target) => siteOf(target) === site);
}

/**
 * `aside` where a shell runs a command: the start, or after `;` `&` `|` `(` `$(` or a new
 * line, past `VAR=x` assignments and `time`/`nohup`/`env`/`command`/`timeout N`.
 * Not `grep -n aside "src"`, nor a backticked "`aside repl`" in a commit message or a
 * code comment (2026-11-22: a heredoc writing code that mentioned it opened a side view).
 */
const ASIDE_COMMAND = /(?:^|[;&|(\n]|\$\()\s*(?:[A-Za-z_]\w*=\S*\s+)*(?:(?:time|nohup|env|command|timeout\s+\S+)\s+)*(?:["'](?:[^"';&|\n]*\/)?aside(?:\.exe|\.cmd)?["']|(?:[\w./~-]*\/)?aside(?:\.exe|\.cmd)?)(?=\s|$)([^;&|\n]*)/g;

const HEREDOC_RE = /<<-?[ \t]*(['"]?)([A-Za-z_]\w*)\1[^\n]*\n([\s\S]*?)(?:\n[ \t]*\2[ \t]*(?=\n|$)|$)/g;

/** Removes heredoc bodies so text written to files is not read as shell commands, while keeping each body with its header line index. */
function stripHeredocsWithBodies(command: string): { stripped: string; bodiesByLine: Map<number, string[]> } {
  const bodiesByLine = new Map<number, string[]>();
  let stripped = '';
  let last = 0;
  const re = new RegExp(HEREDOC_RE.source, 'g');
  let match: RegExpExecArray | null;
  while ((match = re.exec(command))) {
    const headerEnd = match[0].indexOf('\n');
    const beforeHeaderEnd = command.slice(last, match.index + headerEnd);
    stripped += beforeHeaderEnd;
    const lineIndex = stripped.split('\n').length - 1;
    const list = bodiesByLine.get(lineIndex) ?? [];
    list.push(match[3] ?? '');
    bodiesByLine.set(lineIndex, list);
    last = match.index + match[0].length;
  }
  stripped += command.slice(last);
  return { stripped, bodiesByLine };
}

/** A heredoc's body is file text, not commands: `cat > x.js <<'EOF' … EOF` → `cat > x.js`. */
export function withoutHeredocs(command: string): string {
  return stripHeredocsWithBodies(command).stripped;
}

/** Extracts the REPL code passed via stdin pipe (e.g. `echo "…" | aside repl`), or null when dynamic. */
function pipedReplCode(beforePipe: string, cwd: string | null): string | null {
  const segment = beforePipe.split(/[;&\n]/).pop()?.trim() ?? '';
  const tokens = words(segment);
  if (tokens.length === 0) return null;
  const cmd = path.basename(tokens[0]);
  if (cmd === 'echo' || cmd === 'printf') {
    const text = tokens.slice(1).filter((token) => !token.startsWith('-')).map(unquote).join(' ');
    return text || null;
  }
  if (cmd === 'cat' && tokens.length >= 2 && !tokens[1].startsWith('-')) {
    const file = unquote(tokens[1]);
    try {
      const full = path.isAbsolute(file) ? file : path.resolve(cwd ?? process.cwd(), file);
      if (fs.statSync(full).size > MAX_CODE_FILE_BYTES) return null;
      return fs.readFileSync(full, 'utf8');
    } catch {
      return null;
    }
  }
  return null;
}

/** The code a shell `aside repl` runs: `--file <path>`, a heredoc on the same line, a piped stdin, or inline; null when unknown. */
function shellReplCode(
  args: string[],
  rest: string,
  cwd: string | null,
  context: { stripped: string; matchIndex: number; matchText: string; bodiesByLine: Map<number, string[]> },
): string | null {
  const flag = args.indexOf('--file');
  if (flag >= 0) {
    const file = args[flag + 1] ? unquote(args[flag + 1]) : '';
    if (!file) return null;
    try {
      const full = path.isAbsolute(file) ? file : path.resolve(cwd ?? process.cwd(), file);
      if (fs.statSync(full).size > MAX_CODE_FILE_BYTES) return null;
      return fs.readFileSync(full, 'utf8');
    } catch {
      // Written by the same command (a heredoc), or gone: not known yet.
      return null;
    }
  }
  const lineIndex = context.stripped.slice(0, context.matchIndex).split('\n').length - 1;
  const lineBodies = context.bodiesByLine.get(lineIndex);
  const lineStart = context.stripped.lastIndexOf('\n', context.matchIndex) + 1;
  const beforeOnLine = context.stripped.slice(lineStart, context.matchIndex);
  const piped = /^\s*\|/.test(context.matchText) || /\|\s*$/.test(beforeOnLine);
  const hasHeredoc = /<<-?/.test(rest) || (piped && /<<-?/.test(beforeOnLine));
  if (hasHeredoc && lineBodies && lineBodies.length > 0) {
    return lineBodies.join('\n');
  }
  if (piped) {
    return pipedReplCode(beforeOnLine.replace(/\|\s*$/, ''), cwd);
  }
  return rest;
}

/** What one `aside …` invocation in a shell command is, or null when it does not drive the browser. */
export function classifyAsideShell(fullCommand: string, cwd: string | null = null): AsideCall | null {
  const { stripped: command, bodiesByLine } = stripHeredocsWithBodies(fullCommand);
  const re = new RegExp(ASIDE_COMMAND.source, 'g');
  let found: AsideCall | null = null;
  let match: RegExpExecArray | null;
  while ((match = re.exec(command))) {
    const args = words(match[1] ?? '');
    let first: string | null = null;
    for (let i = 0; i < args.length; i += 1) {
      const arg = args[i];
      if (arg === '--') {
        first = args[i + 1] ?? null;
        break;
      }
      if (arg.startsWith('-')) {
        if (VALUE_FLAGS.has(arg)) i += 1;
        continue;
      }
      first = arg;
      break;
    }
    if (first === null) continue; // `aside --version`, `aside --update`
    if (first === 'repl') {
      if (!found) {
        // The inline code runs past `;` inside its quotes: read to the end of the command.
        const rest = command.slice(match.index + match[0].length - (match[1] ?? '').length);
        const code = shellReplCode(args, rest, cwd, { stripped: command, matchIndex: match.index, matchText: match[0], bodiesByLine });
        const borrows = code === null ? { borrowIds: [], borrowActive: false, borrowLast: false } : readReplBorrows(code);
        const opens = code === null ? null : countTabOpens(code);
        const pageWork = code !== null && opens === 0 && !borrows.borrowActive && borrows.borrowIds.length === 0 && codeWorksPage(code);
        found = {
          kind: 'repl',
          ...borrows,
          opens,
          openTargets: code === null ? [] : readOpenTargets(code),
          shell: true,
          ...(pageWork ? { pageWork: true } : {}),
        };
      }
      continue;
    }
    if (OTHER_SUBCOMMANDS.has(first)) continue;
    // `aside exec …`, `aside "<prompt>"` or `aside https://…`: an agent run. A bare word
    // (`aside guide`, `aside skills`) is another subcommand.
    if (first === 'exec' || /^["']/.test(first) || /^https?:\/\//i.test(first)) return { kind: 'agent', background: false };
  }
  return found;
}

const TAB_ID = /^(?:tab:)?([A-Fa-f0-9]{16,64})$/;

/** The tabs a REPL snippet attaches (borrows) instead of opening. */
export function readReplBorrows(code: string): { borrowIds: string[]; borrowActive: boolean; borrowLast: boolean } {
  const borrowIds: string[] = [];
  const re = /attachBrowserTab\(\s*\\?(["'`])([^"'`\\]{1,80})\\?\1/g;
  let match: RegExpExecArray | null;
  let lastAttach = -1;
  while ((match = re.exec(code))) {
    const id = TAB_ID.exec(match[2].trim());
    if (id) {
      // In code order, so the last one is the tab the snippet ends on.
      borrowIds.push(id[1].toUpperCase());
      lastAttach = match.index;
    }
  }
  const active = /attachActiveBrowserTab\s*\(/.test(code);
  if (active) lastAttach = Math.max(lastAttach, code.lastIndexOf('attachActiveBrowserTab'));
  const lastOpen = Math.max(-1, ...[...code.matchAll(/\bopenTab\s*\(/g)].map((m) => m.index ?? -1));
  return { borrowIds, borrowActive: active, borrowLast: lastAttach > lastOpen };
}

/** Classifies a tool call; null when it is not an Aside browser call. */
export function classifyToolCall(toolName: string, input: unknown, cwd: string | null = null): AsideCall | null {
  const fields = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  if (toolName === 'mcp__aside__repl') {
    const code = typeof fields.code === 'string' ? fields.code : '';
    const borrows = readReplBorrows(code);
    const opens = countTabOpens(code);
    const pageWork = opens === 0 && !borrows.borrowActive && borrows.borrowIds.length === 0 && codeWorksPage(code);
    return { kind: 'repl', ...borrows, opens, openTargets: readOpenTargets(code), shell: false, ...(pageWork ? { pageWork: true } : {}) };
  }
  if (toolName === 'mcp__aside__exec') return { kind: 'agent', background: false };
  if (toolName === 'Bash' && typeof fields.command === 'string') {
    const call = classifyAsideShell(fields.command, cwd);
    if (!call) return null;
    if (call.kind === 'agent') return { kind: 'agent', background: fields.run_in_background === true };
    return call;
  }
  return null;
}

/** The text of a tool result (MCP content blocks, a Bash result's stdout), for the "Opened a new tab" lines. */
function resultText(value: unknown, depth = 0): string {
  if (typeof value === 'string') return value;
  if (depth > 4 || !value || typeof value !== 'object') return '';
  if (Array.isArray(value)) return value.map((item) => resultText(item, depth + 1)).join('\n');
  const fields = value as Record<string, unknown>;
  return ['text', 'stdout', 'content', 'output', 'result'].map((key) => resultText(fields[key], depth + 1)).filter(Boolean).join('\n');
}

/**
 * The tabs a REPL result says it opened: Aside writes one line per new tab,
 * "✔︎ Opened a new tab and set it active: tabs[0], page → <title> (<url>)" (MCP and CLI,
 * 1.26.1115). null when there is no result to read.
 */
export function readOpenedTabs(response: unknown): { count: number; urls: string[] } | null {
  if (response === undefined || response === null) return null;
  const text = resultText(response).slice(0, 400_000);
  const lines = text.match(/Opened a new tab\b[^\n]*/g) ?? [];
  const urls: string[] = [];
  for (const line of lines) {
    const url = /\((https?:\/\/\S+?)\)\s*$/.exec(line);
    if (url) urls.push(url[1]);
  }
  return { count: lines.length, urls };
}

const sameUrl = (a: string, b: string) => a === b || a.replace(/\/+$/, '') === b.replace(/\/+$/, '');

type Turn = { announced: boolean };

type Pending = {
  sessionId: string;
  call: AsideCall;
  before: Map<string, ListedTab> | null;
  /** Not held back, and no tab list was known from before it: `before` may already hold its tabs. */
  unsureBefore: boolean;
  /** Not held back: tabs of `before` first seen since the call began (its own, if Aside names their address). */
  sinceStart: Set<string>;
  startedAt: number;
  turn: Turn;
  /** Shell REPL: tabs seen appearing while it ran (they close when it exits), first sighting. */
  watched: Map<string, ListedTab>;
  /** Shell REPL: the last picture of each watched tab. */
  pictures: Map<string, Buffer>;
  /** Tabs on the site the code opens, recorded (and shown) while the call still ran. */
  early: Set<string>;
  timer: NodeJS.Timeout | null;
  stopped: boolean;
};

type AgentRun = {
  key: string;
  sessionId: string;
  turn: Turn;
  seen: Set<string>;
  known: Set<string>;
  /** True once an initial tab list baseline exists (a failed initial list recovers on the first successful poll). */
  hasBaseline: boolean;
  startedAt: number;
  timer: NodeJS.Timeout | null;
  background: boolean;
  stopped: boolean;
};

const byId = (tabs: ListedTab[]) => new Map(tabs.map((tab) => [tab.id.toUpperCase(), tab]));

export class SideViewTracker {
  private readonly pending = new Map<string, Pending>();
  private agentRun: AgentRun | null = null;
  private readonly agentWaiters: Array<() => void> = [];
  /** Open tabs → when a list first showed them; `firstListAt`: when the first list was read. */
  private firstSeen = new Map<string, number>();
  private firstListAt: number | null = null;

  constructor(private readonly deps: TrackerDeps) {}

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private sleep(ms: number): Promise<void> {
    if (this.deps.sleep) return this.deps.sleep(ms);
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      timer.unref?.();
    });
  }

  private async list(): Promise<Map<string, ListedTab> | null> {
    try {
      const tabs = byId(await this.deps.listTabs());
      const now = this.now();
      this.firstListAt ??= now;
      this.firstSeen = new Map([...tabs.keys()].map((id) => [id, this.firstSeen.get(id) ?? now]));
      return tabs;
    } catch {
      // Aside off or slow: the call goes ahead, it just is not tracked.
      return null;
    }
  }

  private claimedElsewhere(sessionId: string, id: string): boolean {
    try {
      return Boolean(this.deps.claimedElsewhere?.(sessionId, id));
    } catch {
      return false;
    }
  }

  private async picture(id: string): Promise<Buffer | null> {
    if (!this.deps.capture) return null;
    try {
      return await this.deps.capture(id);
    } catch {
      return null; // a picture is a nicety
    }
  }

  private async keepLastScene(sessionId: string, id: string, ready?: Buffer | null): Promise<void> {
    const picture = ready ?? await this.picture(id);
    if (picture && this.deps.storeScene) this.deps.storeScene(sessionId, id, picture);
  }

  /** The first time this turn gave the session something to show: the side view opens. */
  private opens(turn: Turn, got: boolean): boolean {
    if (!got || turn.announced) return false;
    turn.announced = true;
    return true;
  }

  /** True while an agent run (started by naru) is using the browser. */
  get agentBusy(): boolean {
    return Boolean(this.agentRun && !this.agentRun.stopped);
  }

  /** True while this session has an in-flight Aside tool call or agent run. */
  hasActiveWork(sessionId: string): boolean {
    if (this.agentRun && !this.agentRun.stopped && this.agentRun.sessionId === sessionId) return true;
    for (const pending of this.pending.values()) {
      if (!pending.stopped && pending.sessionId === sessionId) return true;
    }
    return false;
  }

  /**
   * Before the call. `turn.announced` is per turn: the first call of a turn that gives
   * the session a tab opens the side view (in `after`, or while an agent or shell REPL runs).
   */
  async before(toolUseId: string, sessionId: string, call: AsideCall, turn: Turn, options: { wait?: boolean } = {}): Promise<void> {
    this.sweep();
    // naru-kit (provider-parity step 4): Codex · Gemini cannot be held back (no blocking
    // hook) — the call already runs, so the tabs are listed at once, without waiting.
    const wait = options.wait !== false;
    // A person holds one of this session's tabs: wait for them (spec §5.1, AC 4).
    const holdUntil = this.now() + HOLD_WAIT_MAX_MS;
    while (wait && this.deps.isHeld(sessionId) && this.now() < holdUntil) await this.sleep(500);

    if (wait && call.kind === 'agent') {
      const until = this.now() + AGENT_WAIT_MAX_MS;
      while (this.agentBusy && this.now() < until) {
        await new Promise<void>((resolve) => {
          this.agentWaiters.push(resolve);
          const timer = setTimeout(resolve, 2000);
          timer.unref?.();
        });
      }
    }

    const began = this.now() - LATE_START_MS;
    const knownBefore = this.firstListAt !== null && this.firstListAt < began;
    const before = await this.list();
    const sinceStart = new Set<string>();
    const earlyAgentIds: string[] = [];
    if (!wait && before && knownBefore) {
      for (const [id, tab] of before) {
        if ((this.firstSeen.get(id) ?? 0) < began) continue;
        if (call.kind === 'repl') {
          if (onTargetSite(tab.url, call.openTargets)) before.delete(id);
          else sinceStart.add(id);
        } else if (call.kind === 'agent' && !tab.active && !this.claimedElsewhere(sessionId, id)) {
          // A background tab that appeared right as an unheld agent call started is the agent's own.
          before.delete(id);
          earlyAgentIds.push(id);
        }
      }
    }
    const pending: Pending = { sessionId, call, before, unsureBefore: !wait && !knownBefore, sinceStart, startedAt: this.now(), turn, watched: new Map(), pictures: new Map(), early: new Set(), timer: null, stopped: false };
    this.pending.set(toolUseId, pending);
    // Work started (the handle's dot); the side view itself opens only once there is a tab.
    this.deps.announce({ sessionId, reason: 'work', turnStart: false, focus: null, agent: call.kind === 'agent' });

    if (call.kind === 'agent') this.startAgentRun(toolUseId, sessionId, before, call.background, turn, earlyAgentIds);
    else if (before && call.opens !== 0) this.watchRepl(pending, before);
  }

  /**
   * Updates a running REPL call once its arguments arrive late (Gemini ACP sends an empty
   * `tool_call` first and fills `code` in a `tool_call_update`): starts live watching if
   * the code turns out to open tabs.
   */
  updateCall(toolUseId: string, nextCall: AsideCall): void {
    const pending = this.pending.get(toolUseId);
    if (!pending || pending.stopped || pending.call.kind !== 'repl' || nextCall.kind !== 'repl') return;
    pending.call = nextCall;
    if (!pending.before) return;
    if (nextCall.openTargets.length > 0 && pending.sinceStart.size > 0) {
      let focus: string | null = null;
      for (const id of [...pending.sinceStart]) {
        const tab = pending.before.get(id);
        if (!tab || !onTargetSite(tab.url, nextCall.openTargets)) continue;
        pending.before.delete(id);
        pending.sinceStart.delete(id);
        if (!pending.early.has(id) && !this.claimedElsewhere(pending.sessionId, id)) {
          pending.early.add(id);
          this.deps.recordTab(pending.sessionId, id, 'claude');
          focus = id;
        }
      }
      if (focus) {
        this.deps.announce({ sessionId: pending.sessionId, reason: 'tabs', turnStart: this.opens(pending.turn, true), focus, agent: false });
      }
    }
    if (!pending.timer && nextCall.opens !== 0) this.watchRepl(pending, pending.before);
  }

  /**
   * While a REPL call that opens tabs runs: a new tab on the site its code opens is shown
   * at once (the person watches Claude work from the start, not after a long call), and a
   * shell `aside repl` — whose tabs close when it exits — keeps their pictures.
   */
  private watchRepl(pending: Pending, before: Map<string, ListedTab>): void {
    const poll = async () => {
      if (pending.stopped) return;
      const call = pending.call;
      if (call.kind !== 'repl') return;
      const now = await this.list();
      if (pending.stopped) return;
      if (now) {
        let focus: string | null = null;
        const limit = call.opens ?? Number.POSITIVE_INFINITY;
        for (const [id, tab] of now) {
          if (before.has(id)) continue;
          if (!pending.watched.has(id)) pending.watched.set(id, tab);
          // Its address can still be about:blank at first sight: look again each round.
          // When the code itself is unknown (call.opens === null, e.g. a dynamic pipe or a
          // not-yet-written file), only collect watched tabs/pictures and wait for `after()`
          // so unrelated background tabs never pop open the side view early.
          const matchesEarly = call.openTargets.length > 0
            ? onTargetSite(tab.url, call.openTargets)
            : (call.opens !== null && !tab.active && isNavigableUrl(tab.url) && pending.early.size < limit);
          if (!pending.early.has(id) && matchesEarly && !this.claimedElsewhere(pending.sessionId, id)) {
            pending.early.add(id);
            this.deps.recordTab(pending.sessionId, id, 'claude');
            focus = id;
          }
        }
        if (focus) {
          this.deps.announce({ sessionId: pending.sessionId, reason: 'tabs', turnStart: this.opens(pending.turn, true), focus, agent: false });
        }
        const newest = call.shell ? [...pending.watched.keys()].reverse().find((id) => now.has(id)) : null;
        if (newest) {
          const picture = await this.picture(newest);
          if (picture) pending.pictures.set(newest, picture);
        }
      }
      if (!pending.stopped) {
        pending.timer = setTimeout(() => void poll(), this.deps.pollMs ?? AGENT_POLL_MS);
        pending.timer.unref?.();
      }
    };
    pending.timer = setTimeout(() => void poll(), this.deps.pollMs ?? AGENT_POLL_MS);
    pending.timer.unref?.();
  }

  private stopWatch(pending: Pending): void {
    pending.stopped = true;
    if (pending.timer) clearTimeout(pending.timer);
    pending.timer = null;
  }

  /**
   * The new tabs a REPL call owns: no more than Aside says it opened (or than the code
   * opens, when the result names none), those with the addresses Aside named first —
   * these are sure, and other sessions let go of them — then ones no other session holds.
   */
  private ownTabs(sessionId: string, call: Extract<AsideCall, { kind: 'repl' }>, candidates: Map<string, string[]>, response: unknown, early: Set<string>): Array<{ id: string; sure: boolean }> {
    const opened = readOpenedTabs(response);
    const allowed = opened
      ? (opened.count > 0 ? opened.count : (call.opens ?? 0))
      : (call.opens ?? Number.POSITIVE_INFINITY);
    if ((allowed <= 0 && early.size === 0) || candidates.size === 0) return [];
    const named = opened?.urls ?? [];
    const sure: string[] = [];
    const rest: string[] = [];
    for (const [id, urls] of candidates) {
      if (early.has(id) || urls.some((url) => named.some((name) => sameUrl(url, name)))) sure.push(id);
      else if (!this.claimedElsewhere(sessionId, id)) rest.push(id);
    }
    return [...sure.map((id) => ({ id, sure: true })), ...rest.map((id) => ({ id, sure: false }))].slice(0, Math.max(allowed, early.size));
  }

  /** After the call (PostToolUse). `response` is the tool's result, when the hook has it. */
  async after(toolUseId: string, response?: unknown): Promise<void> {
    const pending = this.pending.get(toolUseId);
    if (!pending) return;
    this.pending.delete(toolUseId);
    this.stopWatch(pending);
    const { sessionId, call, before, turn } = pending;
    const after = await this.list();
    if (!after) return;

    let focus: string | null = null;
    let gotOpen = false;
    if (before) {
      if (call.kind === 'agent') {
        for (const id of after.keys()) {
          if (before.has(id) || this.claimedElsewhere(sessionId, id)) continue;
          this.deps.recordTab(sessionId, id, 'agent');
          focus = id;
          gotOpen = true;
        }
      } else {
        // New across the call, or seen while a shell REPL ran (and closed since).
        const candidates = new Map<string, string[]>();
        for (const [id, tab] of pending.watched) if (!before.has(id)) candidates.set(id, [tab.url]);
        for (const [id, tab] of after) {
          if (before.has(id)) continue;
          candidates.set(id, [...(candidates.get(id) ?? []), tab.url]);
        }
        const named = readOpenedTabs(response)?.urls ?? [];
        for (const id of pending.sinceStart) {
          const tab = after.get(id);
          if (tab && named.some((url) => sameUrl(url, tab.url)) && !this.claimedElsewhere(sessionId, id)) candidates.set(id, [tab.url]);
        }
        // (Not when the call closed a tab: the one left could be the user's own, at the same address.)
        if (pending.unsureBefore && !/^\[system\][^\n]*\bclosed\b/im.test(resultText(response))) {
          // Nothing to compare with: the one open tab with an address Aside says it just opened.
          const known = this.deps.sessionTabIds(sessionId);
          for (const address of named) {
            const same = [...after].filter(([, tab]) => sameUrl(tab.url, address));
            if (same.length === 1 && !known.has(same[0][0]) && !this.claimedElsewhere(sessionId, same[0][0])) candidates.set(same[0][0], [address]);
          }
        }
        for (const { id, sure } of this.ownTabs(sessionId, call, candidates, response, pending.early)) {
          if (sure) this.deps.releaseElsewhere?.(sessionId, id);
          this.deps.recordTab(sessionId, id, 'claude');
          focus = id;
          // Only open the side view if the tab is still alive now; an already-closed
          // short-lived tab keeps its row and last scene without popping up an empty panel.
          if (after.has(id)) gotOpen = true;
        }
      }
    }
    if (call.kind === 'repl') {
      // The snippet ends on the tab it attached last (`attachBrowserTab(old); … attachBrowserTab(new)`):
      // that one is shown, not the first it touched on the way.
      let borrowed: string | null = null;
      for (const id of call.borrowIds) {
        if (after.has(id)) {
          this.deps.recordTab(sessionId, id, 'borrowed');
          borrowed = id;
          gotOpen = true;
        }
      }
      if (call.borrowActive && before) {
        const active = [...before.values()].find((tab) => tab.active);
        const id = active?.id.toUpperCase();
        if (id && after.has(id)) {
          this.deps.recordTab(sessionId, id, 'borrowed');
          borrowed ??= id;
          gotOpen = true;
        }
      }
      if (borrowed && (call.borrowLast || !focus)) focus = borrowed;
    }
    // Tabs of the session that changed during a page-touching call are the ones Claude worked on.
    // A non-page REPL call (Gmail, memory, tab list) must not pop open the side view just
    // because an earlier tab's title changed on its own (e.g. unread badge updates).
    const callTouchesPage = call.kind === 'agent'
      || call.opens !== 0
      || call.borrowActive
      || call.borrowIds.length > 0
      || Boolean(call.pageWork);
    const known = this.deps.sessionTabIds(sessionId);
    let lastTouched: string | null = null;
    for (const id of known) {
      const now = after.get(id);
      if (!now) {
        this.deps.closeTab(sessionId, id);
        continue;
      }
      const then = before?.get(id);
      if (callTouchesPage && then && (then.url !== now.url || then.title !== now.title)) {
        this.deps.touchTab(sessionId, id);
        focus ??= id;
        gotOpen = true;
        lastTouched = id;
      }
    }
    // A REPL call that clicked/typed/scrolled on an already-open session tab without changing its
    // URL or title still counts as screen work for this turn.
    if (!gotOpen && call.kind === 'repl' && call.pageWork) {
      const openKnown = [...known].find((id) => after.has(id)) ?? null;
      if (openKnown) {
        this.deps.touchTab(sessionId, openKnown);
        focus ??= openKnown;
        gotOpen = true;
        lastTouched = openKnown;
      }
    }
    // The shown tab stays the newest: another tab that also changed in this call (one Claude
    // put back on the way) must not pass it in the session's newest-first order.
    if (focus && lastTouched && lastTouched !== focus && after.has(focus)) this.deps.touchTab(sessionId, focus);

    if (call.kind === 'agent' && !call.background) this.finishAgentRun(toolUseId, after);
    const scene = focus ?? [...known].find((id) => after.has(id)) ?? null;
    if (scene) {
      // A shell REPL's tab is already closed: use the picture taken while it ran.
      const taken = pending.pictures.get(scene) ?? null;
      if (taken || after.has(scene)) await this.keepLastScene(sessionId, scene, taken);
    }
    this.deps.announce({ sessionId, reason: 'tabs', turnStart: this.opens(turn, gotOpen), focus, agent: call.kind === 'agent' });
  }

  private startAgentRun(
    key: string,
    sessionId: string,
    before: Map<string, ListedTab> | null,
    background: boolean,
    turn: Turn,
    earlyAgentIds: string[] = [],
  ): void {
    const run: AgentRun = {
      key,
      sessionId,
      turn,
      seen: new Set(),
      known: new Set(before ? before.keys() : []),
      hasBaseline: before !== null,
      startedAt: this.now(),
      timer: null,
      background,
      stopped: false,
    };
    this.agentRun = run;
    if (earlyAgentIds.length > 0) {
      let focus: string | null = null;
      for (const id of earlyAgentIds) {
        run.known.add(id);
        run.seen.add(id);
        this.deps.recordTab(sessionId, id, 'agent');
        focus = id;
      }
      if (focus) {
        void this.keepLastScene(sessionId, focus);
        this.deps.announce({ sessionId, reason: 'tabs', turnStart: this.opens(run.turn, true), focus, agent: true });
      }
    }
    const poll = async () => {
      if (run.stopped) return;
      const now = await this.list();
      if (run.stopped) return;
      if (now) {
        if (!run.hasBaseline) {
          // The initial tab list failed before the run started; adopt the first successful list
          // as the baseline so tabs opened afterwards are still caught without taking user tabs.
          for (const id of now.keys()) run.known.add(id);
          run.hasBaseline = true;
        } else {
          let focus: string | null = null;
          for (const id of now.keys()) {
            if (!run.known.has(id)) {
              run.known.add(id);
              // A tab another conversation took (its REPL named it) is not the agent's.
              if (!this.claimedElsewhere(sessionId, id)) {
                run.seen.add(id);
                this.deps.recordTab(sessionId, id, 'agent');
                focus = id;
              }
            }
          }
          let closed = false;
          for (const id of run.seen) {
            if (!now.has(id)) {
              this.deps.closeTab(sessionId, id);
              closed = true;
            }
          }
          // The agent closes its tabs itself before its call returns: keep a picture while it works.
          const working = [...run.seen].reverse().find((id) => now.has(id));
          if (working) await this.keepLastScene(sessionId, working);
          if (focus || closed) this.deps.announce({ sessionId, reason: 'tabs', turnStart: this.opens(run.turn, Boolean(focus)), focus, agent: true });
        }
        // A background run has no PostToolUse to end it: stop when its tabs are gone,
        // when none came within a minute, or after ten minutes.
        if (run.background) {
          const age = this.now() - run.startedAt;
          const allClosed = run.seen.size > 0 && [...run.seen].every((id) => !now.has(id));
          if (allClosed || (run.seen.size === 0 && age > AGENT_NO_TAB_RELEASE_MS) || age > AGENT_MAX_MS) {
            this.stopAgentRun(run);
            return;
          }
        }
      }
      if (!run.stopped) {
        run.timer = setTimeout(() => void poll(), this.deps.pollMs ?? AGENT_POLL_MS);
        run.timer.unref?.();
      }
    };
    run.timer = setTimeout(() => void poll(), this.deps.pollMs ?? AGENT_POLL_MS);
    run.timer.unref?.();
  }

  private finishAgentRun(key: string, after: Map<string, ListedTab>): void {
    const run = this.agentRun;
    if (!run || run.key !== key) return;
    for (const id of run.seen) {
      if (!after.has(id)) this.deps.closeTab(run.sessionId, id);
    }
    this.stopAgentRun(run);
  }

  private stopAgentRun(run: AgentRun): void {
    run.stopped = true;
    if (run.timer) clearTimeout(run.timer);
    run.timer = null;
    if (this.agentRun === run) this.agentRun = null;
    for (const wake of this.agentWaiters.splice(0)) wake();
  }

  /** A call whose PostToolUse never came (failed tool, aborted turn). */
  private sweep(): void {
    const cutoff = this.now() - PENDING_MAX_MS;
    for (const [key, pending] of this.pending) {
      if (pending.startedAt < cutoff) {
        this.stopWatch(pending);
        this.pending.delete(key);
      }
    }
    const run = this.agentRun;
    if (run && this.now() - run.startedAt > AGENT_MAX_MS) this.stopAgentRun(run);
  }

  /** Server shutdown / tests. */
  stop(): void {
    if (this.agentRun) this.stopAgentRun(this.agentRun);
    for (const pending of this.pending.values()) this.stopWatch(pending);
    this.pending.clear();
  }
}
