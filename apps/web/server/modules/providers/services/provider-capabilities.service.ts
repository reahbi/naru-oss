import type { LLMProvider } from '@/shared/types.js';

/**
 * Static, backend-owned description of what one provider integration supports.
 *
 * The frontend renders its composer UI (permission mode picker, image upload,
 * abort button, ...) purely from this shape, which is what keeps the frontend
 * free of per-provider conditionals. New provider features should be exposed
 * here instead of branching on the provider id in React components.
 */
type ProviderCapabilities = {
  provider: LLMProvider;
  /** Permission modes the provider runtime understands, in cycle order. */
  permissionModes: string[];
  defaultPermissionMode: string;
  /** Whether image attachments can be included in a chat.send. */
  supportsImages: boolean;
  /** Whether general file attachments can be included in a chat.send. */
  supportsFiles: boolean;
  /** Whether an in-flight run can be cancelled via chat.abort. */
  supportsAbort: boolean;
  /** Whether interactive tool permission prompts can reach the UI. */
  supportsPermissionRequests: boolean;
  /** Whether the token-usage endpoint has data for this provider. */
  supportsTokenUsage: boolean;
  /** Whether the provider runtime can accept model-level reasoning effort. */
  supportsEffort: boolean;
  /**
   * Reasoning-effort levels the runtime can pass on, weakest first, and so the
   * levels a custom model-library entry may declare. Empty exactly when
   * `supportsEffort` is false. Covers every level a predefined model declares
   * (a providers test enforces this) and, unlike the model catalog, does not
   * depend on which upstream providers this machine has connected.
   */
  effortLevels: string[];
  /**
   * Whether an already-sent message can be replaced, which requires the
   * provider to re-run a conversation truncated at a chosen point.
   */
  supportsMessageEditing: boolean;
  /**
   * Whether a session's transcript can be branched into an independent one.
   */
  supportsSessionForking: boolean;
};

/**
 * The capability matrix mirrors what each runtime actually implements today:
 * - permission modes match the option sets accepted by each CLI/SDK.
 * - only the Claude SDK integration surfaces interactive permission requests.
 * - Cursor has no token usage endpoint support (its store.db has no usage rows).
 */
const PROVIDER_CAPABILITIES: Record<LLMProvider, ProviderCapabilities> = {
  claude: {
    provider: 'claude',
    permissionModes: ['default', 'auto', 'acceptEdits', 'bypassPermissions', 'plan'],
    // naru: new Claude chats start in bypass (PLAN D18). Per-session mode
    // changes still work, unlike the global "skip permissions" switch, which
    // overrides every mode except plan.
    defaultPermissionMode: 'bypassPermissions',
    supportsImages: true,
    supportsFiles: true,
    supportsAbort: true,
    supportsPermissionRequests: true,
    supportsTokenUsage: true,
    supportsEffort: true,
    effortLevels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultracode'],
    // `resumeSessionAt` re-runs a conversation truncated at a message, and
    // `forkSession` copies a transcript prefix into a new session file.
    supportsMessageEditing: true,
    supportsSessionForking: true,
  },
  cursor: {
    provider: 'cursor',
    permissionModes: ['default', 'acceptEdits', 'bypassPermissions', 'plan'],
    defaultPermissionMode: 'default',
    supportsImages: true,
    supportsFiles: true,
    supportsAbort: true,
    supportsPermissionRequests: false,
    supportsTokenUsage: false,
    supportsEffort: false,
    effortLevels: [],
    supportsMessageEditing: false,
    supportsSessionForking: false,
  },
  codex: {
    provider: 'codex',
    // codex-parity G6 + Codex 0.180+: auto = workspace-write with native auto_review,
    // plan = Codex's own plan mode in a read-only sandbox.
    permissionModes: ['default', 'auto', 'acceptEdits', 'bypassPermissions', 'plan'],
    // naru (provider-parity §6-1, 2026-11-30): like Claude and Gemini (PLAN D18).
    // `default` here is a workspace-write sandbox with no network that cannot
    // ask either (exec has no approval channel), so the same request failed
    // only on Codex.
    defaultPermissionMode: 'bypassPermissions',
    supportsImages: true,
    supportsFiles: true,
    supportsAbort: true,
    // naru (native-commands.md step B): through the app-server Codex asks, on naru's card.
    supportsPermissionRequests: true,
    supportsTokenUsage: true,
    supportsEffort: true,
    effortLevels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
    // Not from the Codex SDK, which only starts and resumes threads: both ride
    // the same CLI's `app-server` protocol, whose `thread/fork` copies a
    // thread up to a chosen turn. Editing is that fork plus a new prompt,
    // which is how Codex's own IDE clients do it.
    supportsMessageEditing: true,
    supportsSessionForking: true,
  },
  opencode: {
    provider: 'opencode',
    // Mapped by the runtime onto OpenCode's controls: `--agent plan` (plan),
    // `--auto` (bypassPermissions) and the OPENCODE_PERMISSION env var
    // (acceptEdits). See resolveOpenCodePermissionOptions in the OpenCode runtime adapter.
    permissionModes: ['default', 'acceptEdits', 'bypassPermissions', 'plan'],
    defaultPermissionMode: 'default',
    supportsImages: true,
    supportsFiles: true,
    supportsAbort: true,
    supportsPermissionRequests: false,
    supportsTokenUsage: true,
    supportsEffort: true,
    // Passed on as OpenCode's `--variant`. `thinking` (MiniMax's on/off
    // variant, paired with `none`) is not a strength, so it sorts last.
    effortLevels: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'thinking'],
    supportsMessageEditing: false,
    supportsSessionForking: false,
  },
  gemini: {
    provider: 'gemini',
    // agy 1.5.25+: auto runs agy's native auto-review and escalates risky calls to naru's card.
    permissionModes: ['default', 'auto', 'acceptEdits', 'bypassPermissions', 'plan'],
    // naru: match Claude's default (PLAN D18).
    defaultPermissionMode: 'bypassPermissions',
    supportsImages: true,
    supportsFiles: true,
    supportsAbort: true,
    // naru (native-commands.md step C): through agy's ACP server, `default` asks on naru's card.
    supportsPermissionRequests: true,
    supportsTokenUsage: true,
    supportsEffort: true,
    effortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
    // agy 1.5.28+: ACP `session/fork` branches conversations per turn, and editing
    // rewinds onto the branch preceding the edited prompt (just like Codex).
    supportsMessageEditing: true,
    supportsSessionForking: true,
  },
};

const ALLOWED_DEFAULT_PERMISSION_MODES = new Set(['default', 'acceptEdits', 'bypassPermissions']);

/**
 * Baseline default permission mode for Claude, Codex, and Gemini new chats.
 * Main (owner computers) keeps 'bypassPermissions' (PLAN D18); oss-export.mjs
 * patches this to 'default' so public/fresh installs ask before running tools.
 */
export const EDITION_DEFAULT_PERMISSION_MODE: 'default' | 'bypassPermissions' = 'default';

/** Resolves the effective default permission mode, allowing NARU_DEFAULT_PERMISSION_MODE override. */
export function resolveDefaultPermissionMode(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.NARU_DEFAULT_PERMISSION_MODE?.trim();
  if (override && ALLOWED_DEFAULT_PERMISSION_MODES.has(override)) {
    return override;
  }
  return EDITION_DEFAULT_PERMISSION_MODE;
}

const EDITION_MANAGED_DEFAULT_PROVIDERS = new Set<LLMProvider>(['claude', 'codex', 'gemini']);

function withEffectiveDefaultPermissionMode(capabilities: ProviderCapabilities): ProviderCapabilities {
  if (!EDITION_MANAGED_DEFAULT_PROVIDERS.has(capabilities.provider)) {
    return capabilities;
  }
  return {
    ...capabilities,
    defaultPermissionMode: resolveDefaultPermissionMode(),
  };
}

/**
 * Application service exposing the provider capability matrix. Used by the
 * Providers routes (the capabilities endpoints) and by the Providers model
 * service, which reads `effortLevels` to validate custom-model effort.
 */
export const providerCapabilitiesService = {
  getProviderCapabilities(provider: LLMProvider): ProviderCapabilities {
    return withEffectiveDefaultPermissionMode(PROVIDER_CAPABILITIES[provider]);
  },

  listAllProviderCapabilities(): ProviderCapabilities[] {
    return Object.values(PROVIDER_CAPABILITIES).map(withEffectiveDefaultPermissionMode);
  },
};
