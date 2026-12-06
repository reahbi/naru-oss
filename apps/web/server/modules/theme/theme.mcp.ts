/**
 * naru (docs/specs/theming.md §3.6): the board chat's theme tools for a model that
 * is not Claude. agy (Gemini) speaks MCP over stdio and runs naru's small MCP
 * server in the conversation's own folder (send-file-mcp.ts); in a theme draft's
 * folder that server also hands out the same theme tools Claude gets in-process,
 * described as JSON schema.
 */
import { z } from 'zod';

import { themeDraftForCwd } from './theme.chat.js';
import { createThemeTools } from './theme.tools.js';

type Handler = (args: Record<string, unknown>, extra: unknown) => Promise<{ content: unknown[]; isError?: boolean }>;
export type McpTool = { name: string; description: string; inputSchema: Record<string, unknown>; handler: Handler };

/** The theme tools for a stdio MCP server running in `cwd`, or none outside a draft folder. */
export function themeMcpTools(cwd: string): McpTool[] {
  if (!themeDraftForCwd(cwd)) return [];
  return (createThemeTools({ cwd, userId: null }) as unknown as { name: string; description: string; inputSchema: Record<string, z.ZodType>; handler: Handler }[]).map((tool) => {
    const schema = z.toJSONSchema(z.object(tool.inputSchema)) as Record<string, unknown>;
    delete schema.$schema;
    return { name: tool.name, description: tool.description, inputSchema: schema, handler: tool.handler };
  });
}
