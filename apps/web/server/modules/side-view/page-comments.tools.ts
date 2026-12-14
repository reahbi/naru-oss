import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';

import { pageCommentsDb } from './page-comments.db.js';

/**
 * naru (T3c): AI tools for reading, replying to, and resolving persistent page comments
 * left in the side-view browser for this project.
 */
export const PAGE_COMMENT_TOOL_NAMES = [
  'mcp__naru__page_comments_list',
  'mcp__naru__page_comment_reply',
  'mcp__naru__page_comment_resolve',
];

const text = (value: string, isError = false) => ({
  content: [{ type: 'text' as const, text: value }],
  ...(isError ? { isError: true } : {}),
});

export function createPageCommentTools(context: { cwd: string }) {
  return [
    tool(
      'page_comments_list',
      'List persistent side-view browser page comments for this project (optionally filtered by URL or status).',
      {
        url: z.string().optional().describe('Optional page URL to filter comments by'),
        status: z.enum(['open', 'resolved', 'all']).optional().describe('Default: open'),
      },
      async (args) => {
        const rows = pageCommentsDb.list({
          projectPath: context.cwd,
          url: args.url ?? null,
          status: args.status ?? 'open',
        });
        if (!rows.length) return text('No matching page comments.');
        return text(
          rows
            .map((r, i) => `#${i + 1} [${r.id}] (${r.status}) ${r.url_pattern}${r.selector ? ` · ${r.selector}` : ''}\n  Note: ${r.note}${r.reply ? `\n  Reply: ${r.reply}` : ''}`)
            .join('\n'),
        );
      },
    ),
    tool(
      'page_comment_reply',
      'Leave a short reply on a persistent side-view page comment by id.',
      {
        id: z.string().min(1),
        reply: z.string().min(1),
      },
      async (args) => {
        const existing = pageCommentsDb.get(args.id);
        if (!existing || existing.project_path !== context.cwd) {
          return text(`Page comment ${args.id} not found in this project.`, true);
        }
        const updated = pageCommentsDb.update(args.id, { reply: args.reply });
        return text(`Replied to ${updated?.id}.`);
      },
    ),
    tool(
      'page_comment_resolve',
      'Mark a persistent side-view page comment resolved after addressing it.',
      {
        id: z.string().min(1),
        reply: z.string().optional().describe('Optional one-line note describing what was fixed'),
      },
      async (args) => {
        const existing = pageCommentsDb.get(args.id);
        if (!existing || existing.project_path !== context.cwd) {
          return text(`Page comment ${args.id} not found in this project.`, true);
        }
        const updated = pageCommentsDb.update(args.id, {
          status: 'resolved',
          ...(args.reply ? { reply: args.reply } : {}),
        });
        return text(`Resolved page comment ${updated?.id}.`);
      },
    ),
  ];
}
