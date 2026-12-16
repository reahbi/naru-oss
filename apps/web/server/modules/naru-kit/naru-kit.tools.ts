import path from 'node:path';

import { BROWSER_LOGIN_TOOL, browserLoginInstructions, createRequestBrowserLoginTool, isAsideAvailable, resolveLiveTab } from '@/modules/browser-live/index.js';
import { PANE_TOOL_INSTRUCTIONS, browserToolInstructions, browserUseService, createBrowserTools, hasPaneLink } from '@/modules/browser-use/index.js';
import { createDeviceTools, DEVICE_INSTRUCTIONS, DEVICE_READ_TOOL_NAMES } from '@/modules/device-connect/device-connect.tool.js';
import {
  createDeckTools,
  DECK_INSTRUCTIONS_CLAUDE,
  DECK_INSTRUCTIONS_OTHER,
  DECK_PLUGIN_DIR,
  DECK_READ_TOOL_NAMES,
  DECK_WRITE_TOOL_NAMES,
} from '@/modules/deck/deck.tool.js';
import { SCREEN_INSTRUCTIONS_CLAUDE, SCREEN_INSTRUCTIONS_OTHER, SCREEN_PLUGIN_DIR } from '@/modules/side-view/computer-screen.skill.js';
import { PREVIEW_INSTRUCTIONS_CLAUDE, PREVIEW_INSTRUCTIONS_OTHER, PREVIEW_PLUGIN_DIR } from '@/modules/side-view/side-view.skill.js';
import { createPageCommentTools, PAGE_COMMENT_TOOL_NAMES } from '@/modules/side-view/page-comments.tools.js';
import { isPhoneScreenEnabled } from '@/modules/side-view/android-device.service.js';
import {
  createPhoneTools,
  PHONE_ALWAYS_ASK_TOOL_NAMES,
  PHONE_AUTO_ALLOW_TOOL_NAMES,
  PHONE_INSTRUCTIONS,
} from '@/modules/side-view/phone.tools.js';
import { createMailboxTools, MAILBOX_INSTRUCTIONS, MAILBOX_PLUGIN_DIR, MAILBOX_TOOL_NAMES } from '@/modules/mailbox/mailbox.tool.js';
import { createPeerTools, PEER_NOTE_INSTRUCTIONS, PEER_TOOL_INSTRUCTIONS } from '@/modules/peer-notes/index.js';
import { createSubagentTools, SUBAGENT_INSTRUCTIONS_CLAUDE, SUBAGENT_INSTRUCTIONS_OTHER, SUBAGENT_TOOL_NAMES } from '@/modules/cross-subagent/cross-subagent.tools.js';
import { buildWorktreeInstructions } from '@/modules/providers/list/claude/claude-worktree-instructions.js';
import { createScheduleTools, SCHEDULE_INSTRUCTIONS, SCHEDULE_INSTRUCTIONS_COMMON, SCHEDULE_TOOL_NAMES } from '@/modules/scheduled-messages/scheduled-messages.tool.js';
import { createSendFileTool, SEND_FILE_INSTRUCTIONS, SEND_FILE_TOOL } from '@/modules/send-file/index.js';
// Straight from their files: the theme and user module indexes reach back to the providers (an import cycle).
// oxlint-disable-next-line boundaries/dependencies
import { themeDraftForCwd } from '@/modules/theme/theme.chat.js';
// oxlint-disable-next-line boundaries/dependencies
import { THEME_CHAT_INSTRUCTIONS, THEME_OPEN_INSTRUCTIONS, THEME_OPEN_TOOL, THEME_PLUGIN_DIR, THEME_TOOL_NAMES, createThemeOpenTool, createThemeTools } from '@/modules/theme/theme.tools.js';
// oxlint-disable-next-line boundaries/dependencies
import { hubOrigin } from '@/modules/user/preferences.sync.js';
// oxlint-disable-next-line boundaries/dependencies
import { resolveUserLanguage } from '@/modules/user/user-language.js';
import { buildMemoryKit } from '@/modules/memory/memory.instance.js';
import { getLocaleMeta, type LocaleCode } from '../../../shared/locales.js';

/** One naru tool as the SDK's `tool()` builds it: name, description, zod input shape, handler. */
export type NaruTool = {
  name: string;
  description: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  inputSchema: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  handler: (args: any, extra: unknown) => Promise<any>;
  annotations?: unknown;
};

export type NaruKitContext = {
  /** Claude keeps its own extras (SendMessage notes, the /loop hook, plugins); the others get tools for them. */
  provider: string;
  cwd: string | null | undefined;
  /** Read at call time: a new Claude session learns its id mid-turn. */
  appSessionId: () => string | null;
  userId: number | null;
  runOptions: Record<string, unknown>;
  /** Aside is reachable in this conversation (Claude: installed here; others: attached to the run). */
  aside: boolean;
  /** Active UI language for this run (defaults to the user's saved language). */
  language?: LocaleCode;
  /** Claude's voice turn adds `speak` and its instructions here, in this place of the list. */
  extraTools?: NaruTool[];
  extraToolNames?: string[];
  extraInstructions?: string[];
  /**
   * naru (cross-model-subagents): a run_agent child. It gets no naru tools — it does
   * not hand work on, schedule, open the browser or reach the user — only the language rule.
   */
  subagent?: boolean;
};

export type NaruKit = {
  tools: NaruTool[];
  /** Full `mcp__naru__…` names that run without asking (Claude's allowedTools); the rest ask in modes that ask. */
  autoAllowNames: string[];
  /** Full `mcp__naru__…` names that ALWAYS show a user confirmation card, even in bypassPermissions. */
  alwaysAskNames: string[];
  instructions: string[];
  /** The mailbox's channel skill as a Claude plugin folder; null off the hub. */
  mailboxPluginDir: string | null;
  /** Whether schedule tools were built (Claude's /loop hook needs it). */
  hasScheduleTools: boolean;
  /** In a theme draft's folder: the theme skill as a Claude plugin folder (Claude only); null elsewhere. */
  themePluginDir: string | null;
  /** While a browser can show it: the test-server skill as a Claude plugin folder (Claude only); null otherwise. */
  previewPluginDir: string | null;
  /** The computer-screen skill (the header's [Remote] button) as a Claude plugin folder (Claude only); null in a theme draft. */
  screenPluginDir: string | null;
  /** The optional Stream Deck / Mirabox setup skill as a Claude plugin folder (Claude only). */
  deckPluginDir: string | null;
};

/**
 * provider-parity step 4: Claude learns Aside from its installed aside-browser
 * skill; an AI that may not have it is told where the tools are and how to learn them.
 */
const ASIDE_INSTRUCTIONS = [
  'Aside: the aside MCP tools (repl, exec) drive the user\'s own browser, with their logins — use them for web work.',
  'Use repl yourself; use exec (hand the whole task to Aside\'s agent) only when the user asked for it or for a multi-step job on a site you do not know.',
  'If you are unsure how, run `aside guide` in the shell once first.',
].join(' ');

const MAILBOX_SKILL_FILE = path.join(MAILBOX_PLUGIN_DIR, 'skills', 'mailbox-channel', 'SKILL.md');

/**
 * Tells the AI to follow the user's message language first and fall back to the
 * active naru UI locale for ambiguous or system-initiated turns.
 */
export function languageInstruction(lang: LocaleCode): string {
  const meta = getLocaleMeta(lang);
  return [
    'Response language: always match the language of the user\'s message.',
    `When the user's language is ambiguous or a turn is system-initiated (such as a scheduled task, auto-resume, or notification summary), reply in ${meta.label} (${meta.code}), which is the user's current naru UI language.`,
  ].join(' ');
}

/**
 * naru-kit (docs/specs/provider-parity.md §3.2, step 3): naru's tools and their
 * instructions for one run, from one place. This is the list Claude's runtime
 * assembled inline — same factories, same conditions, same order — so Claude
 * receives exactly what it did, and Codex · Gemini receive the same tools
 * through the naru-mcp bridge.
 *
 * Differences for an AI that is not Claude: notes and hand-offs are tools
 * (Claude uses its own SendMessage), the schedule text leaves out Claude's own
 * tool names, and the mailbox's channel skill is named by its file (Claude loads
 * it as a plugin).
 */
export async function buildNaruKit(context: NaruKitContext): Promise<NaruKit> {
  const isClaude = context.provider === 'claude';
  const { appSessionId, userId, runOptions, cwd } = context;
  const language: LocaleCode = context.language ?? resolveUserLanguage(userId, {
    explicit: runOptions?.userLanguage,
    appId: typeof runOptions?.appId === 'string' ? runOptions.appId : null,
  });
  if (context.subagent) {
    return {
      tools: [],
      autoAllowNames: [],
      alwaysAskNames: [],
      instructions: [languageInstruction(language)],
      mailboxPluginDir: null,
      hasScheduleTools: false,
      themePluginDir: null,
      previewPluginDir: null,
      screenPluginDir: null,
      deckPluginDir: null,
    };
  }
  const scheduleTools = (() => {
    const sessionId = appSessionId();
    return sessionId && Number.isInteger(userId) ? createScheduleTools({ sessionId, userId: userId as number, runOptions }) : [];
  })();
  const worktreeInstructions = await buildWorktreeInstructions(cwd).catch(() => null);
  // naru (docs/specs/memory.md §4.2 · §4.3): the project memory index this conversation began
  // with (the same text every turn) and memory_save · memory_forget · memory_read.
  // Never blocks a turn: a failure leaves memory out.
  const memoryKit = await buildMemoryKit({ provider: context.provider, cwd, appSessionId }).catch((error) => {
    console.warn('[memory] memory for the turn failed:', error instanceof Error ? error.message : error);
    return { instructions: [] as string[], tools: [] as NaruTool[], toolNames: [] as string[] };
  });
  // naru (M13, browser-login §6.3): naru Chrome's tools, only while Settings > Browser is on,
  // or while the desktop app lends this conversation its real browser pane (M17 §15.6).
  const chromeEnabled = browserUseService.isEnabled() || hasPaneLink(appSessionId());
  const browserTools = chromeEnabled ? createBrowserTools({ ownerId: appSessionId }) : [];
  const pageCommentTools = chromeEnabled && cwd ? createPageCommentTools({ cwd }) : [];
  const phoneTools = isPhoneScreenEnabled() ? createPhoneTools() : [];
  const loginInstructions = browserLoginInstructions({ aside: context.aside, chrome: chromeEnabled });
  const browserLoginTool = createRequestBrowserLoginTool({
    sessionId: appSessionId,
    userId,
    runOptions,
    chromeEnabled: () => browserUseService.isEnabled() || hasPaneLink(appSessionId()),
    asideAvailable: () => context.aside,
    resolveTab: resolveLiveTab,
  });
  // naru (M16): the mailbox tools, only on the computer connected to the mailbox (the hub).
  const mailboxTools = createMailboxTools({ cwd });
  const deviceTools = createDeviceTools({ language });
  const peerTools = isClaude ? [] : createPeerTools({ appSessionId, userId });
  // naru (cross-model-subagents): hand work to another AI as a sub-agent of this conversation.
  const subagentTools = appSessionId() && Number.isInteger(userId) ? createSubagentTools({ appSessionId, userId, runOptions }) : [];
  // naru (theming §3.4 · §6.2): a chat running in a theme draft's folder is that board's own
  // chat — the theme tools. Every other chat on the hub (where drafts live) can only open a board.
  const themeDraft = themeDraftForCwd(cwd);
  const deckTools = themeDraft ? [] : createDeckTools({ appSessionId, runOptions, language });
  const themeTools = themeDraft ? createThemeTools({ cwd, userId }) : [];
  const themeOpen = !themeDraft && !hubOrigin() ? [createThemeOpenTool({ language })] : [];

  const tools: NaruTool[] = [
    createSendFileTool(cwd), browserLoginTool, ...browserTools, ...pageCommentTools, ...phoneTools, ...scheduleTools, ...mailboxTools, ...deviceTools,
    ...deckTools, ...themeTools, ...themeOpen, ...peerTools, ...subagentTools, ...(memoryKit.tools as NaruTool[]), ...(context.extraTools ?? []),
  ];
  const autoAllowNames = [
    SEND_FILE_TOOL, BROWSER_LOGIN_TOOL,
    ...(pageCommentTools.length ? PAGE_COMMENT_TOOL_NAMES : []),
    ...(phoneTools.length ? PHONE_AUTO_ALLOW_TOOL_NAMES : []),
    ...(scheduleTools.length ? SCHEDULE_TOOL_NAMES : []),
    ...(mailboxTools.length ? MAILBOX_TOOL_NAMES : []),
    ...(deviceTools.length ? DEVICE_READ_TOOL_NAMES : []),
    ...(deckTools.length ? [...DECK_READ_TOOL_NAMES] : []),
    ...(themeTools.length ? [...THEME_TOOL_NAMES, 'mcp__naru__theme_board_pick'] : []),
    ...(themeOpen.length ? [THEME_OPEN_TOOL] : []),
    ...peerTools.map((peerTool) => `mcp__naru__${peerTool.name}`),
    ...(subagentTools.length ? SUBAGENT_TOOL_NAMES : []),
    ...memoryKit.toolNames,
    ...(context.extraToolNames ?? []),
  ];
  const alwaysAskNames = [
    ...(deckTools.length ? [...DECK_WRITE_TOOL_NAMES] : []),
    ...(phoneTools.length ? PHONE_ALWAYS_ASK_TOOL_NAMES : []),
  ];
  const instructions = [
    SEND_FILE_INSTRUCTIONS,
    languageInstruction(language),
    ...(loginInstructions ? [loginInstructions] : []),
    isClaude ? PEER_NOTE_INSTRUCTIONS : PEER_TOOL_INSTRUCTIONS,
    ...(subagentTools.length ? [isClaude ? SUBAGENT_INSTRUCTIONS_CLAUDE : SUBAGENT_INSTRUCTIONS_OTHER] : []),
    ...(chromeEnabled ? [browserToolInstructions({ aside: context.aside })] : []),
    ...(!isClaude && context.aside ? [ASIDE_INSTRUCTIONS] : []),
    ...(hasPaneLink(appSessionId()) ? [PANE_TOOL_INSTRUCTIONS] : []),
    ...(phoneTools.length ? [PHONE_INSTRUCTIONS] : []),
    // A test server is worth starting only where a browser shows it (M17 §15.13).
    ...(chromeEnabled && !themeDraft ? [isClaude ? PREVIEW_INSTRUCTIONS_CLAUDE : PREVIEW_INSTRUCTIONS_OTHER] : []),
    // specs/computer-screen.md: the header's [Remote] button and its setup, on every computer.
    ...(!themeDraft ? [isClaude ? SCREEN_INSTRUCTIONS_CLAUDE : SCREEN_INSTRUCTIONS_OTHER] : []),
    ...(scheduleTools.length ? [isClaude ? SCHEDULE_INSTRUCTIONS : SCHEDULE_INSTRUCTIONS_COMMON] : []),
    // native-commands.md: agy has its own schedule tool, but its jobs end with the run.
    ...(scheduleTools.length && context.provider === 'gemini' ? ['Your own schedule tool stops when this run ends; for anything later or repeating, use naru\'s schedule_message.'] : []),
    ...(mailboxTools.length
      ? [isClaude
        ? MAILBOX_INSTRUCTIONS
        : MAILBOX_INSTRUCTIONS.replace('use the naru-mailbox:mailbox-channel skill', `read ${MAILBOX_SKILL_FILE} and follow it`)]
      : []),
    ...(deviceTools.length ? [DEVICE_INSTRUCTIONS] : []),
    ...(deckTools.length ? [isClaude ? DECK_INSTRUCTIONS_CLAUDE : DECK_INSTRUCTIONS_OTHER] : []),
    ...(themeTools.length ? [THEME_CHAT_INSTRUCTIONS] : []),
    ...(themeOpen.length ? [THEME_OPEN_INSTRUCTIONS] : []),
    ...(context.extraInstructions ?? []),
    ...(worktreeInstructions ? [worktreeInstructions] : []),
    ...memoryKit.instructions,
  ];
  return {
    tools,
    autoAllowNames,
    alwaysAskNames,
    instructions,
    mailboxPluginDir: isClaude && mailboxTools.length ? MAILBOX_PLUGIN_DIR : null,
    hasScheduleTools: scheduleTools.length > 0,
    themePluginDir: isClaude && themeDraft ? THEME_PLUGIN_DIR : null,
    previewPluginDir: isClaude && chromeEnabled && !themeDraft ? PREVIEW_PLUGIN_DIR : null,
    screenPluginDir: isClaude && !themeDraft ? SCREEN_PLUGIN_DIR : null,
    deckPluginDir: isClaude && deckTools.length ? DECK_PLUGIN_DIR : null,
  };
}

/** Whether Claude's own Aside is on this computer (naru-kit §4.4). */
export const asideInstalledHere = () => isAsideAvailable();
