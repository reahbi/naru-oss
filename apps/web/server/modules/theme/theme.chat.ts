/**
 * naru (docs/specs/theming.md §3.4, P3): the theme board's own chat.
 *
 * One Claude conversation per draft, running in the draft's folder — which is
 * how the Claude runtime knows to give it the theme tools and skill and nothing
 * that edits files (claude-runtime.provider.js, `themeChatSetup`). Board buttons
 * reach it as fixed messages (`[처음 채우기]`, `[다른 안 더: 칸]` …) through the
 * scheduled-message queue, due now — the same path a hand-off between
 * conversations takes, so a busy turn is waited for, not cut. Picks made on the
 * board since the last message ride along as a note.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolveUserLanguage } from '@/modules/user/user-language.js';
import { tr } from '@/shared/i18n/index.js';
import { draftsDir, makerProvider, readDraft, saveDraft } from './theme.drafts.js';
import type { Draft, MakerProvider, Slot } from './theme.drafts.js';
import { themesDir } from './theme.packs.js';

export const SLOT_WORDS: Record<Slot, string> = { concept: '컨셉', landscape: '첫 화면 그림', chat: '대화 배경', character: '캐릭터', runner: '토큰 러너', icon: '앱 아이콘', words: '말투' };

/** Is this working folder a theme draft's? (The runtime asks, to set the chat up.) */
export function themeDraftForCwd(cwd: string | null | undefined, dir = themesDir()): string | null {
  if (!cwd) return null;
  const root = path.resolve(draftsDir(dir));
  const resolved = path.resolve(cwd);
  if (path.dirname(resolved) !== root) return null;
  const id = path.basename(resolved);
  return /^d[0-9a-f]{10}$/.test(id) ? id : null;
}

export type BoardMessage =
  | { kind: 'first' }
  | { kind: 'refill' }
  | { kind: 'more'; slot: Slot }
  | { kind: 'ask'; slot: Slot; text: string }
  | { kind: 'free'; text: string };

/** The fixed form each board button sends (§3.4 table). */
export function boardMessageText(message: BoardMessage): string {
  switch (message.kind) {
    case 'first': return '[처음 채우기]';
    case 'refill': return '[다시 채우기]';
    case 'more': return `[다른 안 더: ${SLOT_WORDS[message.slot]}]`;
    case 'ask': return `[${SLOT_WORDS[message.slot]}] ${message.text.trim().slice(0, 2000)}`;
    case 'free': return message.text.trim().slice(0, 4000);
    default: return '';
  }
}

const SKILL_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'plugin', 'skills', 'naru-theme');
const SKILL_FILES = ['SKILL.md', 'references/slots.md', 'references/images.md', 'references/icons.md'];

/**
 * The naru-theme skill as one text: SKILL.md and its references, in that order — for a
 * model that cannot load skills (the fallback when the skill folder cannot be written).
 */
export function skillText(): string {
  const read = (file: string) => { try { return fs.readFileSync(path.join(SKILL_ROOT, file), 'utf8'); } catch { return ''; } };
  const references = SKILL_FILES.slice(1).map((file) => `\n\n---\n# ${file}\n\n${read(file)}`).join('');
  return `${read('SKILL.md').replace(/^---[\s\S]*?---\n/, '')}${references}`;
}

/**
 * agy and Codex read skills from their working folder's `.agents/skills/` (agy measured 2026-12-01: it
 * picks the skill by its description and reads a reference only when a step needs it; a
 * parent folder's `.agents` is not read). The draft folder gets a copy — Windows makes
 * symlinks only with extra rights — refreshed on every message, so an update reaches it.
 */
export function installSkillForAgy(draftDir: string): boolean {
  try {
    for (const file of SKILL_FILES) {
      const target = path.join(draftDir, '.agents', 'skills', 'naru-theme', file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(path.join(SKILL_ROOT, file), target);
    }
    return true;
  } catch {
    return false;
  }
}

const GEMINI_PREFACE = [
  'You are the naru theme board\'s own chat. Use ONLY the naru MCP theme tools (theme_board_read, theme_board_add, theme_board_pick, theme_draft, theme_asset, theme_apply, theme_undo, theme_list).',
  'Do not run shell commands, do not create or edit files, do not browse — everything goes through those tools. Keep replies short and in the user\'s language.',
].join(' ');
const SWITCH_NOTE = '(만드는 AI가 바뀌었어요. theme_board_read로 보드부터 읽고 이어 가세요.)';
const GEMINI_SKILL_LINE = 'Follow the naru-theme skill in this folder (.agents/skills/naru-theme/SKILL.md): read it now, and its references when a step needs them.';

type Deps = {
  createSession: (projectPath: string, title: string, provider: MakerProvider) => string;
  schedule: (input: { userId: number; sessionId: string; content: string; options: Record<string, unknown> }) => void;
  isRunning: (sessionId: string) => boolean;
  history: (sessionId: string) => Promise<{ role: 'user' | 'assistant'; kind: string; text: string; at: string }[]>;
};

async function defaultDeps(): Promise<Deps> {
  // Loaded on use: these modules reach back into the runtime that loads the theme module.
  const { sessionsService } = await import('@/modules/providers/index.js');
  const { scheduledMessagesService, pokeScheduledMessageDispatcher, HANDOFF_OPTION, TITLE_OPTION } = await import('@/modules/scheduled-messages/index.js');
  const { chatRunRegistry } = await import('@/modules/websocket/index.js');
  return {
    createSession: (projectPath, title, provider) => sessionsService.createAppSession(provider as never, projectPath, title).sessionId,
    schedule: ({ userId, sessionId, content, options }) => {
      scheduledMessagesService.schedule({ userId, sessionId, content, options: { [HANDOFF_OPTION]: true, [TITLE_OPTION]: tr(resolveUserLanguage(userId), 'theme.boardTitle'), ...options }, scheduledFor: new Date().toISOString(), createdBy: 'claude' });
      pokeScheduledMessageDispatcher();
    },
    isRunning: (sessionId) => chatRunRegistry.getRun(sessionId)?.status === 'running',
    history: async (sessionId) => {
      const result = await sessionsService.fetchHistory(sessionId, {});
      return (result.messages as unknown as { kind: string; role?: string; content?: string; toolName?: string; timestamp: string }[])
        .filter((m) => (m.kind === 'text' && m.content) || m.kind === 'tool_use' || m.kind === 'error')
        .map((m) => ({
          role: m.role === 'user' ? 'user' as const : 'assistant' as const,
          kind: m.kind,
          text: m.kind === 'tool_use' ? String(m.toolName ?? '').replace(/^mcp__naru__/, '') : String(m.content ?? ''),
          at: m.timestamp,
        }));
    },
  };
}

let depsPromise: Promise<Deps> | null = null;
let override: Deps | null = null;
const deps = () => override ? Promise.resolve(override) : (depsPromise ??= defaultDeps());
export function setThemeChatDepsForTest(next: Deps | null) { override = next; }

/** Sends a board message to the draft's chat, starting the chat the first time. */
export async function sendBoardMessage(draftId: string, userId: number, message: BoardMessage, dir = themesDir()): Promise<Draft> {
  const d = await deps();
  const draft = readDraft(draftId, dir);
  // Gemini (agy) and Codex (app-server) get the theme tools from naru's MCP bridge in the draft
  // folder (naru-kit) and the skill as a copy there; Claude loads the theme plugin (codex-parity G9).
  const provider = makerProvider(draft.provider);
  let preface = '';
  if (draft.chatSessionId && (draft.chatProvider ?? 'claude') !== provider) {
    // Another AI takes over: a chat of its own, which starts from the board (§3.6).
    draft.chatSessionId = null;
    preface = `${SWITCH_NOTE}\n\n`;
  }
  const draftDir = path.join(draftsDir(dir), draft.id);
  const skillInFolder = provider !== 'claude' && installSkillForAgy(draftDir);
  if (!draft.chatSessionId) {
    draft.chatProvider = provider;
    const lang = resolveUserLanguage(userId);
    const titleName = lang === 'ko' ? draft.name.ko : (draft.name.en || draft.name.ko);
    draft.chatSessionId = d.createSession(draftDir, tr(lang, 'theme.boardTitleWithName', { name: titleName }), provider);
    if (provider !== 'claude') {
      preface += skillInFolder
        ? `${GEMINI_PREFACE} ${GEMINI_SKILL_LINE}\n\n`
        : `${GEMINI_PREFACE} The skill you follow is below.\n\n<naru-theme-skill>\n${skillText()}\n</naru-theme-skill>\n\n`;
    }
  }
  const notes = draft.notes.length ? `\n\n(${draft.notes.join(' · ')})` : '';
  const content = `${preface}${boardMessageText(message)}${notes}`;
  draft.notes = [];
  saveDraft(draft, { dir });
  d.schedule({ userId, sessionId: draft.chatSessionId, content, options: draft.model ? { model: draft.model } : {} });
  return draft;
}

/**
 * What the side panel shows of a message the board sent (2026-12-02): the AI's instructions
 * and skill ride in front of the first message, and `[처음 채우기]` is sent by the board on its
 * own — none of it is something the user said, so it is not shown (null).
 */
export function shownBoardText(text: string): string | null {
  let rest = text;
  if (rest.startsWith(SWITCH_NOTE)) rest = rest.slice(SWITCH_NOTE.length).trimStart();
  if (rest.startsWith(GEMINI_PREFACE)) {
    const skillEnd = rest.lastIndexOf('</naru-theme-skill>');
    const cut = skillEnd >= 0 ? skillEnd + '</naru-theme-skill>'.length : rest.indexOf('\n\n');
    rest = cut >= 0 ? rest.slice(cut).trimStart() : '';
  }
  if (!rest || rest.startsWith(boardMessageText({ kind: 'first' }))) return null;
  return rest;
}

/** The chat as the board's side panel shows it: words and tool names, and whether a turn is going. */
export async function readBoardChat(draftId: string, dir = themesDir()) {
  const draft = readDraft(draftId, dir);
  if (!draft.chatSessionId) return { sessionId: null, running: false, messages: [] };
  const d = await deps();
  let messages: Awaited<ReturnType<Deps['history']>> = [];
  try { messages = await d.history(draft.chatSessionId); } catch { /* not started yet */ }
  const shown = messages.flatMap((m) => {
    if (m.role !== 'user' || m.kind !== 'text') return [m];
    const text = shownBoardText(m.text);
    return text === null ? [] : [{ ...m, text }];
  });
  return { sessionId: draft.chatSessionId, running: d.isRunning(draft.chatSessionId), messages: shown.slice(-120) };
}
