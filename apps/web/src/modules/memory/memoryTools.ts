// naru (docs/specs/memory.md §4.3): naru's memory tools as the chat sees them (every provider's
// name is normalized to mcp__naru__… on the server).
export const NARU_MEMORY_SAVE_TOOL = 'mcp__naru__memory_save';
export const NARU_MEMORY_FORGET_TOOL = 'mcp__naru__memory_forget';
export const NARU_MEMORY_READ_TOOL = 'mcp__naru__memory_read';
export const NARU_MEMORY_TOOLS: ReadonlySet<string> = new Set([NARU_MEMORY_SAVE_TOOL, NARU_MEMORY_FORGET_TOOL, NARU_MEMORY_READ_TOOL]);
