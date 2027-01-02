import crypto from 'node:crypto';

import { z } from 'zod';

import type { ProviderPermissionDecision, ProviderRuntimeWriter } from '@/shared/types.js';
import { createNormalizedMessage } from '@/shared/utils.js';

import type { NaruTool } from './naru-kit.tools.js';

/**
 * naru-kit (docs/specs/naru-turn.md §5 · §6): the server side of the naru-mcp
 * bridge. A Codex or Gemini run gets a token for its own tools; the bridge
 * (a stdio MCP server the AI starts) forwards `tools/list` and `tools/call`
 * here with that token, and the call runs the very handler Claude's in-process
 * server runs.
 *
 * Tools that are not auto-allowed (naru Chrome, opening or adding a computer)
 * ask the user first in a mode that asks — the same approval card Claude shows —
 * because Codex is told to approve naru's tools itself and agy approves
 * everything in naru's default mode.
 */

/** How long a token outlives its run: a held process can still finish a call. */
export const TOKEN_GRACE_MS = 30_000;
/** An approval nobody answers is refused after this long (the bridge's own time limit is longer). */
export const APPROVAL_TIMEOUT_MS = 10 * 60_000;

export type KitRun = {
  provider: string;
  appSessionId: string;
  tools: NaruTool[];
  autoAllowNames: string[];
  /** Full `mcp__naru__…` names that MUST ask the user even in bypassPermissions / skipPermissions. */
  alwaysAskNames?: string[];
  /** Optional per-call auto-allow resolver (used by naru_tool gateway so safe actions auto-allow while browser/device writes ask in default mode). */
  isAutoAllowedCall?: (toolName: string, input: unknown) => boolean;
  /** The run's writer: approval cards go out on the run's own stream. */
  writer: ProviderRuntimeWriter;
  /** The run's permission mode; `bypassPermissions` (or the global skip switch) never asks. */
  permissionMode: string;
  skipPermissions: boolean;
  /** Working directory of the conversation (for side-view Aside tab classification). */
  cwd?: string | null;
  /** Whether this run's naru Chrome work already opened the side view (Claude's hooks keep the same per turn). */
  sideViewTurn?: { announced: boolean };
  /** Whether this run's Aside work already opened the side view (Claude's hooks keep the same per turn). */
  asideTurn?: { announced: boolean };
};

type Pending = {
  appSessionId: string;
  toolName: string;
  input: unknown;
  receivedAt: Date;
  resolve: (decision: ProviderPermissionDecision | null) => void;
};

type ToolResult = { content: Array<Record<string, unknown>>; isError?: boolean };

const fail = (text: string): ToolResult => ({ content: [{ type: 'text', text }], isError: true });

export function createKitBridge(options: { now?: () => number; graceMs?: number; approvalTimeoutMs?: number } = {}) {
  const runs = new Map<string, KitRun>();
  const retainedTokens = new Set<string>();
  const closeTimers = new Map<string, NodeJS.Timeout>();
  const pending = new Map<string, Pending>();
  const graceMs = options.graceMs ?? TOKEN_GRACE_MS;
  const approvalTimeoutMs = options.approvalTimeoutMs ?? APPROVAL_TIMEOUT_MS;

  const fullName = (tool: NaruTool) => `mcp__naru__${tool.name}`;

  /** Asks the user through the run's stream, as Claude's canUseTool does; null when unanswered. */
  const ask = (run: KitRun, tool: NaruTool, input: unknown): Promise<ProviderPermissionDecision | null> => {
    const requestId = crypto.randomUUID();
    const toolName = fullName(tool);
    const send = (message: Record<string, unknown>) => {
      try {
        run.writer.send(createNormalizedMessage({ ...message, sessionId: run.appSessionId, provider: run.provider } as never));
      } catch (error) {
        console.warn('[naru-kit] Could not send an approval message:', (error as Error)?.message || error);
      }
    };
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (!pending.delete(requestId)) return;
        send({ kind: 'permission_cancelled', requestId, reason: 'timeout' });
        resolve(null);
      }, approvalTimeoutMs);
      timer.unref?.();
      pending.set(requestId, {
        appSessionId: run.appSessionId,
        toolName,
        input,
        receivedAt: new Date(),
        resolve: (decision) => {
          clearTimeout(timer);
          pending.delete(requestId);
          if (decision) send({ kind: 'permission_resolved', requestId });
          resolve(decision);
        },
      });
      send({ kind: 'permission_request', requestId, toolName, input });
    });
  };

  return {
    /** A run starts: its tools, behind a fresh token. */
    open(run: KitRun): string {
      const token = crypto.randomBytes(32).toString('hex');
      runs.set(token, run);
      return token;
    },

    /** Keeps a token alive across turns while a held app-server process reuses its MCP children. */
    retain(token: string): void {
      retainedTokens.add(token);
      const timer = closeTimers.get(token);
      if (timer) {
        clearTimeout(timer);
        closeTimers.delete(token);
      }
    },

    /** Updates a retained token to serve the next turn's tools, writer, and permission mode. */
    rebind(token: string, nextRun: KitRun): boolean {
      if (!runs.has(token)) return false;
      runs.set(token, nextRun);
      return true;
    },

    /** Releases a retained token once its held process exits. */
    release(token: string): void {
      retainedTokens.delete(token);
      this.close(token);
    },

    /** The run ended: the token lives a little longer, then goes; its open approvals are cancelled. */
    close(token: string): void {
      if (retainedTokens.has(token)) return;
      const existing = closeTimers.get(token);
      if (existing) clearTimeout(existing);
      const timer = setTimeout(() => {
        closeTimers.delete(token);
        if (retainedTokens.has(token)) return;
        const run = runs.get(token);
        runs.delete(token);
        if (!run) return;
        // A later run of the same conversation keeps its own approvals.
        if ([...runs.values()].some((other) => other.appSessionId === run.appSessionId)) return;
        for (const entry of [...pending.values()]) {
          if (entry.appSessionId === run.appSessionId) entry.resolve(null);
        }
      }, graceMs);
      timer.unref?.();
      closeTimers.set(token, timer);
    },

    /** Constant-time token lookup. */
    find(token: string): KitRun | null {
      const given = Buffer.from(token);
      for (const [known, run] of runs) {
        const expected = Buffer.from(known);
        if (expected.length === given.length && crypto.timingSafeEqual(expected, given)) return run;
      }
      return null;
    },

    list(run: KitRun) {
      return run.tools.map((tool) => {
        const schema = z.toJSONSchema(z.object(tool.inputSchema ?? {})) as Record<string, unknown>;
        delete schema.$schema;
        return { name: tool.name, description: tool.description, inputSchema: schema };
      });
    },

    async call(run: KitRun, name: string, args: unknown): Promise<ToolResult> {
      const tool = run.tools.find((candidate) => candidate.name === name);
      if (!tool) return fail(`Unknown naru tool: ${name}`);
      const parsed = z.object(tool.inputSchema ?? {}).safeParse(args ?? {});
      if (!parsed.success) return fail(`Invalid arguments for ${name}: ${parsed.error.message}`);
      const alwaysAsk = Boolean(run.alwaysAskNames?.includes(fullName(tool)));
      const bypass = !alwaysAsk && (run.skipPermissions || run.permissionMode === 'bypassPermissions');
      const autoAllowed = run.isAutoAllowedCall
        ? run.isAutoAllowedCall(fullName(tool), parsed.data)
        : run.autoAllowNames.includes(fullName(tool));
      if (alwaysAsk || (!bypass && !autoAllowed)) {
        const decision = await ask(run, tool, parsed.data);
        if (!decision) return fail('The user did not answer the approval request; not done.');
        if (!decision.allow) return fail(decision.message || 'The user declined this action.');
      }
      // naru Chrome: wait while a person holds this conversation's tab, and let the side view
      // follow the page — what Claude's hooks do around the same call (side-view.md §5.2).
      const chrome = tool.name.startsWith('browser_');
      const sideView = chrome ? await import('@/modules/side-view/index.js').catch(() => null) : null;
      if (sideView) {
        await sideView.beforeChromeCall(run.appSessionId).catch((error: unknown) => console.warn('[naru-kit] side view before call:', (error as Error)?.message || error));
      }
      let failed = false;
      try {
        const result = await tool.handler(parsed.data, {}) as ToolResult;
        failed = Boolean(result?.isError);
        return result;
      } catch (error) {
        failed = true;
        return fail(`${name} failed: ${(error as Error)?.message || error}`);
      } finally {
        if (sideView) {
          try {
            run.sideViewTurn ??= { announced: false };
            sideView.afterChromeCall(run.appSessionId, fullName(tool), parsed.data, run.sideViewTurn, { failed });
          } catch (error) {
            console.warn('[naru-kit] side view after call:', (error as Error)?.message || error);
          }
        }
      }
    },

    async asideBefore(run: KitRun, input: { toolUseId: string; toolName: string; arguments?: unknown }): Promise<{ ok: boolean }> {
      if (!input.toolUseId || !input.toolName) return { ok: false };
      try {
        const sideView = await import('@/modules/side-view/index.js');
        run.asideTurn ??= { announced: false };
        await sideView.beforeAsideCall(run.appSessionId, input.toolUseId, input.toolName, input.arguments, run.cwd ?? null, run.asideTurn);
        return { ok: true };
      } catch (error) {
        console.warn('[naru-kit] aside before gate failed:', (error as Error)?.message || error);
        return { ok: false };
      }
    },

    async asideAfter(_run: KitRun, input: { toolUseId: string; response?: unknown }): Promise<{ ok: boolean }> {
      if (!input.toolUseId) return { ok: false };
      try {
        const sideView = await import('@/modules/side-view/index.js');
        await sideView.afterAsideCall(input.toolUseId, input.response);
        return { ok: true };
      } catch (error) {
        console.warn('[naru-kit] aside after gate failed:', (error as Error)?.message || error);
        return { ok: false };
      }
    },

    /** The approval gateway the providers service consults with the runtimes' own. */
    permissions: {
      resolve(requestId: string, decision: ProviderPermissionDecision): void {
        pending.get(requestId)?.resolve(decision);
      },
      listPending(sessionId: string): unknown[] {
        return [...pending.entries()]
          .filter(([, entry]) => entry.appSessionId === sessionId)
          .map(([requestId, entry]) => ({ requestId, toolName: entry.toolName, input: entry.input, sessionId, receivedAt: entry.receivedAt }));
      },
      listSessions(): string[] {
        return [...new Set([...pending.values()].map((entry) => entry.appSessionId).filter((id): id is string => Boolean(id)))];
      },
    },
  };
}

export const naruKitBridge = createKitBridge();
