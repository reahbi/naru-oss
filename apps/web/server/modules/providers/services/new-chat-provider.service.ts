import { userDb, userPreferencesDb } from '@/modules/database/index.js';
import { providerRegistry } from '@/modules/providers/provider.registry.js';
import type { LLMProvider, ProviderAuthStatus } from '@/shared/types.js';

const KNOWN_PROVIDERS = new Set<LLMProvider>(['claude', 'codex', 'gemini', 'cursor', 'opencode']);
const STATUS_TIMEOUT_MS = 4_000;
const FALLBACK_ORDER: LLMProvider[] = ['claude', 'codex', 'gemini'];

type Dependencies = {
  readChoice(userId: number): unknown;
  firstUserId(): number | null;
  authStatus(provider: LLMProvider): Promise<ProviderAuthStatus>;
};

const defaults: Dependencies = {
  readChoice: (userId) => userPreferencesDb.getPreferences(userId)?.newChatProvider,
  firstUserId: () => Number(userDb.getFirstUser()?.id) || null,
  authStatus: (provider) => providerRegistry.resolveProvider(provider).auth.getStatus(),
};

/**
 * naru (provider-parity §6-4, 2026-11-30): the AI a conversation naru opens by
 * itself starts on — a secretary task, a mailbox rule, a scheduled new chat, a
 * handoff to a new conversation. They all used Claude; they now follow
 * Settings › "새 대화 기본 AI" like the new-chat screen. When that AI is not
 * installed or not signed in on this computer, or answers too slowly, the first
 * ready AI of Claude → Codex → Gemini.
 */
export async function resolveNewChatProvider(
  userId: number | null | undefined,
  dependencies: Partial<Dependencies> = {},
): Promise<LLMProvider> {
  const deps = { ...defaults, ...dependencies };
  let chosen: unknown = null;
  try {
    const owner = Number.isInteger(userId) ? Number(userId) : deps.firstUserId();
    chosen = owner === null ? null : deps.readChoice(owner);
  } catch {
    chosen = null;
  }
  const preferred: LLMProvider = typeof chosen === 'string' && KNOWN_PROVIDERS.has(chosen as LLMProvider)
    ? chosen as LLMProvider
    : 'claude';
  // naru (codex-parity G11): when the chosen AI is not ready here, the first of
  // Claude → Codex → Gemini that is — a computer with only Codex signed in still
  // gets its conversations. Nothing ready: Claude, as before (its run then says why).
  // Claude is the old default and the usual one: only a clear "not installed /
  // not signed in" moves off it — a slow answer does not.
  for (const provider of [preferred, ...FALLBACK_ORDER.filter((p) => p !== preferred)]) {
    const usable = provider === 'claude'
      ? !(await isProviderClearlyUnready(provider, deps))
      : await isProviderReady(provider, deps);
    if (usable) {
      if (provider !== preferred) console.warn(`[naru] New conversations are set to ${preferred}, but it is not ready here; starting on ${provider}.`);
      return provider;
    }
  }
  return 'claude';
}

/**
 * naru (2026-12-10): whether this computer can run work on an AI now — installed and signed in, answering
 * within a few seconds. A new conversation opened by naru itself and a schedule's 1st/2nd model ask this
 * before they open a conversation there.
 */
export async function isProviderReady(
  provider: LLMProvider,
  dependencies: Partial<Pick<Dependencies, 'authStatus'>> = {},
): Promise<boolean> {
  const authStatus = dependencies.authStatus ?? defaults.authStatus;
  try {
    const status = await Promise.race([
      authStatus(provider),
      new Promise<null>((resolve) => { setTimeout(() => resolve(null), STATUS_TIMEOUT_MS).unref?.(); }),
    ]);
    return Boolean(status?.installed && status.authenticated);
  } catch (error) {
    console.warn(`[naru] Could not check ${provider}:`, (error as Error)?.message || error);
    return false;
  }
}

/** Whether the AI's status answered, in time, that it is not installed or not signed in. */
async function isProviderClearlyUnready(
  provider: LLMProvider,
  dependencies: Partial<Pick<Dependencies, 'authStatus'>> = {},
): Promise<boolean> {
  const authStatus = dependencies.authStatus ?? defaults.authStatus;
  try {
    const status = await Promise.race([
      authStatus(provider),
      new Promise<null>((resolve) => { setTimeout(() => resolve(null), STATUS_TIMEOUT_MS).unref?.(); }),
    ]);
    return Boolean(status && !(status.installed && status.authenticated));
  } catch {
    return false;
  }
}
