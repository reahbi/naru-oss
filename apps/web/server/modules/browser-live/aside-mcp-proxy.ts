/**
 * naru (Aside MCP gate): thin stdio JSON-RPC proxy around `aside mcp` for
 * Codex and Gemini turns.
 *
 * Claude pauses Aside tool calls via its SDK `PreToolUse` hook while a person
 * is actively holding one of the conversation's Aside tabs. Codex and Gemini
 * do not expose an in-process PreToolUse hook for MCP tools without mutating
 * user config files, so naru wraps `aside mcp` with this transparent proxy:
 *
 *   - Every non-`tools/call` message (`initialize`, `tools/list`, notifications)
 *     passes straight through untouched.
 *   - On `tools/call`, the proxy notifies `/api/naru-mcp/aside/before` and waits
 *     for it to return (which blocks while the user holds the tab) before
 *     forwarding the request to `aside mcp`.
 *   - When `aside mcp` replies, the proxy notifies `/api/naru-mcp/aside/after`
 *     and forwards the exact response line back to the AI.
 *   - Any bridge/network error is swallowed so the side-view gate can never
 *     break an Aside tool call.
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

export type AsideGateBridge = {
  url: string;
  token: string;
  fetch?: typeof fetch;
};

function appRootDir(): string {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const serverRoot = path.resolve(moduleDir, '..', '..');
  const parent = path.dirname(serverRoot);
  return path.basename(parent) === 'dist-server' ? path.dirname(parent) : parent;
}

/**
 * Resolves how to spawn this proxy on the current install (built JS in
 * `dist-server`, or TS via `tsx` in a checkout), matching `resolveAgySendFileCommand`.
 */
export function resolveAsideMcpProxyCommand(
  options: { execPath?: string; existsSync?: typeof fs.existsSync } = {},
): { command: string; args: string[] } | null {
  const existsSync = options.existsSync ?? fs.existsSync;
  const execPath = options.execPath ?? process.execPath;
  const root = appRootDir();

  const built = path.join(root, 'dist-server', 'server', 'modules', 'browser-live', 'aside-mcp-proxy.js');
  if (existsSync(built)) {
    return { command: execPath, args: [built] };
  }

  const source = path.join(root, 'server', 'modules', 'browser-live', 'aside-mcp-proxy.ts');
  const tsxCli = path.join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const tsconfig = path.join(root, 'server', 'tsconfig.json');
  if (existsSync(source) && existsSync(tsxCli)) {
    return { command: execPath, args: [tsxCli, '--tsconfig', tsconfig, source] };
  }

  return null;
}

export function readAsideGateBridge(env: NodeJS.ProcessEnv = process.env): AsideGateBridge | null {
  const url = env.NARU_MCP_URL?.trim();
  const token = env.NARU_MCP_TOKEN?.trim();
  return url && token ? { url: url.replace(/\/+$/, ''), token } : null;
}

export function canonicalAsideToolName(rawName: unknown): string {
  const name = typeof rawName === 'string' ? rawName.trim() : '';
  if (!name) return '';
  return name.startsWith('mcp__aside__') ? name : `mcp__aside__${name}`;
}

async function notifyGate(bridge: AsideGateBridge | null, endpoint: string, body: unknown): Promise<void> {
  if (!bridge) return;
  try {
    await (bridge.fetch ?? fetch)(`${bridge.url}${endpoint}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${bridge.token}` },
      body: JSON.stringify(body),
    });
  } catch {
    // Side-view tracking must never block or fail a real Aside call.
  }
}

export function createAsideProxyHandlers(options: {
  bridge: AsideGateBridge | null;
  sendToChild: (line: string) => void;
  sendToParent: (line: string) => void;
  makeToolUseId?: () => string;
}) {
  const inFlight = new Map<string, string>();
  const makeId = options.makeToolUseId ?? (() => `aside-gate-${crypto.randomUUID()}`);

  const handleParentLine = async (line: string): Promise<void> => {
    if (!line.trim()) return;
    let parsed: Record<string, unknown> | null = null;
    try {
      const candidate = JSON.parse(line);
      if (candidate && typeof candidate === 'object') parsed = candidate as Record<string, unknown>;
    } catch {
      options.sendToChild(line);
      return;
    }

    if (parsed && parsed.method === 'tools/call' && parsed.id !== undefined && parsed.id !== null) {
      const params = (parsed.params && typeof parsed.params === 'object')
        ? parsed.params as Record<string, unknown>
        : {};
      const toolName = canonicalAsideToolName(params.name);
      if (toolName) {
        const toolUseId = makeId();
        inFlight.set(String(parsed.id), toolUseId);
        await notifyGate(options.bridge, '/aside/before', {
          toolUseId,
          toolName,
          arguments: params.arguments ?? {},
        });
      }
    }

    options.sendToChild(line);
  };

  const handleChildLine = async (line: string): Promise<void> => {
    if (!line.trim()) return;
    try {
      const parsed = JSON.parse(line) as Record<string, unknown> | null;
      if (parsed && typeof parsed === 'object' && parsed.id !== undefined && parsed.id !== null && !parsed.method) {
        const key = String(parsed.id);
        const toolUseId = inFlight.get(key);
        if (toolUseId) {
          inFlight.delete(key);
          const response = parsed.error ? { isError: true, error: parsed.error } : parsed.result;
          await notifyGate(options.bridge, '/aside/after', { toolUseId, response });
        }
      }
    } catch {
      // Forward non-JSON or unexpected lines verbatim.
    }

    options.sendToParent(line);
  };

  return { handleParentLine, handleChildLine };
}

function startProxyCli(): void {
  const asideBin = (process.env.NARU_ASIDE_BIN || '').trim();
  if (!asideBin) {
    process.stderr.write('[aside-mcp-proxy] NARU_ASIDE_BIN is not set.\n');
    process.exit(1);
  }
  let asideArgs: string[] = ['mcp'];
  if (process.env.NARU_ASIDE_ARGS) {
    try {
      const parsed = JSON.parse(process.env.NARU_ASIDE_ARGS);
      if (Array.isArray(parsed)) asideArgs = parsed.map(String);
    } catch {
      // Keep default ['mcp'].
    }
  }

  const child = spawn(asideBin, asideArgs, {
    stdio: ['pipe', 'pipe', 'inherit'],
    windowsHide: true,
    env: process.env,
  });

  const bridge = readAsideGateBridge(process.env);
  const { handleParentLine, handleChildLine } = createAsideProxyHandlers({
    bridge,
    sendToChild: (line) => {
      if (!child.killed && child.stdin.writable) {
        child.stdin.write(`${line}\n`);
      }
    },
    sendToParent: (line) => {
      process.stdout.write(`${line}\n`);
    },
  });

  // Preserve message ordering across async waits from stdin and stdout.
  let parentChain = Promise.resolve();
  const parentReader = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  parentReader.on('line', (line) => {
    parentChain = parentChain.then(() => handleParentLine(line)).catch(() => {});
  });
  parentReader.on('close', () => {
    void parentChain.finally(() => {
      try { child.stdin.end(); } catch { /* ignore */ }
    });
  });

  let childChain = Promise.resolve();
  const childReader = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  childReader.on('line', (line) => {
    childChain = childChain.then(() => handleChildLine(line)).catch(() => {});
  });

  child.on('error', (error) => {
    process.stderr.write(`[aside-mcp-proxy] Failed to launch Aside MCP: ${error.message}\n`);
    process.exit(1);
  });
  child.on('exit', (code) => {
    void childChain.finally(() => {
      process.exit(typeof code === 'number' ? code : 0);
    });
  });

  const shutdown = () => {
    try { child.kill(); } catch { /* ignore */ }
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

const isDirectEntry = Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectEntry) {
  startProxyCli();
}
