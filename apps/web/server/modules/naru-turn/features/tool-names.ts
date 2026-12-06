/**
 * One way to name an MCP tool across runtimes: Claude and Codex report
 * `mcp__<server>__<tool>`, agy reports `<server>/<tool>` (naru-turn §1.2).
 */
export function canonicalToolName(name: unknown): string {
  const text = typeof name === 'string' ? name : '';
  const agy = /^([\w-]+)\/([\w-]+)$/.exec(text);
  return agy ? `mcp__${agy[1]}__${agy[2]}` : text;
}
