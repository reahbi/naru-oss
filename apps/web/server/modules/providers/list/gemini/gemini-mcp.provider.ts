import os from 'node:os';
import path from 'node:path';

import { McpProvider } from '@/modules/providers/shared/mcp/mcp.provider.js';
import type { McpScope, ProviderMcpServer, UpsertProviderMcpServerInput } from '@/shared/types.js';
import {
  AppError,
  readJsonConfig,
  readObjectRecord,
  readOptionalString,
  readStringArray,
  readStringRecord,
  writeJsonConfig,
} from '@/shared/utils.js';

/**
 * naru (2026-11-22, specs/gemini-agy.md A-5): agy reads MCP servers from the
 * user's `~/.gemini/config/mcp_config.json` and from plugins only — a
 * `<workspace>/.gemini/mcp_config.json` is ignored (measured with `agy mcp
 * list`, and agy's own docs name just those two places). The project scope is
 * therefore gone instead of writing a file nothing reads. agy also speaks only
 * stdio and http, and keeps its own `disabled` flag per server, which an edit
 * from naru must not drop.
 */
export class GeminiMcpProvider extends McpProvider {
  constructor() {
    super('gemini', ['user'], ['stdio', 'http']);
  }

  private getConfigFilePath(scope: McpScope, workspacePath: string): string {
    void scope;
    void workspacePath;
    return path.join(os.homedir(), '.gemini', 'config', 'mcp_config.json');
  }

  protected async readScopedServers(scope: McpScope, workspacePath: string): Promise<Record<string, unknown>> {
    const config = await readJsonConfig(this.getConfigFilePath(scope, workspacePath));
    return readObjectRecord(config.mcpServers) ?? {};
  }

  protected async writeScopedServers(
    scope: McpScope,
    workspacePath: string,
    servers: Record<string, unknown>,
  ): Promise<void> {
    const filePath = this.getConfigFilePath(scope, workspacePath);
    const config = await readJsonConfig(filePath);
    config.mcpServers = servers;
    await writeJsonConfig(filePath, config);
  }

  protected buildServerConfig(
    input: UpsertProviderMcpServerInput,
    previousConfig?: unknown,
  ): Record<string, unknown> {
    const previous = readObjectRecord(previousConfig);
    const keptFlags = previous && typeof previous.disabled === 'boolean'
      ? { disabled: previous.disabled }
      : {};

    if (input.transport === 'stdio') {
      if (!input.command?.trim()) {
        throw new AppError('command is required for stdio MCP servers.', {
          code: 'MCP_COMMAND_REQUIRED',
          statusCode: 400,
        });
      }

      return {
        ...keptFlags,
        command: input.command,
        args: input.args ?? [],
        env: input.env ?? {},
        cwd: input.cwd,
      };
    }

    if (!input.url?.trim()) {
      throw new AppError('url is required for http/sse MCP servers.', {
        code: 'MCP_URL_REQUIRED',
        statusCode: 400,
      });
    }

    return {
      ...keptFlags,
      type: input.transport,
      url: input.url,
      headers: input.headers ?? {},
    };
  }

  protected normalizeServerConfig(
    scope: McpScope,
    name: string,
    rawConfig: unknown,
  ): ProviderMcpServer | null {
    if (!rawConfig || typeof rawConfig !== 'object') {
      return null;
    }

    const config = rawConfig as Record<string, unknown>;
    if (typeof config.command === 'string') {
      return {
        provider: 'gemini',
        name,
        scope,
        transport: 'stdio',
        command: config.command,
        args: readStringArray(config.args),
        env: readStringRecord(config.env),
        cwd: readOptionalString(config.cwd),
      };
    }

    if (typeof config.url === 'string') {
      const transport = readOptionalString(config.type) === 'sse' ? 'sse' : 'http';
      return {
        provider: 'gemini',
        name,
        scope,
        transport,
        url: config.url,
        headers: readStringRecord(config.headers),
      };
    }

    return null;
  }
}
