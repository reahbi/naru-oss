import fs from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { readObjectRecord } from '@/shared/utils.js';

/**
 * naru (2026-11-22, specs/gemini-agy.md D-2): gives a Gemini session the same
 * "here is your file" card Claude has — naru's stdio MCP server (`naru`), which
 * a Gemini run receives as one of its conversation's MCP servers (step C; it
 * used to be an entry naru kept in agy's own config).
 */
export const AGY_MCP_SERVER_NAME = 'naru';

export type EnsureAgyMcpDependencies = {
  homedir?: () => string;
  /** The node binary that runs this server; the registered command uses the same one. */
  execPath?: string;
  existsSync?: typeof fs.existsSync;
};

function appRootDir(): string {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const serverRoot = path.resolve(moduleDir, '..', '..', '..', '..');
  const parent = path.dirname(serverRoot);
  return path.basename(parent) === 'dist-server' ? path.dirname(parent) : parent;
}

/**
 * How to start naru's MCP server on this install: the built file when there is
 * one, otherwise the TypeScript source through tsx (which is how the naru
 * server itself runs from a checkout). Null when neither is available.
 */
export function resolveAgySendFileCommand(
  dependencies: EnsureAgyMcpDependencies = {},
): { command: string; args: string[] } | null {
  const existsSync = dependencies.existsSync ?? fs.existsSync;
  const execPath = dependencies.execPath ?? process.execPath;
  const root = appRootDir();

  const built = path.join(root, 'dist-server', 'server', 'modules', 'send-file', 'send-file-mcp.js');
  if (existsSync(built)) {
    return { command: execPath, args: [built] };
  }

  const source = path.join(root, 'server', 'modules', 'send-file', 'send-file-mcp.ts');
  const tsxCli = path.join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const tsconfig = path.join(root, 'server', 'tsconfig.json');
  if (existsSync(source) && existsSync(tsxCli)) {
    return { command: execPath, args: [tsxCli, '--tsconfig', tsconfig, source] };
  }

  return null;
}

/** Where naru notes the agy MCP entries it added itself, so they can be told from the user's and removed. */
export function agyManagedEntriesFile(home: string = os.homedir()): string {
  return path.join(home, '.naru', 'agy-mcp-managed.json');
}

/**
 * naru (native-commands.md step C, 2026-12-01): Gemini runs through agy's ACP
 * server now, and naru hands each conversation its MCP servers itself (the way
 * Zed and T3 Code do) — agy's own config is the user's again. This removes what
 * naru put there: the `naru` entry pointing at naru's send-file server, and an
 * `aside` entry naru noted it added (unchanged since). The user's own entries
 * stay. Returns the names removed.
 */
export async function removeNaruAgyMcpEntries(dependencies: EnsureAgyMcpDependencies = {}): Promise<string[]> {
  const home = (dependencies.homedir ?? os.homedir)();
  const existsSync = dependencies.existsSync ?? fs.existsSync;
  const configPath = path.join(home, '.gemini', 'config', 'mcp_config.json');
  if (!existsSync(configPath)) return [];
  let config: Record<string, unknown>;
  try {
    config = readObjectRecord(JSON.parse(await readFile(configPath, 'utf8'))) ?? {};
  } catch {
    return [];
  }
  const servers = readObjectRecord(config.mcpServers) ?? {};
  const removed: string[] = [];
  const naru = readObjectRecord(servers[AGY_MCP_SERVER_NAME]);
  const naruArgs = Array.isArray(naru?.args) ? naru.args.map(String) : [];
  if (naru && naruArgs.some((arg) => /[\\/]send-file[\\/]send-file-mcp\.(ts|js)$/.test(arg))) {
    delete servers[AGY_MCP_SERVER_NAME];
    removed.push(AGY_MCP_SERVER_NAME);
  }
  const managedPath = agyManagedEntriesFile(home);
  let managed: Record<string, unknown> | null = null;
  try {
    managed = readObjectRecord(JSON.parse(await readFile(managedPath, 'utf8')));
  } catch {
    managed = null;
  }
  const asideNoted = readObjectRecord(managed?.aside);
  const aside = readObjectRecord(servers.aside);
  if (asideNoted && aside && aside.command === asideNoted.command) {
    delete servers.aside;
    removed.push('aside');
  }
  if (removed.length) {
    config.mcpServers = servers;
    await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  }
  if (managed) await rm(managedPath, { force: true });
  return removed;
}
