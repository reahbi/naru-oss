import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';

import { describeSubagentRun, startSubagentRun } from './cross-subagent.service.js';

/**
 * naru (docs/specs/cross-model-subagents.md): the tools a conversation hands
 * another AI work with. The work runs as a hidden sub-agent that shows as a
 * card in this conversation's agent rail, and the conversation is woken with
 * its report — no new conversation in the sidebar.
 */
export const RUN_AGENT_TOOL = 'mcp__naru__run_agent';
export const CHECK_AGENT_TOOL = 'mcp__naru__check_agent';
export const SUBAGENT_TOOL_NAMES = [RUN_AGENT_TOOL, CHECK_AGENT_TOOL];

const COMMON = [
  'Handing work to another AI (Claude, Gemini or Codex): use naru\'s run_agent. It runs as a sub-agent of this conversation — a card in its agent rail, not a new conversation — and naru wakes this conversation with the report when it ends.',
  'Do not hand such work over by running `claude -p`, `agy -p`, `gemini` or `codex exec` in the shell, by schedule_message, or by starting a new conversation: those fill the user\'s sidebar with conversations.',
  'After run_agent, do not wait, poll, sleep or schedule a check: end your turn (say what you handed over); the report arrives by itself. Use check_agent only when the user asks how it is going.',
  'Several independent pieces can go to several run_agent calls at once. Give each a complete task with the context it needs — the sub-agent cannot see this conversation.',
  'Use schedule_message or a new conversation only when the user asks for one by name (a time, or "a new conversation").',
].join(' ');

export const SUBAGENT_INSTRUCTIONS_CLAUDE = `${COMMON} For Claude models (opus, sonnet, haiku), prefer your own Agent tool; use run_agent for Gemini or Codex, or when the user names run_agent.`;
export const SUBAGENT_INSTRUCTIONS_OTHER = COMMON;

const text = (value: string, isError = false) => ({ content: [{ type: 'text' as const, text: value }], ...(isError ? { isError: true } : {}) });

export function createSubagentTools(context: {
  appSessionId: () => string | null;
  userId: number | null;
  runOptions: Record<string, unknown>;
}) {
  return [
    tool(
      'run_agent',
      'Hand a task to another AI (claude, gemini or codex) as a sub-agent of this conversation. Returns at once with its id; naru wakes this conversation with the report when it ends. The sub-agent works in the same project folder (or an isolated git worktree when worktree: true) and cannot see this conversation, so give it everything it needs.',
      {
        provider: z.enum(['claude', 'gemini', 'codex']).describe('Which AI does the work'),
        model: z.string().optional().describe('Optional model, e.g. "opus", "sonnet" for claude, or a model id; leave out for that AI\'s default'),
        effort: z.string().optional().describe('Optional reasoning effort (low, medium, high, …)'),
        role: z.string().min(1).describe('2–6 words naming the job, shown on its card (e.g. "plan review", "security check")'),
        prompt: z.string().min(1).describe('The complete task: what to do, the files or context it needs, and what to report back'),
        wake_on_complete: z.boolean().optional().describe('Default true: wake this conversation with the report when it ends'),
        worktree: z.boolean().optional().describe('When true, run in an isolated git worktree branched from HEAD (or base_branch). Note: uncommitted changes in the parent workspace are not copied into the worktree. On finish, naru auto-commits changes and removes the folder, leaving only the branch if changes were made.'),
        base_branch: z.string().optional().describe('Optional git ref/branch to branch the isolated worktree from (only used with worktree: true)'),
      },
      async (args) => {
        const result = await startSubagentRun({
          parentSessionId: context.appSessionId(),
          userId: context.userId,
          parentOptions: context.runOptions,
          provider: args.provider,
          model: args.model ?? null,
          effort: args.effort ?? null,
          role: args.role,
          prompt: args.prompt,
          wakeOnComplete: args.wake_on_complete,
          worktree: args.worktree,
          baseBranch: args.base_branch ?? null,
        });
        if (!result.ok) return text(`Not started: ${result.error}`, true);
        const run = result.run;
        const notes = [
          `Started sub-agent ${run.id} (${run.provider}${run.model ? `, ${run.model}` : ''}) on "${run.role}". It shows as a card in this conversation's agent rail.`,
        ];
        if (run.worktree_branch) {
          notes.push(`Isolated in git worktree on branch "${run.worktree_branch}".`);
          if (result.parentDirtyCount && result.parentDirtyCount > 0) {
            notes.push(`Warning: ${result.parentDirtyCount} uncommitted file(s) in the parent workspace are NOT in this worktree (branched from committed HEAD).`);
          }
        }
        notes.push(
          run.wake_parent
            ? 'naru wakes this conversation with its report when it ends. Do not wait or check on it: end your turn now unless you have other work.'
            : 'You asked not to be woken; read its report later with check_agent.',
        );
        return text(notes.join(' '));
      },
    ),
    tool(
      'check_agent',
      'Read the status or the full report of a sub-agent this conversation started with run_agent (leave agent_id out for the list).',
      {
        agent_id: z.string().optional().describe('The id run_agent returned (xa_…)'),
      },
      async (args) => {
        const sessionId = context.appSessionId();
        if (!sessionId) return text('naru could not tell which conversation this is.', true);
        return text(describeSubagentRun(sessionId, args.agent_id?.trim() || null));
      },
    ),
  ];
}
