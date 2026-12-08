import path from 'node:path';

import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';

import { getConnection } from '@/modules/database/index.js';
import { findRemoteComputer, listRemoteComputers, remoteRequest, type RemoteComputer } from '@/modules/hub/index.js';
import { getModuleDirectory } from '@/shared/utils.js';

import {
  detectLocalDeck,
  installLocalDeckPlugin,
  listInstalledApps,
  readDeckLocalSettings,
  removeDeckCustomKey,
  sanitizeDeviceId,
  upsertDeckCustomKey,
  writeDeckLocalSettings,
} from './deck.local.js';
import { deckStatus, readDeckSettings, writeDeckSettings } from './deck.service.js';
import { normalizePreviewDevice, normalizePreviewState, renderDeckPreview, resolveDeckTheme } from './deck.theme.js';

/**
 * naru (docs/specs/deck-universal.md §6.3, §7.1, D4):
 * AI-assisted Stream Deck / Mirabox setup & customization tools (`deck_*`),
 * supporting hub-to-remote relay via `computerId` and enforcing three mandatory security guards:
 *  1. Every write tool is in `DECK_WRITE_TOOL_NAMES` (always triggers a confirmation card even in bypassPermissions).
 *  2. Conversations started from external mailbox items (`<naru-external>` / auto rules) receive read tools ONLY.
 *  3. `app` custom keys are validated strictly against the target computer's installed-app whitelist (no shell commands).
 */

export const DECK_READ_TOOL_NAMES = [
  'mcp__naru__deck_detect',
  'mcp__naru__deck_config_read',
  'mcp__naru__deck_preview',
] as const;

export const DECK_WRITE_TOOL_NAMES = [
  'mcp__naru__deck_setup',
  'mcp__naru__deck_config_patch',
  'mcp__naru__deck_key_upsert',
  'mcp__naru__deck_key_remove',
] as const;

export const DECK_TOOL_NAMES = [...DECK_READ_TOOL_NAMES, ...DECK_WRITE_TOOL_NAMES] as const;

export const DECK_PLUGIN_DIR = path.join(getModuleDirectory(import.meta.url), 'plugin');
const DECK_SKILL_FILE = path.join(DECK_PLUGIN_DIR, 'skills', 'deck-setup', 'SKILL.md');

export const DECK_INSTRUCTIONS_CLAUDE = [
  'naru deck (optional physical Stream Deck / Mirabox controller): most users do not have a deck — never push deck setup unprompted.',
  'When the user asks to set up, check, or customize a Stream Deck / Mirabox (e.g. "내 덱 세팅해 줘", "스트림덱 연결해 줘", "버튼 추가해 줘"), use the naru-deck:deck-setup skill first, then use deck_* tools (pass computerId when targeting another computer on the hub).',
  'Keep the strict 2-zone main-screen boundary: only naru keys (home, usage, strip, internal screen) follow naru themes; PC shortcut keys (app, desktop, window) stay isolated.',
].join(' ');

export const DECK_INSTRUCTIONS_OTHER = [
  'naru deck (optional physical Stream Deck / Mirabox controller): most users do not have a deck — never push deck setup unprompted.',
  `When the user asks to set up, check, or customize a Stream Deck / Mirabox (e.g. "내 덱 세팅해 줘", "스트림덱 연결해 줘", "버튼 추가해 줘"), read ${DECK_SKILL_FILE} and follow it, then use deck_* tools (pass computerId when targeting another computer on the hub).`,
  'Keep the strict 2-zone main-screen boundary: only naru keys (home, usage, strip, internal screen) follow naru themes; PC shortcut keys (app, desktop, window) stay isolated.',
].join(' ');

const ok = (data: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] });
const fail = (message: string) => ({ content: [{ type: 'text' as const, text: JSON.stringify({ error: message }) }], isError: true });

export type DeckTargetResolution =
  | { kind: 'local'; computerId: 'local'; computerName: string }
  | { kind: 'remote'; computer: RemoteComputer }
  | { kind: 'ambiguous'; candidates: Array<{ computerId: string; computerName: string; connected: boolean }> };

export type DeckToolDeps = {
  listRemotes?: () => RemoteComputer[];
  findRemote?: (id: string) => RemoteComputer | null;
  callRemote?: (computer: RemoteComputer, pathname: string, init?: { method?: string; body?: unknown }) => Promise<{ ok: boolean; status: number; body: unknown }>;
  localStatus?: () => { pluginInstalled: boolean; seenAt: string | null; connected: boolean };
  localDetect?: () => unknown;
  localInstall?: () => Promise<unknown>;
  localApps?: () => ReturnType<typeof listInstalledApps>;
  currentLook?: () => Promise<string | null>;
  isExternal?: () => boolean;
};

async function defaultCallRemote(
  computer: RemoteComputer,
  pathname: string,
  init: { method?: string; body?: unknown } = {},
): Promise<{ ok: boolean; status: number; body: unknown }> {
  const response = await remoteRequest(computer, pathname, {
    method: init.method ?? 'GET',
    ...(init.body !== undefined
      ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(init.body) }
      : {}),
  });
  const body = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, body };
}

/**
 * Checks whether the current conversation originated from an external mailbox item or auto rule.
 * Security guard (deck-universal §7.1): external conversations NEVER receive deck write tools.
 */
export function isExternalDeckConversation(
  appSessionId: string | null | undefined,
  runOptions: Record<string, unknown> | null | undefined,
): boolean {
  if (runOptions) {
    if (runOptions.mailboxItemId || runOptions.externalSource || runOptions.fromMailbox || runOptions.mailboxRuleId) {
      return true;
    }
    const prompt = typeof runOptions.prompt === 'string' ? runOptions.prompt : '';
    if (prompt.includes('<naru-external')) return true;
  }
  if (!appSessionId) return false;
  try {
    const row = getConnection()
      .prepare('SELECT id FROM mailbox_items WHERE session_id = ? LIMIT 1')
      .get(appSessionId) as { id?: string } | undefined;
    return Boolean(row?.id);
  } catch {
    return false;
  }
}

/**
 * Resolves which computer a `deck_*` tool call should target:
 * - Explicit `computerId`: local ('local' / 'hub') or matching remote computer (by id or name).
 * - Omitted: checks which computers have a deck connected; picks the single connected computer,
 *   asks the user when multiple computers have connected decks, or defaults to local.
 */
export async function resolveDeckTarget(
  computerId: string | undefined,
  deps: DeckToolDeps = {},
): Promise<DeckTargetResolution> {
  const listRemotes = deps.listRemotes ?? listRemoteComputers;
  const findRemote = deps.findRemote ?? findRemoteComputer;
  const callRemote = deps.callRemote ?? defaultCallRemote;
  const localStat = deps.localStatus ?? (() => deckStatus());

  if (computerId && computerId.trim()) {
    const wanted = computerId.trim();
    if (wanted === 'local' || wanted === 'hub') {
      return { kind: 'local', computerId: 'local', computerName: 'this computer' };
    }
    const exact = findRemote(wanted)
      ?? listRemotes().find((c) => c.name.toLowerCase() === wanted.toLowerCase() || c.id.toLowerCase() === wanted.toLowerCase())
      ?? null;
    if (exact) return { kind: 'remote', computer: exact };
    throw new Error(`No computer named "${wanted}" was found on this hub.`);
  }

  const remotes = listRemotes();
  if (!remotes.length) {
    return { kind: 'local', computerId: 'local', computerName: 'this computer' };
  }

  const connected: Array<{ kind: 'local' } | { kind: 'remote'; computer: RemoteComputer }> = [];
  if (localStat().connected) connected.push({ kind: 'local' });

  await Promise.all(remotes.map(async (computer) => {
    try {
      const res = await callRemote(computer, '/api/deck/status');
      const body = res.body as { connected?: boolean } | null;
      if (res.ok && body?.connected) connected.push({ kind: 'remote', computer });
    } catch { /* unreachable remote skipped */ }
  }));

  if (connected.length === 1) {
    const only = connected[0];
    if (only.kind === 'local') return { kind: 'local', computerId: 'local', computerName: 'this computer' };
    return { kind: 'remote', computer: only.computer };
  }
  if (connected.length > 1) {
    return {
      kind: 'ambiguous',
      candidates: connected.map((c) => (c.kind === 'local'
        ? { computerId: 'local', computerName: 'this computer', connected: true }
        : { computerId: c.computer.id, computerName: c.computer.name, connected: true })),
    };
  }
  return { kind: 'local', computerId: 'local', computerName: 'this computer' };
}

export function createDeckTools(options: {
  appSessionId?: () => string | null;
  runOptions?: Record<string, unknown>;
  language?: string;
  deps?: DeckToolDeps;
} = {}) {
  const deps = options.deps ?? {};
  const callRemote = deps.callRemote ?? defaultCallRemote;
  const external = deps.isExternal
    ? deps.isExternal()
    : isExternalDeckConversation(options.appSessionId?.() ?? null, options.runOptions ?? null);

  const computerIdSchema = z.string().optional().describe('Target computer id or name (omit to auto-select the computer with a connected deck)');
  const deviceIdSchema = z.string().optional().describe('Device id on the target computer (default: "default")');

  const ambiguousReply = (candidates: Array<{ computerId: string; computerName: string; connected: boolean }>) => ok({
    needsComputerChoice: true,
    message: 'Decks are connected on multiple computers. Ask the user which computerId to target.',
    candidates,
  });

  const readTools = [
    tool(
      'deck_detect',
      'Inspect a computer for Stream Deck / Mirabox / OpenDeck host software, naru deck plugin version, connection status, and supported device tiers.',
      { computerId: computerIdSchema },
      async (args) => {
        try {
          const target = await resolveDeckTarget(args.computerId, deps);
          if (target.kind === 'ambiguous') return ambiguousReply(target.candidates);
          if (target.kind === 'remote') {
            const res = await callRemote(target.computer, '/api/deck/detect');
            if (!res.ok) return fail(`Remote deck_detect failed on ${target.computer.name} (HTTP ${res.status})`);
            return ok({ computerId: target.computer.id, computerName: target.computer.name, ...(res.body as object) });
          }
          return ok({ computerId: 'local', computerName: 'this computer', ...(deps.localDetect ? (deps.localDetect() as object) : detectLocalDeck()) });
        } catch (error) {
          return fail(error instanceof Error ? error.message : String(error));
        }
      },
    ),
    tool(
      'deck_config_read',
      'Read shared hub deck settings plus per-device local settings (summary mode, knobs, custom keys) and installed-app whitelist on the target computer.',
      { computerId: computerIdSchema, deviceId: deviceIdSchema },
      async (args) => {
        try {
          const target = await resolveDeckTarget(args.computerId, deps);
          if (target.kind === 'ambiguous') return ambiguousReply(target.candidates);
          const deviceId = sanitizeDeviceId(args.deviceId);
          const shared = readDeckSettings();
          if (target.kind === 'remote') {
            const [localRes, appsRes] = await Promise.all([
              callRemote(target.computer, `/api/deck/local/${encodeURIComponent(deviceId)}`),
              callRemote(target.computer, '/api/deck/apps'),
            ]);
            return ok({
              computerId: target.computer.id,
              computerName: target.computer.name,
              shared,
              local: localRes.ok ? localRes.body : null,
              installedApps: appsRes.ok ? ((appsRes.body as { apps?: unknown[] })?.apps ?? []) : [],
            });
          }
          return ok({
            computerId: 'local',
            computerName: 'this computer',
            shared,
            local: readDeckLocalSettings(deviceId),
            installedApps: deps.localApps ? deps.localApps() : listInstalledApps(),
          });
        } catch (error) {
          return fail(error instanceof Error ? error.message : String(error));
        }
      },
    ),
    tool(
      'deck_preview',
      'Render a real-hardware deck preview (using the shared plugin SVG renderer) for a chosen device model and state.',
      {
        computerId: computerIdSchema,
        device: z.enum(['mirabox-n4pro', 'elgato-mk2', 'elgato-mini', 'elgato-neo', 'elgato-xl']).optional().describe('Device model to preview'),
        state: z.enum(['idle', 'banner', 'detail']).optional().describe('Preview state: idle, finished alert (banner), or picked (detail)'),
        night: z.boolean().optional().describe('Preview dark/night side'),
      },
      async (args) => {
        try {
          const target = await resolveDeckTarget(args.computerId, deps);
          if (target.kind === 'ambiguous') return ambiguousReply(target.candidates);
          const device = normalizePreviewDevice(args.device);
          const state = normalizePreviewState(args.state);
          const lang = options.language === 'en' ? 'en' : 'ko';
          if (target.kind === 'remote') {
            const q = new URLSearchParams({ device, state, night: args.night ? '1' : '0', lang });
            const res = await callRemote(target.computer, `/api/deck/preview?${q.toString()}`);
            if (!res.ok) return fail(`Remote deck_preview failed on ${target.computer.name} (HTTP ${res.status})`);
            const body = res.body as { cols?: number; rows?: number; summaryMode?: string; keys?: string[]; strip?: string[]; infobar?: string | null; theme?: { id?: string } };
            return ok({
              computerId: target.computer.id,
              device,
              state,
              themeId: body.theme?.id ?? 'sumuk',
              cols: body.cols,
              rows: body.rows,
              summaryMode: body.summaryMode,
              keyCount: body.keys?.length ?? 0,
              hasStrip: Boolean(body.strip?.length),
              hasInfobar: Boolean(body.infobar),
            });
          }
          const look = deps.currentLook ? await deps.currentLook() : null;
          const theme = await resolveDeckTheme(look);
          const preview = renderDeckPreview(theme, { device, state, night: Boolean(args.night), lang });
          return ok({
            computerId: 'local',
            device: preview.device,
            state,
            themeId: theme.id,
            cols: preview.cols,
            rows: preview.rows,
            summaryMode: preview.summaryMode,
            keyCount: preview.keys.length,
            hasStrip: preview.strip.length > 0,
            hasInfobar: Boolean(preview.infobar),
          });
        } catch (error) {
          return fail(error instanceof Error ? error.message : String(error));
        }
      },
    ),
  ];

  // Security guard (deck-universal §7.1 #2): never expose deck write tools to external mailbox conversations.
  if (external) {
    return readTools;
  }

  const writeTools = [
    tool(
      'deck_setup',
      'Install or update the bundled naru deck plugin on the target computer (always asks user confirmation first; leaves personal Elgato profiles untouched).',
      {
        computerId: computerIdSchema,
        action: z.enum(['install-plugin', 'guide']).optional().describe('install-plugin (default) or guide'),
      },
      async (args) => {
        try {
          const target = await resolveDeckTarget(args.computerId, deps);
          if (target.kind === 'ambiguous') return ambiguousReply(target.candidates);
          if (args.action === 'guide') {
            return ok({
              computerId: target.kind === 'remote' ? target.computer.id : 'local',
              steps: [
                'Install the naru deck plugin (deck_setup with action="install-plugin").',
                'Restart Elgato Stream Deck (or OpenDeck).',
                'Drag the single "naru → naru" key onto one empty slot on your main screen.',
                'Press that key to open the full naru internal deck screen — themes sync automatically.',
              ],
            });
          }
          if (target.kind === 'remote') {
            const res = await callRemote(target.computer, '/api/deck/setup', { method: 'POST' });
            if (!res.ok) return fail(`Remote deck_setup failed on ${target.computer.name} (HTTP ${res.status})`);
            return ok({ computerId: target.computer.id, computerName: target.computer.name, ...(res.body as object) });
          }
          const result = deps.localInstall ? await deps.localInstall() : await installLocalDeckPlugin();
          return ok({ computerId: 'local', computerName: 'this computer', ...(result as object) });
        } catch (error) {
          return fail(error instanceof Error ? error.message : String(error));
        }
      },
    ),
    tool(
      'deck_config_patch',
      'Update shared deck settings (look, night mode, order, scope, notifications) and/or per-device local settings (summaryMode, pcToastOnPick, knobs). Always asks user confirmation.',
      {
        computerId: computerIdSchema,
        deviceId: deviceIdSchema,
        shared: z.object({
          style: z.enum(['theme', 'sumuk', 'plain']).optional(),
          ground: z.enum(['hanji', 'ink']).optional(),
          titleFont: z.enum(['sans', 'gungseo']).optional(),
          nightInk: z.boolean().optional(),
          idleStrip: z.enum(['landscape', 'count', 'clock']).optional(),
          scope: z.enum(['all', 'local']).optional(),
          order: z.enum(['recent', 'urgent']).optional(),
          keepSeats: z.boolean().optional(),
          seenHours: z.union([z.literal(1), z.literal(3), z.literal(24)]).optional(),
          finishBanner: z.boolean().optional(),
          noteStay: z.boolean().optional(),
          finishSummary: z.boolean().optional(),
          stripJoined: z.boolean().optional(),
        }).optional(),
        local: z.object({
          profileOverride: z.string().nullable().optional(),
          summaryMode: z.enum(['physical-strip', 'virtual-strip', 'infobar-overlay', 'full-overlay']).nullable().optional(),
          pcToastOnPick: z.boolean().optional(),
          knobs: z.array(z.enum(['screen-bright', 'volume', 'sessions', 'naru-nav', 'none'])).max(6).optional(),
        }).optional(),
      },
      async (args) => {
        try {
          const target = await resolveDeckTarget(args.computerId, deps);
          if (target.kind === 'ambiguous') return ambiguousReply(target.candidates);
          const deviceId = sanitizeDeviceId(args.deviceId);
          const shared = args.shared ? writeDeckSettings(args.shared) : readDeckSettings();
          let local: unknown = null;
          if (args.local) {
            if (target.kind === 'remote') {
              const res = await callRemote(target.computer, `/api/deck/local/${encodeURIComponent(deviceId)}`, { method: 'PUT', body: args.local });
              if (!res.ok) return fail(`Remote deck_config_patch failed on ${target.computer.name} (HTTP ${res.status})`);
              local = res.body;
            } else {
              local = writeDeckLocalSettings(deviceId, args.local);
            }
          }
          return ok({ computerId: target.kind === 'remote' ? target.computer.id : 'local', shared, local });
        } catch (error) {
          return fail(error instanceof Error ? error.message : String(error));
        }
      },
    ),
    tool(
      'deck_key_upsert',
      'Add or update a custom deck key (installed app from whitelist, window key, desktop, naru-usage, https URL, or transparent naru-prompt). Shell commands are forbidden; always asks user confirmation.',
      {
        computerId: computerIdSchema,
        deviceId: deviceIdSchema,
        key: z.object({
          id: z.string().optional(),
          screen: z.enum(['main', 'naru']).optional(),
          kind: z.enum(['app', 'window', 'desktop', 'naru-prompt', 'naru-usage', 'url']),
          label: z.string().min(1).max(32),
          target: z.string().optional().describe('Installed app id/name/path (for app), process name (for window), or https URL (for url)'),
          projectPath: z.string().optional().describe('Target project folder path (required for naru-prompt)'),
          prompt: z.string().optional().describe('Full prompt text shown verbatim on the confirmation card (required for naru-prompt)'),
          bg: z.string().optional().describe('Optional #rrggbb background override for a window key (User Shortcut Surface)'),
          icon: z.string().optional(),
        }),
      },
      async (args) => {
        try {
          const target = await resolveDeckTarget(args.computerId, deps);
          if (target.kind === 'ambiguous') return ambiguousReply(target.candidates);
          const deviceId = sanitizeDeviceId(args.deviceId);
          if (target.kind === 'remote') {
            const res = await callRemote(target.computer, `/api/deck/local/${encodeURIComponent(deviceId)}/keys`, { method: 'POST', body: args.key });
            if (!res.ok) return fail(String((res.body as { error?: string })?.error || `HTTP ${res.status}`));
            return ok({ computerId: target.computer.id, ...(res.body as object) });
          }
          const result = upsertDeckCustomKey(deviceId, args.key, deps.localApps ? deps.localApps() : listInstalledApps());
          return ok({ computerId: 'local', ...result });
        } catch (error) {
          return fail(error instanceof Error ? error.message : String(error));
        }
      },
    ),
    tool(
      'deck_key_remove',
      'Remove a custom key from a deck device. Always asks user confirmation.',
      {
        computerId: computerIdSchema,
        deviceId: deviceIdSchema,
        keyId: z.string().min(1),
      },
      async (args) => {
        try {
          const target = await resolveDeckTarget(args.computerId, deps);
          if (target.kind === 'ambiguous') return ambiguousReply(target.candidates);
          const deviceId = sanitizeDeviceId(args.deviceId);
          if (target.kind === 'remote') {
            const res = await callRemote(target.computer, `/api/deck/local/${encodeURIComponent(deviceId)}/keys/${encodeURIComponent(args.keyId)}`, { method: 'DELETE' });
            if (!res.ok) return fail(`Remote deck_key_remove failed on ${target.computer.name} (HTTP ${res.status})`);
            return ok({ computerId: target.computer.id, ...(res.body as object) });
          }
          return ok({ computerId: 'local', ...removeDeckCustomKey(deviceId, args.keyId) });
        } catch (error) {
          return fail(error instanceof Error ? error.message : String(error));
        }
      },
    ),
  ];

  return [...readTools, ...writeTools];
}
