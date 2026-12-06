import { userDb, userPreferencesDb } from '@/modules/database/index.js';
import { providerRegistry } from '@/modules/providers/provider.registry.js';
import type { LLMProvider, ProviderAuthStatus } from '@/shared/types.js';

const KNOWN_PROVIDERS = new Set<LLMProvider>(['claude', 'codex', 'gemini', 'cursor', 'opencode']);
const STATUS_TIMEOUT_MS = 4_000;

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
 * installed or not signed in on this computer, or answers too slowly, Claude.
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
  if (typeof chosen !== 'string' || !KNOWN_PROVIDERS.has(chosen as LLMProvider) || chosen === 'claude') {
    return 'claude';
  }
  const provider = chosen as LLMProvider;
  try {
    const status = await Promise.race([
      deps.authStatus(provider),
      new Promise<null>((resolve) => { setTimeout(() => resolve(null), STATUS_TIMEOUT_MS).unref?.(); }),
    ]);
    if (status?.installed && status.authenticated) {
      return provider;
    }
    console.warn(`[naru] New conversations are set to ${provider}, but it is not ready here; starting on Claude.`);
  } catch (error) {
    console.warn(`[naru] Could not check ${provider} for a new conversation; starting on Claude:`, (error as Error)?.message || error);
  }
  return 'claude';
}
