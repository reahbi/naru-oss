import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { sessionsDb } from '@/modules/database/index.js';
import { readLinkedWorktree } from '@/shared/utils.js';
import {
  buildPreparedWorktreeInstructions,
  createMergeWorktreeTool,
  createPrepareWorktreeTool,
  findGitCheckoutSync,
  PREPARE_WORKTREE_TOOL,
} from '@/modules/worktrees/worktree-naru.tool.js';

import {
  BROWSER_LOGIN_PLUGIN_DIR,
  BROWSER_LOGIN_SKILL_FILE,
  BROWSER_LOGIN_TOOL,
  createRequestBrowserLoginTool,
  isAsideAvailable,
  resolveLiveTab,
} from '@/modules/browser-live/index.js';
import { browserUseService, createBrowserTools, hasPaneLink } from '@/modules/browser-use/index.js';
import { createDeviceTools, DEVICE_PLUGIN_DIR, DEVICE_READ_TOOL_NAMES, DEVICE_SKILL_FILE } from '@/modules/device-connect/device-connect.tool.js';
import {
  createDeckTools,
  DECK_PLUGIN_DIR,
  DECK_READ_TOOL_NAMES,
  DECK_SKILL_FILE,
  DECK_WRITE_TOOL_NAMES,
  isDeckActiveOnHost,
} from '@/modules/deck/deck.tool.js';
import { SCREEN_PLUGIN_DIR, SCREEN_SKILL_FILE } from '@/modules/side-view/computer-screen.skill.js';
import { PREVIEW_PLUGIN_DIR, PREVIEW_SKILL_FILE } from '@/modules/side-view/side-view.skill.js';
import { createPageCommentTools, PAGE_COMMENT_TOOL_NAMES } from '@/modules/side-view/page-comments.tools.js';
import { isPhoneScreenEnabled } from '@/modules/side-view/android-device.service.js';
import {
  createPhoneTools,
  PHONE_ALWAYS_ASK_TOOL_NAMES,
  PHONE_AUTO_ALLOW_TOOL_NAMES,
  PHONE_PLUGIN_DIR,
  PHONE_SKILL_FILE,
} from '@/modules/side-view/phone.tools.js';
import { createMailboxTools, MAILBOX_PLUGIN_DIR, MAILBOX_SKILL_FILE, MAILBOX_TOOL_NAMES } from '@/modules/mailbox/mailbox.tool.js';
import { createPeerTools } from '@/modules/peer-notes/index.js';
import { CHECK_AGENT_TOOL, createSubagentTools, RUN_AGENT_TOOL } from '@/modules/cross-subagent/cross-subagent.tools.js';
import { buildWorktreeInstructions } from '@/modules/providers/list/claude/claude-worktree-instructions.js';
import { createScheduleTools, SCHEDULE_TOOL_NAMES } from '@/modules/scheduled-messages/scheduled-messages.tool.js';
import { createSendFileTool, SEND_FILE_INSTRUCTIONS, SEND_FILE_TOOL } from '@/modules/send-file/index.js';
// Straight from their files: the theme and user module indexes reach back to the providers (an import cycle).
// oxlint-disable-next-line boundaries/dependencies
import { themeDraftForCwd } from '@/modules/theme/theme.chat.js';
// oxlint-disable-next-line boundaries/dependencies
import { THEME_CHAT_INSTRUCTIONS, THEME_OPEN_TOOL, THEME_PLUGIN_DIR, THEME_SKILL_FILE, THEME_TOOL_NAMES, createThemeOpenTool, createThemeTools } from '@/modules/theme/theme.tools.js';
// oxlint-disable-next-line boundaries/dependencies
import { hubOrigin } from '@/modules/user/preferences.sync.js';
// oxlint-disable-next-line boundaries/dependencies
import { resolveUserLanguage } from '@/modules/user/user-language.js';
import { buildMemoryKit } from '@/modules/memory/memory.instance.js';
import { getLocaleMeta, type LocaleCode } from '../../../shared/locales.js';
import { buildNaruGateways, NARU_CONFIRM_TOOL } from './naru-gateway.js';

/** Local Claude plugin for core naru_tool actions (schedules, peer handoffs, worktree, theme open, live help). */
export const CORE_PLUGIN_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'plugin');
export const CORE_SKILL_FILE = path.join(CORE_PLUGIN_DIR, 'skills', 'naru-core', 'SKILL.md');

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
  /** Optional override for whether a Stream Deck / Mirabox is active on this host (defaults to isDeckActiveOnHost()). */
  deckActive?: boolean;
};

export type NaruKit = {
  tools: NaruTool[];
  /** Full `mcp__naru__…` names that run without asking (Claude's allowedTools); the rest ask in modes that ask. */
  autoAllowNames: string[];
  /** Full `mcp__naru__…` names that ALWAYS show a user confirmation card, even in bypassPermissions. */
  alwaysAskNames: string[];
  /** Per-call auto-allow resolver (checks individual actions inside naru_tool so safe actions auto-allow while browser/device writes ask in default mode). */
  isAutoAllowedCall: (toolName: string, input: unknown) => boolean;
  /** Reset per-turn gateway state (side-view announcement & buffered outside taint) for warm-held turns. */
  newTurn: () => void;
  instructions: string[];
  /** Core naru_tool skill as a Claude plugin folder (Claude only); null in theme drafts. */
  corePluginDir: string | null;
  /** The mailbox's skills as a Claude plugin folder; null off the hub. */
  mailboxPluginDir: string | null;
  /** Whether schedule tools were built (Claude's /loop hook needs it). */
  hasScheduleTools: boolean;
  /** In a theme draft's folder: the theme skill as a Claude plugin folder (Claude only); null elsewhere. */
  themePluginDir: string | null;
  /** While a browser can show it: the test-server skill as a Claude plugin folder (Claude only); null otherwise. */
  previewPluginDir: string | null;
  /** The computer-screen skill (the header's [Remote] button) as a Claude plugin folder (Claude only); null in a theme draft. */
  screenPluginDir: string | null;
  /** The optional Stream Deck / Mirabox setup skill as a Claude plugin folder (Claude only, when active on host). */
  deckPluginDir: string | null;
  /** Tailscale device-connect skill as a Claude plugin folder (Claude only, when device tools are available). */
  devicePluginDir: string | null;
  /** Browser control + login/2FA/CAPTCHA handoff skill as a Claude plugin folder (Claude only, when a browser is reachable). */
  browserLoginPluginDir: string | null;
  /** Android phone / emulator control skill as a Claude plugin folder (Claude only, when phone screen is enabled). */
  phonePluginDir: string | null;
};

const ASIDE_INSTRUCTIONS = 'Aside (`aside` MCP repl/exec): use repl yourself for web work with the user\'s logins; use exec only when asked or on an unfamiliar multi-step site. Run `aside guide` if unsure.';

const BROWSER_LOGIN_SECRET_GUARD = 'Browser login/2FA/CAPTCHA: never ask the user for a password, code, or secret in chat — use request_browser_login.';

const PANE_ATTACHED_NOTE = 'Side view browser attached: `naru_tool` `browser.*` drives the live side-view pane (`localhost` is tunnelled); never close tabs you did not open, and inspect "[옆 화면 메모 N]" with `browser.inspect`.';

function coreGuardrails(options: { isClaude: boolean; hasSchedule: boolean; hasSubagent: boolean; provider: string }): string | null {
  const parts: string[] = [];
  if (options.hasSchedule) {
    parts.push('for later or repeating tasks, use `naru_tool` `schedule.add` (never compute timestamps, sleep, wait, loop, or run now) and end your turn');
    if (options.provider === 'gemini') {
      parts.push('your own schedule tool stops when this run ends so always use `schedule.add`');
    }
  }
  if (options.hasSubagent) {
    parts.push('hand work to another AI with `run_agent` (never shell out to `claude -p`, `agy -p`, `gemini`, or `codex exec`) and end your turn without polling');
  }
  parts.push(
    options.isClaude
      ? 'after handing work to another conversation via `SendMessage` (`[work]`/`[일]` or `naru:new/<project>`), end your turn without waiting'
      : 'after handing work to another conversation via `naru_tool` `peer.send` (`[work]`/`[일]` or `naru:new/<project>`), end your turn without waiting',
  );
  return parts.length ? `Core rules: ${parts.join('; ')}.` : null;
}

/** Compact on-demand skill index for non-Claude providers (Claude discovers local plugins natively). */
function buildSkillCatalog(entries: Array<{ trigger: string; file: string }>): string | null {
  if (!entries.length) return null;
  return [
    '# naru skills (MUST read the matching SKILL.md BEFORE calling tools for these tasks)',
    ...entries.map((entry) => `- ${entry.trigger}: ${entry.file}`),
  ].join('\n');
}

/**
 * Tells the AI to follow the user's message language first and fall back to the
 * active naru UI locale for ambiguous or system-initiated turns.
 */
export function languageInstruction(lang: LocaleCode): string {
  const meta = getLocaleMeta(lang);
  return `Language: match the user's message language; for ambiguous or system-initiated turns, reply in ${meta.label} (${meta.code}).`;
}

/**
 * naru-kit (docs/specs/naru-cli-zero-mcp.md):
 * Exposes 1st-class UI-card MCP tools directly (`send_file`, `request_browser_login`,
 * `run_agent`, `memory_*`) and collapses all 40+ secondary tools behind a single
 * lightweight `naru_tool` gateway (+ optional `naru_confirm` when deck writes or
 * phone APK installs are active).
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
      isAutoAllowedCall: () => false,
      newTurn: () => {},
      instructions: [languageInstruction(language)],
      corePluginDir: null,
      mailboxPluginDir: null,
      hasScheduleTools: false,
      themePluginDir: null,
      previewPluginDir: null,
      screenPluginDir: null,
      deckPluginDir: null,
      devicePluginDir: null,
      browserLoginPluginDir: null,
      phonePluginDir: null,
    };
  }

  const scheduleTools = (() => {
    const sessionId = appSessionId();
    return sessionId && Number.isInteger(userId) ? createScheduleTools({ sessionId, userId: userId as number, runOptions }) : [];
  })();

  const isPlanMode = runOptions?.permissionMode === 'plan';
  const linkedWorktree = cwd ? await readLinkedWorktree(cwd).catch(() => null) : null;
  const worktreeTools: NaruTool[] = [];
  const worktreeAutoAllow: string[] = [];
  let worktreeInstructions: string | null = null;

  if (linkedWorktree) {
    const canOfferMergeTool = !isClaude && !isPlanMode && Boolean(cwd);
    worktreeInstructions = await buildWorktreeInstructions(cwd, { hasMergeTool: canOfferMergeTool }).catch(() => null);
    if (canOfferMergeTool && cwd) {
      worktreeTools.push(createMergeWorktreeTool({ cwd, worktreePath: cwd, mainRoot: linkedWorktree.mainRoot }));
    }
  } else if (!isClaude && !isPlanMode && cwd) {
    const checkout = findGitCheckoutSync(cwd);
    if (checkout && !checkout.isLinked) {
      const sid = appSessionId();
      let prepared: { path: string; branch: string | null } | null = null;
      if (sid) {
        try {
          prepared = sessionsDb.getPreparedWorktree(sid);
        } catch {
          prepared = null;
        }
      }
      if (prepared?.path && fs.existsSync(prepared.path)) {
        const preparedLinked = await readLinkedWorktree(prepared.path).catch(() => null);
        if (preparedLinked?.branch && preparedLinked?.baseBranch) {
          worktreeTools.push(createMergeWorktreeTool({
            cwd,
            worktreePath: prepared.path,
            mainRoot: preparedLinked.mainRoot,
          }));
          worktreeInstructions = buildPreparedWorktreeInstructions({
            worktreePath: prepared.path,
            branch: preparedLinked.branch,
            mainRoot: preparedLinked.mainRoot,
            baseBranch: preparedLinked.baseBranch,
            hasMergeTool: true,
          });
        }
      } else {
        if (sid && prepared?.path) {
          try {
            sessionsDb.clearPreparedWorktree(sid);
          } catch {
            // Best-effort cleanup; never blocks building the kit.
          }
        }
        worktreeTools.push(createPrepareWorktreeTool({ cwd, appSessionId }));
        worktreeAutoAllow.push(PREPARE_WORKTREE_TOOL);
      }
    }
  }

  const memoryKit = await buildMemoryKit({ provider: context.provider, cwd, appSessionId }).catch((error) => {
    console.warn('[memory] memory for the turn failed:', error instanceof Error ? error.message : error);
    return { instructions: [] as string[], tools: [] as NaruTool[], gatewayTools: [] as NaruTool[], toolNames: [] as string[] };
  });

  const hasPane = hasPaneLink(appSessionId());
  const chromeEnabled = browserUseService.isEnabled() || hasPane;
  const browserTools = chromeEnabled ? createBrowserTools({ ownerId: appSessionId }) : [];
  const pageCommentTools = chromeEnabled && cwd ? createPageCommentTools({ cwd }) : [];
  const phoneTools = isPhoneScreenEnabled() ? createPhoneTools() : [];
  const browserReachable = context.aside || chromeEnabled;
  const browserLoginTool = createRequestBrowserLoginTool({
    sessionId: appSessionId,
    userId,
    runOptions,
    chromeEnabled: () => browserUseService.isEnabled() || hasPaneLink(appSessionId()),
    asideAvailable: () => context.aside,
    resolveTab: resolveLiveTab,
  });

  const mailboxTools = createMailboxTools({ cwd });
  const deviceTools = createDeviceTools({ language });
  const peerTools = isClaude ? [] : createPeerTools({ appSessionId, userId });
  const subagentTools = appSessionId() && Number.isInteger(userId) ? createSubagentTools({ appSessionId, userId, runOptions }) : [];
  const runAgentTools = subagentTools.filter((t) => t.name === 'run_agent');
  const checkAgentTools = subagentTools.filter((t) => t.name !== 'run_agent');

  const themeDraft = themeDraftForCwd(cwd);
  const deckActive = context.deckActive ?? isDeckActiveOnHost();
  const deckTools = !themeDraft && deckActive ? createDeckTools({ appSessionId, runOptions, language }) : [];
  const deckWriteSet = new Set<string>(DECK_WRITE_TOOL_NAMES);
  const phoneConfirmSet = new Set<string>(PHONE_ALWAYS_ASK_TOOL_NAMES);
  const deckReadTools = deckTools.filter((t) => !deckWriteSet.has(`mcp__naru__${t.name}`));
  const deckWriteTools = deckTools.filter((t) => deckWriteSet.has(`mcp__naru__${t.name}`));
  const phoneReadTools = phoneTools.filter((t) => !phoneConfirmSet.has(`mcp__naru__${t.name}`));
  const phoneConfirmTools = phoneTools.filter((t) => phoneConfirmSet.has(`mcp__naru__${t.name}`));

  const themeTools = themeDraft ? createThemeTools({ cwd, userId }) : [];
  const themeOpen = !themeDraft && !hubOrigin() ? [createThemeOpenTool({ language })] : [];

  // 1st-class UI-card MCP tools (preserved directly so live/reloaded cards & Android app work identically).
  const directAutoAllowNames = [
    SEND_FILE_TOOL,
    BROWSER_LOGIN_TOOL,
    ...(runAgentTools.length ? [RUN_AGENT_TOOL] : []),
    ...(themeTools.length ? [...THEME_TOOL_NAMES, 'mcp__naru__theme_board_pick'] : []),
    ...memoryKit.toolNames,
    ...(context.extraToolNames ?? []),
  ];

  // Underlying auto-allow set used inside `naru_tool` per-action permission checks.
  const underlyingAutoAllowSet = new Set<string>([
    ...directAutoAllowNames,
    ...(scheduleTools.length ? SCHEDULE_TOOL_NAMES : []),
    ...(mailboxTools.length ? MAILBOX_TOOL_NAMES : []),
    ...(pageCommentTools.length ? PAGE_COMMENT_TOOL_NAMES : []),
    ...(deviceTools.length ? DEVICE_READ_TOOL_NAMES : []),
    ...(deckReadTools.length ? [...DECK_READ_TOOL_NAMES] : []),
    ...(phoneReadTools.length ? PHONE_AUTO_ALLOW_TOOL_NAMES : []),
    ...peerTools.map((peerTool) => `mcp__naru__${peerTool.name}`),
    ...(checkAgentTools.length ? [CHECK_AGENT_TOOL] : []),
    ...worktreeAutoAllow,
    ...(themeOpen.length ? [THEME_OPEN_TOOL] : []),
    ...(memoryKit.gatewayTools.length ? ['mcp__naru__memory_search'] : []),
  ]);

  const regularGatewayTools: NaruTool[] = [
    ...scheduleTools,
    ...mailboxTools,
    ...browserTools,
    ...pageCommentTools,
    ...deviceTools,
    ...deckReadTools,
    ...phoneReadTools,
    ...peerTools,
    ...checkAgentTools,
    ...worktreeTools,
    ...themeOpen,
    ...(memoryKit.gatewayTools as NaruTool[]),
  ];
  const confirmGatewayTools: NaruTool[] = [
    ...deckWriteTools,
    ...phoneConfirmTools,
  ];

  const gateway = buildNaruGateways({
    regularTools: regularGatewayTools,
    confirmTools: confirmGatewayTools,
    autoAllowToolNames: underlyingAutoAllowSet,
    appSessionId,
  });

  const tools: NaruTool[] = [
    createSendFileTool(cwd),
    browserLoginTool,
    ...runAgentTools,
    ...(memoryKit.tools as NaruTool[]),
    ...themeTools,
    ...gateway.tools,
    ...(context.extraTools ?? []),
  ];

  const autoAllowNames = [...directAutoAllowNames];
  const alwaysAskNames = gateway.confirmActions.length ? [NARU_CONFIRM_TOOL] : [];

  const gatewayLine = gateway.tools.length
    ? `naru actions: use \`naru_tool({ action, params })\` for schedules, mailbox, browser, devices, peer chats, worktrees, theme board, etc. (\`action: "help"\` inspects live schemas).`
      + (gateway.confirmActions.length ? ' High-impact deck/phone writes require `naru_confirm`.' : '')
    : null;

  const coreLine = themeDraft ? null : coreGuardrails({
    isClaude,
    hasSchedule: scheduleTools.length > 0,
    hasSubagent: runAgentTools.length > 0,
    provider: context.provider,
  });

  const skillCatalog = isClaude ? null : buildSkillCatalog([
    ...(!themeDraft ? [{ trigger: 'Core naru actions (schedules, peer chats, theme open, worktree, help)', file: CORE_SKILL_FILE }] : []),
    ...(themeDraft ? [{ trigger: 'naru theme board (design theme slots, assets, apply/undo)', file: THEME_SKILL_FILE }] : []),
    ...(browserReachable ? [{ trigger: 'Browser control (side view / Chrome) & login/2FA/CAPTCHA handoff', file: BROWSER_LOGIN_SKILL_FILE }] : []),
    ...(chromeEnabled && !themeDraft ? [{ trigger: 'Start project test server in side view', file: PREVIEW_SKILL_FILE }] : []),
    ...(!themeDraft ? [{ trigger: 'Remote computer whole screen ([Remote] / 원격)', file: SCREEN_SKILL_FILE }] : []),
    ...(mailboxTools.length ? [{ trigger: 'Mailbox (우체통) & channels (통로)', file: MAILBOX_SKILL_FILE }] : []),
    ...(deviceTools.length ? [{ trigger: 'Connect other computers/phone (Tailscale)', file: DEVICE_SKILL_FILE }] : []),
    ...(deckTools.length ? [{ trigger: 'Stream Deck / Mirabox setup (only when asked)', file: DECK_SKILL_FILE }] : []),
    ...(phoneTools.length ? [{ trigger: 'Android phone / emulator control', file: PHONE_SKILL_FILE }] : []),
  ]);

  const instructions = [
    SEND_FILE_INSTRUCTIONS,
    languageInstruction(language),
    ...(gatewayLine ? [gatewayLine] : []),
    ...(coreLine ? [coreLine] : []),
    ...(browserReachable ? [BROWSER_LOGIN_SECRET_GUARD] : []),
    ...(hasPane ? [PANE_ATTACHED_NOTE] : []),
    ...(!isClaude && context.aside ? [ASIDE_INSTRUCTIONS] : []),
    ...(themeTools.length ? [THEME_CHAT_INSTRUCTIONS] : []),
    ...(skillCatalog ? [skillCatalog] : []),
    ...(context.extraInstructions ?? []),
    ...(worktreeInstructions ? [worktreeInstructions] : []),
    ...memoryKit.instructions,
  ];

  return {
    tools,
    autoAllowNames,
    alwaysAskNames,
    isAutoAllowedCall: gateway.isAutoAllowedCall,
    newTurn: gateway.newTurn,
    instructions,
    corePluginDir: isClaude && !themeDraft ? CORE_PLUGIN_DIR : null,
    mailboxPluginDir: isClaude && mailboxTools.length ? MAILBOX_PLUGIN_DIR : null,
    hasScheduleTools: scheduleTools.length > 0,
    themePluginDir: isClaude && themeDraft ? THEME_PLUGIN_DIR : null,
    previewPluginDir: isClaude && chromeEnabled && !themeDraft ? PREVIEW_PLUGIN_DIR : null,
    screenPluginDir: isClaude && !themeDraft ? SCREEN_PLUGIN_DIR : null,
    deckPluginDir: isClaude && deckTools.length ? DECK_PLUGIN_DIR : null,
    devicePluginDir: isClaude && deviceTools.length ? DEVICE_PLUGIN_DIR : null,
    browserLoginPluginDir: isClaude && browserReachable ? BROWSER_LOGIN_PLUGIN_DIR : null,
    phonePluginDir: isClaude && phoneTools.length ? PHONE_PLUGIN_DIR : null,
  };
}

/** Whether Claude's own Aside is on this computer (naru-kit §4.4). */
export const asideInstalledHere = () => isAsideAvailable();
