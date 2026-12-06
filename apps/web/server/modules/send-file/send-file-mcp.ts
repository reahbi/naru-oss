/**
 * naru (2026-11-22, specs/gemini-agy.md D-2): the "send a file to the user"
 * tool, for a CLI that is not Claude.
 *
 * Claude gets this tool in-process from naru's SDK MCP server, which is why a
 * Gemini session had no way to hand the user a file at all. agy speaks MCP over
 * stdio, so naru registers this tiny server in agy's own config and the same
 * `shareFile` rules apply — the deny list, the credential folders, the 100 MB
 * cap and the copy into naru's asset store. Nothing here talks to the naru
 * server: it only needs the file and the asset folder, and the chat picks the
 * card up from the tool result.
 *
 * One JSON-RPC message per line, as the MCP stdio transport specifies.
 *
 * naru-kit (provider-parity 단계 3): it is also the naru-mcp bridge. When the
 * naru run that started the AI gave it `NARU_MCP_URL` and `NARU_MCP_TOKEN`
 * (Codex: per-run `env_vars`; agy: inherited from the process naru spawned),
 * `tools/list` and `tools/call` go to naru's server, which answers with all of
 * naru's tools for that conversation. Without them (agy run from a terminal) it
 * stays the one local send_file tool.
 */
import { SEND_FILE_TOOL, SendFileError, shareFile } from './send-file.service.js';

/**
 * naru (theming §3.6): in a theme draft's folder, the board's theme tools too (loaded on use).
 * Straight from the theme module's file, not its index: the index also loads the hub module,
 * which this small stdio process (run by agy) must not start.
 */
// oxlint-disable-next-line boundaries/dependencies
type ThemeTools = Awaited<ReturnType<typeof import('../theme/theme.mcp.js')['themeMcpTools']>>;
let themeTools: Promise<ThemeTools> | null = null;
const themeToolsFor = (cwd: string | null | undefined): Promise<ThemeTools> => {
  if (!cwd || !/[\\/]\.drafts[\\/]d[0-9a-f]{10}$/.test(cwd)) return Promise.resolve([]);
  // oxlint-disable-next-line boundaries/dependencies
  themeTools ??= import('../theme/theme.mcp.js').then((m) => m.themeMcpTools(cwd)).catch(() => []);
  return themeTools;
};

type JsonRpcRequest = {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
};

const SERVER_NAME = 'naru';
const SERVER_VERSION = '1.0.0';
const DEFAULT_PROTOCOL_VERSION = '2024-11-05';

/** The one tool, described the same way Claude's in-process copy is. */
export const SEND_FILE_MCP_TOOL = {
  name: 'send_file',
  description:
    'Send a file to the user. It shows in the chat as a card they can preview or download '
    + '(phone and other computers too). Max 100 MB.',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Absolute path, or relative to the working folder' },
      caption: { type: 'string', description: 'One short line about the file' },
    },
    required: ['path'],
  },
} as const;

export type BridgeTarget = { url: string; token: string; fetch?: typeof fetch };

/** The naru server's answer for this run's tools, or null when it cannot be reached (then the local tool stands). */
async function askBridge(bridge: BridgeTarget, path: string, body: unknown): Promise<Record<string, unknown> | null> {
  try {
    const response = await (bridge.fetch ?? fetch)(`${bridge.url}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${bridge.token}` },
      body: JSON.stringify(body ?? {}),
    });
    if (!response.ok) return null;
    return await response.json() as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Reads the bridge settings the run put in this process's environment. */
export function readBridgeTarget(env: NodeJS.ProcessEnv = process.env): BridgeTarget | null {
  const url = env.NARU_MCP_URL?.trim();
  const token = env.NARU_MCP_TOKEN?.trim();
  return url && token ? { url: url.replace(/\/+$/, ''), token } : null;
}

/** Builds the reply for one request, or null for a notification (which gets none). */
export async function handleSendFileMcpMessage(
  request: JsonRpcRequest,
  context: { cwd: string | null | undefined; bridge?: BridgeTarget | null },
): Promise<Record<string, unknown> | null> {
  const { method, id } = request;
  if (id === undefined || id === null) {
    return null;
  }

  const reply = (result: Record<string, unknown>) => ({ jsonrpc: '2.0', id, result });

  if (method === 'initialize') {
    const requested = request.params?.protocolVersion;
    return reply({
      protocolVersion: typeof requested === 'string' && requested ? requested : DEFAULT_PROTOCOL_VERSION,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
    });
  }

  if (method === 'ping') {
    return reply({});
  }

  if (method === 'tools/list') {
    // A run of naru's: the run's whole kit (theme tools included in a theme draft's folder).
    if (context.bridge) {
      const listed = await askBridge(context.bridge, '/tools/list', {});
      if (Array.isArray(listed?.tools)) return reply({ tools: listed.tools });
    }
    const theme = await themeToolsFor(context.cwd);
    return reply({ tools: [SEND_FILE_MCP_TOOL, ...theme.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))] });
  }

  if (method === 'tools/call') {
    const name = typeof request.params?.name === 'string' ? request.params.name : '';
    if (context.bridge) {
      const result = await askBridge(context.bridge, '/tools/call', { name, arguments: request.params?.arguments ?? {} });
      if (result && Array.isArray(result.content)) return reply(result);
      if (name !== SEND_FILE_MCP_TOOL.name) {
        return reply({ content: [{ type: 'text', text: 'naru could not run this tool (the naru server did not answer). Tell the user.' }], isError: true });
      }
    }
    const themeTool = (await themeToolsFor(context.cwd)).find((tool) => tool.name === name);
    if (themeTool) {
      try {
        const result = await themeTool.handler((request.params?.arguments ?? {}) as Record<string, unknown>, {});
        return reply(result as Record<string, unknown>);
      } catch (error) {
        return reply({ content: [{ type: 'text', text: `Theme tool failed: ${(error as Error)?.message || String(error)}` }], isError: true });
      }
    }
    if (name !== SEND_FILE_MCP_TOOL.name) {
      return { jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool: ${name}` } };
    }
    const args = (request.params?.arguments ?? {}) as { path?: unknown; caption?: unknown };
    try {
      const shared = await shareFile(
        {
          path: String(args.path ?? ''),
          caption: typeof args.caption === 'string' ? args.caption : null,
        },
        { cwd: context.cwd },
      );
      return reply({ content: [{ type: 'text', text: JSON.stringify(shared) }] });
    } catch (error) {
      const message = error instanceof SendFileError
        ? error.message
        : `Could not send the file: ${(error as Error)?.message || String(error)}`;
      return reply({ content: [{ type: 'text', text: message }], isError: true });
    }
  }

  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown method: ${method}` } };
}

/** Reads one JSON-RPC message per line from stdin and answers on stdout. */
function serve(): void {
  let buffer = '';
  // A call still copying a file must not be cut off when stdin closes.
  let inFlight = 0;
  let inputEnded = false;
  const exitWhenIdle = () => {
    if (inputEnded && inFlight === 0) {
      process.exit(0);
    }
  };
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk: string) => {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) {
        continue;
      }
      let request: JsonRpcRequest;
      try {
        request = JSON.parse(trimmed) as JsonRpcRequest;
      } catch {
        continue;
      }
      inFlight += 1;
      void handleSendFileMcpMessage(request, { cwd: process.cwd(), bridge: readBridgeTarget() })
        .then((response) => {
          if (response) {
            process.stdout.write(`${JSON.stringify(response)}\n`);
          }
        })
        .catch(() => {
          // A failure here must never take the server down mid-conversation.
        })
        .finally(() => {
          inFlight -= 1;
          exitWhenIdle();
        });
    }
  });
  process.stdin.on('end', () => { inputEnded = true; exitWhenIdle(); });
}

// Only when run as its own process (agy spawns it), never when imported by tests.
if (process.argv[1] && /send-file-mcp\.(ts|js)$/.test(process.argv[1])) {
  serve();
}

export const SEND_FILE_MCP_SERVER_NAME = SERVER_NAME;
export const SEND_FILE_MCP_TOOL_NAME = `${SEND_FILE_TOOL}`;
