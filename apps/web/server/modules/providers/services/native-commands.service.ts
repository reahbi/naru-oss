import { resolveClaudeCodeExecutablePath } from '@/shared/claude-cli-path.js';
import type { LLMProvider } from '@/shared/types.js';

/**
 * naru (docs/specs/native-commands.md step A): each AI's own `/` commands, as
 * the `/` menu lists them for a conversation with that AI. Picking one puts it
 * in the composer and it is sent as the message, so the AI handles it itself.
 *
 * Only commands that work the way naru runs the AI are listed: Claude through
 * its SDK (which names them itself), Gemini through agy's ACP server (which
 * names them itself, step C), Codex through its app-server (step B, run by naru's Codex runtime).
 */
export type NativeCommand = { name: string; description: string; argumentHint?: string };

/** Claude commands that only change the terminal screen; meaningless in naru. */
const CLAUDE_SCREEN_ONLY = new Set([
  'color', 'focus', 'heapdump', '__remote-workflow', 'workflow-launch-exec', 'extra-usage', 'agents',
]);

/**
 * Gemini's commands, as agy names them (step C, 2026-12-01). agy's ACP server
 * lists the commands the model runs (`available_commands_update`: `/goal`
 * `/compact` `/schedule` `/plan` `/browser` … and skills); naru keeps the latest
 * list it saw. Until a Gemini run has, these are the ones measured on agy 1.5.20.
 */
export const GEMINI_ACP_FALLBACK_COMMANDS: NativeCommand[] = [
  { name: '/goal', description: 'Run until the specified goal is completely finished.' },
  { name: '/compact', description: 'Compact the conversation now (summarize history to free up the context window).' },
  { name: '/schedule', description: 'Run an instruction on a recurring schedule or as a one-time timer.' },
  { name: '/plan', description: 'Plan carefully before executing a task.' },
  { name: '/browser', description: 'Invoke a browser agent for web tasks.' },
];

/**
 * agy's information commands with agy's own `/help` wording. Through ACP they
 * are plain text, so naru asks agy for them in print mode (no model call).
 */
export const GEMINI_INFO_COMMANDS: NativeCommand[] = [
  { name: '/usage', description: 'View model quota usage' },
  { name: '/model', description: 'Show the current model' },
  { name: '/effort', description: 'Show the reasoning effort' },
  { name: '/credits', description: 'Show remaining G1 credits and purchase link' },
  { name: '/skills', description: 'List available skills' },
  { name: '/agents', description: 'List available custom agents' },
  { name: '/permissions', description: 'Show tool permissions' },
  { name: '/hooks', description: 'Show hook configurations for tool events' },
  { name: '/changelog', description: 'Show release notes and changes' },
];

/** `/schedule` is naru's schedule here (agy's own ends with the run). */
const SCHEDULE_NOTE = ' (kept by naru, survives restarts)';

let geminiAcpCommands: NativeCommand[] | null = null;

/** The commands agy's ACP server listed on its latest run. */
export function rememberGeminiAcpCommands(commands: Array<{ name?: unknown; description?: unknown; input?: { hint?: unknown } | null }>): void {
  const listed = commands
    .filter((command) => typeof command?.name === 'string' && command.name)
    .map((command) => ({
      name: `/${String(command.name)}`,
      description: typeof command.description === 'string' ? command.description.trim() : '',
      ...(typeof command.input?.hint === 'string' && command.input.hint ? { argumentHint: command.input.hint } : {}),
    }));
  if (listed.length) geminiAcpCommands = listed;
}

export function geminiNativeCommands(): NativeCommand[] {
  const fromAgy = (geminiAcpCommands ?? GEMINI_ACP_FALLBACK_COMMANDS)
    .map((command) => (command.name === '/schedule' ? { ...command, description: `${command.description}${SCHEDULE_NOTE}` } : command));
  const names = new Set(fromAgy.map((command) => command.name));
  return [...fromAgy, ...GEMINI_INFO_COMMANDS.filter((command) => !names.has(command.name))];
}

/**
 * Codex commands naru runs through the app-server (step B, 2026-12-01). In
 * `codex exec` they were plain text.
 */
export const CODEX_NATIVE_COMMANDS: NativeCommand[] = [
  { name: '/goal', description: 'Keep working until the goal is met (alone: show it; "clear": drop it)', argumentHint: '<goal>' },
  { name: '/compact', description: 'Compact the conversation now (summarize history)' },
  { name: '/review', description: 'Review uncommitted changes (or "base <branch>", "commit <sha>", your own focus)', argumentHint: '[target]' },
  { name: '/status', description: 'Show model, permissions and usage limits' },
];

type SupportedCommand = { name: string; description?: string; argumentHint?: string };
type ClaudeCommandReader = (cwd: string) => Promise<SupportedCommand[]>;

const CLAUDE_CACHE_MS = 10 * 60_000;
const CLAUDE_READ_TIMEOUT_MS = 30_000;

/** Asks the Claude SDK which commands a session in `cwd` has (starts the CLI briefly). */
async function readClaudeCommands(cwd: string): Promise<SupportedCommand[]> {
  const { query } = await import('@anthropic-ai/claude-agent-sdk');
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  async function* prompt() {
    await held;
  }
  const executable = resolveClaudeCodeExecutablePath(process.env.CLAUDE_CLI_PATH);
  const q = query({
    prompt: prompt(),
    options: {
      cwd,
      settingSources: ['project', 'user', 'local'],
      ...(executable ? { pathToClaudeCodeExecutable: executable } : {}),
    },
  });
  try {
    return await Promise.race([
      q.supportedCommands() as Promise<SupportedCommand[]>,
      new Promise<SupportedCommand[]>((_, reject) => setTimeout(() => reject(new Error('timed out')), CLAUDE_READ_TIMEOUT_MS).unref?.()),
    ]);
  } finally {
    release();
    await q.interrupt().catch(() => {});
  }
}

export function createNativeCommandsService(dependencies: { readClaude?: ClaudeCommandReader; now?: () => number } = {}) {
  const readClaude = dependencies.readClaude ?? readClaudeCommands;
  const now = dependencies.now ?? Date.now;
  const claudeCache = new Map<string, { at: number; commands: NativeCommand[] }>();
  const claudeLoading = new Map<string, Promise<NativeCommand[]>>();

  const loadClaude = (cwd: string): Promise<NativeCommand[]> => {
    const running = claudeLoading.get(cwd);
    if (running) return running;
    const loading = readClaude(cwd)
      .then((commands) => {
        const listed = commands
          .filter((command) => command.name && !CLAUDE_SCREEN_ONLY.has(command.name))
          .map((command) => ({
            name: `/${command.name}`,
            description: (command.description ?? '').trim(),
            ...(command.argumentHint ? { argumentHint: command.argumentHint } : {}),
          }));
        claudeCache.set(cwd, { at: now(), commands: listed });
        return listed;
      })
      .finally(() => claudeLoading.delete(cwd));
    claudeLoading.set(cwd, loading);
    return loading;
  };

  return {
    async list(provider: LLMProvider, cwd: string | null): Promise<NativeCommand[]> {
      if (provider === 'gemini') return geminiNativeCommands();
      if (provider === 'codex') return CODEX_NATIVE_COMMANDS;
      if (provider !== 'claude' || !cwd) return [];
      const cached = claudeCache.get(cwd);
      if (cached) {
        // An older list answers at once; a fresh one is fetched for next time.
        if (now() - cached.at > CLAUDE_CACHE_MS) void loadClaude(cwd).catch(() => {});
        return cached.commands;
      }
      try {
        return await loadClaude(cwd);
      } catch (error) {
        console.warn('[native-commands] Could not read Claude\'s commands:', (error as Error)?.message || error);
        return [];
      }
    },
  };
}

export const nativeCommandsService = createNativeCommandsService();
