import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';

import { memorySnapshotsDb } from '@/modules/database/index.js';
import { isOutsideTool } from '@/modules/memory/memory.policy.js';

import type { NaruTool } from './naru-kit.tools.js';

/**
 * naru-gateway (docs/specs/naru-cli-zero-mcp.md):
 * Collapses 40+ secondary naru MCP tools into a single lightweight gateway (`naru_tool`),
 * plus an optional `naru_confirm` gateway (loaded ONLY when alwaysAsk tools like deck write
 * or phone_install are active).
 *
 * Benefits:
 *  - Normal chat exposes only 4–7 MCP tools total (UI-card tools + naru_tool).
 *  - `naru_tool({ action: "help" })` prints live Zod schemas directly from the active tools (zero doc drift).
 *  - Preserves per-action default-mode approval (`isAutoAllowedCall`), bypass alwaysAsk (`naru_confirm`),
 *    native MCP image block returns (1-turn screenshots), unified Chrome side-view hooks, and
 *    server-enforced outside-content tainting (`memorySnapshotsDb.markOutside`).
 */

export const NARU_GATEWAY_TOOL_NAME = 'naru_tool';
export const NARU_CONFIRM_TOOL_NAME = 'naru_confirm';
export const NARU_GATEWAY_TOOL = `mcp__naru__${NARU_GATEWAY_TOOL_NAME}`;
export const NARU_CONFIRM_TOOL = `mcp__naru__${NARU_CONFIRM_TOOL_NAME}`;

/** Maps each underlying tool name to its clean `group.action` canonical gateway name. */
export const CANONICAL_ACTION_MAP: Readonly<Record<string, string>> = {
  // Schedules
  schedule_message: 'schedule.add',
  list_scheduled: 'schedule.list',
  cancel_scheduled: 'schedule.cancel',
  // Mailbox
  mailbox_list: 'mailbox.list',
  mailbox_get: 'mailbox.get',
  mailbox_done: 'mailbox.done',
  mailbox_channel_list: 'mailbox.channel_list',
  mailbox_channel_create: 'mailbox.channel_create',
  mailbox_rule_set: 'mailbox.rule_set',
  mailbox_rule_off: 'mailbox.rule_off',
  // Browser (naru Chrome / Side view)
  browser_create_session: 'browser.create_session',
  browser_list_sessions: 'browser.list_sessions',
  browser_snapshot: 'browser.snapshot',
  browser_take_screenshot: 'browser.take_screenshot',
  browser_navigate: 'browser.navigate',
  browser_history: 'browser.history',
  browser_inspect: 'browser.inspect',
  browser_highlight: 'browser.highlight',
  browser_click: 'browser.click',
  browser_type: 'browser.type',
  browser_fill_form: 'browser.fill_form',
  browser_press_key: 'browser.press_key',
  browser_select_option: 'browser.select_option',
  browser_upload_file: 'browser.upload_file',
  browser_wait_for: 'browser.wait_for',
  browser_tabs: 'browser.tabs',
  browser_close_session: 'browser.close_session',
  // Page comments
  page_comments_list: 'page_comments.list',
  page_comment_reply: 'page_comments.reply',
  page_comment_resolve: 'page_comments.resolve',
  // Devices (Tailscale)
  devices_status: 'devices.status',
  devices_find: 'devices.find',
  devices_open_this_computer: 'devices.open_this_computer',
  devices_add: 'devices.add',
  // Deck (Stream Deck / Mirabox)
  deck_detect: 'deck.detect',
  deck_config_read: 'deck.config_read',
  deck_preview: 'deck.preview',
  deck_setup: 'deck.setup',
  deck_config_patch: 'deck.config_patch',
  deck_key_upsert: 'deck.key_upsert',
  deck_key_remove: 'deck.key_remove',
  // Android phone screen
  phone_list: 'phone.list',
  phone_screenshot: 'phone.screenshot',
  phone_ax: 'phone.ax',
  phone_tap: 'phone.tap',
  phone_gesture: 'phone.gesture',
  phone_type: 'phone.type',
  phone_button: 'phone.button',
  phone_rotate: 'phone.rotate',
  phone_launch: 'phone.launch',
  phone_logcat: 'phone.logcat',
  phone_install: 'phone.install',
  // Peer conversations (non-Claude)
  list_conversations: 'peer.list',
  send_to_conversation: 'peer.send',
  // Sub-agent status
  check_agent: 'agent.check',
  // Worktrees
  prepare_worktree: 'worktree.prepare',
  merge_worktree: 'worktree.merge',
  // Theme board launcher
  theme_board_open: 'theme.open',
  // Memory search alias
  memory_search: 'memory.search',
};

type GatewayEntry = {
  canonical: string;
  group: string;
  tool: NaruTool;
  confirmOnly: boolean;
};

export type GatewayDeps = {
  beforeChromeCall?: (sessionId: string) => Promise<void>;
  afterChromeCall?: (sessionId: string, toolName: string, input: unknown, turn: { announced: boolean }, options?: { failed?: boolean }) => void;
  markOutside?: (sessionId: string, toolName: string) => void;
};

export type NaruGatewayBundle = {
  tools: NaruTool[];
  /** True when the given MCP tool call should auto-allow without prompting in default/acceptEdits mode. */
  isAutoAllowedCall: (toolName: string, input: unknown) => boolean;
  /** Reset per-turn state (e.g. sideViewTurn.announced on warm-held Claude turns) and flush buffered outside taint. */
  newTurn: () => void;
  /** Canonical names available in `naru_tool` and `naru_confirm`. */
  regularActions: string[];
  confirmActions: string[];
};

function coerceParams(raw: unknown): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, value: {} };
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return { ok: true, value: {} };
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return { ok: true, value: parsed as Record<string, unknown> };
      }
      return { ok: false, error: 'params JSON string must decode to a JSON object.' };
    } catch (error) {
      return { ok: false, error: `params JSON string could not be parsed: ${error instanceof Error ? error.message : String(error)}` };
    }
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return { ok: true, value: raw as Record<string, unknown> };
  }
  return { ok: false, error: 'params must be a JSON object.' };
}

const RETRY_HINT = 'Do not give up — retry immediately using the exact action and params shown in expected.paramsSchema.';

const jsonResult = (value: unknown, isError = false) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value, null, 1) }],
  ...(isError ? { isError: true } : {}),
});

function canonicalActionFor(toolName: string): string {
  return CANONICAL_ACTION_MAP[toolName] ?? toolName;
}

function groupOf(canonical: string): string {
  const dot = canonical.indexOf('.');
  return dot > 0 ? canonical.slice(0, dot) : 'other';
}

function toJsonSchema(target: NaruTool): Record<string, unknown> {
  try {
    const schema = z.toJSONSchema(z.object(target.inputSchema ?? {})) as Record<string, unknown>;
    delete schema.$schema;
    return schema;
  } catch {
    return { type: 'object', properties: {} };
  }
}

function isGatewayOutsideTool(underlyingName: string): boolean {
  return isOutsideTool(`mcp__naru__${underlyingName}`) || underlyingName.startsWith('phone_');
}

function defaultMarkOutside(sessionId: string, canonicalMcpName: string): void {
  try {
    memorySnapshotsDb.markOutside(sessionId, canonicalMcpName);
  } catch {
    // Best-effort: never blocks a tool when DB is uninitialized in tests.
  }
}

async function runChromeBefore(sessionId: string, deps?: GatewayDeps): Promise<void> {
  if (deps?.beforeChromeCall) {
    await deps.beforeChromeCall(sessionId);
    return;
  }
  const sideView = await import('@/modules/side-view/index.js').catch(() => null);
  if (sideView) {
    await sideView.beforeChromeCall(sessionId).catch((error: unknown) => {
      console.warn('[naru-gateway] beforeChromeCall failed:', error instanceof Error ? error.message : error);
    });
  }
}

async function runChromeAfter(
  sessionId: string,
  canonicalMcpName: string,
  input: unknown,
  turn: { announced: boolean },
  failed: boolean,
  deps?: GatewayDeps,
): Promise<void> {
  if (deps?.afterChromeCall) {
    deps.afterChromeCall(sessionId, canonicalMcpName, input, turn, { failed });
    return;
  }
  const sideView = await import('@/modules/side-view/index.js').catch(() => null);
  if (sideView) {
    try {
      sideView.afterChromeCall(sessionId, canonicalMcpName, input, turn, { failed });
    } catch (error: unknown) {
      console.warn('[naru-gateway] afterChromeCall failed:', error instanceof Error ? error.message : error);
    }
  }
}

export function buildNaruGateways(options: {
  regularTools: NaruTool[];
  confirmTools: NaruTool[];
  autoAllowToolNames: ReadonlySet<string>;
  appSessionId: () => string | null;
  deps?: GatewayDeps;
}): NaruGatewayBundle {
  const byKey = new Map<string, GatewayEntry>();
  const regularEntries: GatewayEntry[] = [];
  const confirmEntries: GatewayEntry[] = [];

  const register = (item: NaruTool, confirmOnly: boolean) => {
    const canonical = canonicalActionFor(item.name);
    const entry: GatewayEntry = { canonical, group: groupOf(canonical), tool: item, confirmOnly };
    if (confirmOnly) confirmEntries.push(entry);
    else regularEntries.push(entry);
    byKey.set(canonical, entry);
    byKey.set(item.name, entry);
  };

  for (const t of options.regularTools) register(t, false);
  for (const t of options.confirmTools) register(t, true);

  const sideViewTurn = { announced: false };
  const pendingOutside: string[] = [];
  const markOutside = options.deps?.markOutside ?? defaultMarkOutside;

  const flushPendingOutside = (sessionId: string | null) => {
    if (!sessionId || pendingOutside.length === 0) return;
    while (pendingOutside.length > 0) {
      const next = pendingOutside.shift()!;
      markOutside(sessionId, next);
    }
  };

  const newTurn = () => {
    sideViewTurn.announced = false;
    flushPendingOutside(options.appSessionId());
  };

  const lookup = (rawAction: unknown): GatewayEntry | null => {
    const key = typeof rawAction === 'string' ? rawAction.trim() : '';
    return key ? (byKey.get(key) ?? null) : null;
  };

  const groupsSummary = () => {
    const groups: Record<string, string[]> = {};
    for (const entry of regularEntries) {
      (groups[entry.group] ??= []).push(entry.canonical);
    }
    return groups;
  };

  const describeEntry = (entry: GatewayEntry) => ({
    action: entry.canonical,
    alias: entry.tool.name !== entry.canonical ? entry.tool.name : undefined,
    gateway: entry.confirmOnly ? NARU_CONFIRM_TOOL_NAME : NARU_GATEWAY_TOOL_NAME,
    description: entry.tool.description,
    paramsSchema: toJsonSchema(entry.tool),
  });

  const executeEntry = async (entry: GatewayEntry, rawParams: unknown, extra: unknown) => {
    const coerced = coerceParams(rawParams);
    if (!coerced.ok) {
      return jsonResult({
        error: `Invalid params for "${entry.canonical}": ${coerced.error}`,
        retryHint: RETRY_HINT,
        expected: describeEntry(entry),
      }, true);
    }
    const parsed = z.object(entry.tool.inputSchema ?? {}).safeParse(coerced.value);
    if (!parsed.success) {
      return jsonResult({
        error: `Invalid params for "${entry.canonical}": ${parsed.error.message}`,
        retryHint: RETRY_HINT,
        expected: describeEntry(entry),
      }, true);
    }
    const sessionId = options.appSessionId();
    const canonicalMcpName = `mcp__naru__${entry.tool.name}`;
    flushPendingOutside(sessionId);
    if (isGatewayOutsideTool(entry.tool.name)) {
      if (sessionId) markOutside(sessionId, canonicalMcpName);
      else pendingOutside.push(canonicalMcpName);
    }
    const isChrome = entry.tool.name.startsWith('browser_');
    if (isChrome && sessionId) {
      await runChromeBefore(sessionId, options.deps);
    }
    let failed = false;
    try {
      const result = await entry.tool.handler(parsed.data, extra);
      failed = Boolean(result && typeof result === 'object' && (result as { isError?: unknown }).isError === true);
      return result;
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      const latestSessionId = options.appSessionId() ?? sessionId;
      flushPendingOutside(latestSessionId);
      if (isChrome && latestSessionId) {
        await runChromeAfter(latestSessionId, canonicalMcpName, parsed.data, sideViewTurn, failed, options.deps);
      }
    }
  };

  const activeGroups = [...new Set(regularEntries.map((e) => e.group))];
  const gatewayDescription = [
    `Run a naru app action (${activeGroups.join(', ') || 'none'}).`,
    'Call with action: "help" (optional params: { group } or { action }) to inspect live schemas.',
    ...(confirmEntries.length ? [`High-impact actions (${confirmEntries.map((e) => e.canonical).join(', ')}) require ${NARU_CONFIRM_TOOL_NAME}.`] : []),
  ].join(' ');

  const tools: NaruTool[] = [];

  if (regularEntries.length > 0 || confirmEntries.length > 0) {
    tools.push(tool(
      NARU_GATEWAY_TOOL_NAME,
      gatewayDescription,
      {
        action: z.string().min(1).describe('Action name (e.g. "help", "schedule.add", "mailbox.list", "browser.snapshot")'),
        params: z.union([z.record(z.string(), z.unknown()), z.string()]).optional().describe('Action parameters object (omit for parameterless actions)'),
      },
      async (args, extra) => {
        const action = args.action.trim();
        if (action === 'help') {
          const helpCoerced = coerceParams(args.params);
          const helpParams = helpCoerced.ok ? helpCoerced.value : {};
          const wantedAction = typeof helpParams.action === 'string' ? helpParams.action.trim() : '';
          if (wantedAction) {
            const target = lookup(wantedAction);
            if (!target) {
              return jsonResult({
                error: `Unknown action "${wantedAction}".`,
                groups: groupsSummary(),
                confirmActions: confirmEntries.map((e) => e.canonical),
              }, true);
            }
            return jsonResult(describeEntry(target));
          }
          const wantedGroup = typeof helpParams.group === 'string' ? helpParams.group.trim() : '';
          if (wantedGroup) {
            const matches = [...regularEntries, ...confirmEntries].filter((e) => e.group === wantedGroup);
            if (!matches.length) {
              return jsonResult({
                error: `Unknown group "${wantedGroup}".`,
                groups: groupsSummary(),
                confirmActions: confirmEntries.map((e) => e.canonical),
              }, true);
            }
            return jsonResult({ group: wantedGroup, actions: matches.map(describeEntry) });
          }
          return jsonResult({
            groups: groupsSummary(),
            ...(confirmEntries.length ? { confirmActions: confirmEntries.map((e) => e.canonical) } : {}),
            tip: 'Pass params: { group: "<group>" } or { action: "<action>" } for exact parameter schemas.',
          });
        }

        const entry = lookup(action);
        if (!entry) {
          return jsonResult({
            error: `Unknown or unavailable naru action "${action}".`,
            retryHint: 'Call naru_tool({ action: "help" }) to list available actions, then retry.',
            groups: groupsSummary(),
            ...(confirmEntries.length ? { confirmActions: confirmEntries.map((e) => e.canonical) } : {}),
          }, true);
        }
        if (entry.confirmOnly) {
          return jsonResult({
            error: `Action "${entry.canonical}" always requires user confirmation. Call ${NARU_CONFIRM_TOOL_NAME}({ action: "${entry.canonical}", params }) instead.`,
            retryHint: RETRY_HINT,
            expected: describeEntry(entry),
          }, true);
        }
        return executeEntry(entry, args.params, extra);
      },
    ) as NaruTool);
  }

  if (confirmEntries.length > 0) {
    tools.push(tool(
      NARU_CONFIRM_TOOL_NAME,
      `Run a naru action that ALWAYS shows a user confirmation card (${confirmEntries.map((e) => e.canonical).join(', ')}).`,
      {
        action: z.string().min(1).describe(`Confirm action (${confirmEntries.map((e) => e.canonical).join(' | ')})`),
        params: z.union([z.record(z.string(), z.unknown()), z.string()]).optional().describe('Action parameters object'),
      },
      async (args, extra) => {
        const entry = lookup(args.action);
        if (!entry || !entry.confirmOnly) {
          return jsonResult({
            error: `Unknown confirm action "${args.action}". Available: ${confirmEntries.map((e) => e.canonical).join(', ')}.`,
          }, true);
        }
        return executeEntry(entry, args.params, extra);
      },
    ) as NaruTool);
  }

  const isAutoAllowedCall = (toolName: string, input: unknown): boolean => {
    if (toolName === NARU_CONFIRM_TOOL) return false;
    if (toolName === NARU_GATEWAY_TOOL) {
      const action = typeof (input as { action?: unknown } | null)?.action === 'string'
        ? (input as { action: string }).action.trim()
        : '';
      if (!action || action === 'help') return true;
      const entry = lookup(action);
      // Unknown or confirm-only actions return an immediate error/redirect without side effects.
      if (!entry || entry.confirmOnly) return true;
      return options.autoAllowToolNames.has(`mcp__naru__${entry.tool.name}`);
    }
    return options.autoAllowToolNames.has(toolName);
  };

  return {
    tools,
    isAutoAllowedCall,
    newTurn,
    regularActions: regularEntries.map((e) => e.canonical),
    confirmActions: confirmEntries.map((e) => e.canonical),
  };
}
