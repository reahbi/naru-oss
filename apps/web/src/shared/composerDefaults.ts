import { readUserPreference, writeUserPreference } from '@/shared/userSettings';

/**
 * naru (one-settings): the composer's sticky defaults — the reasoning effort
 * and permission mode last picked per provider. They are kept with the user's
 * other settings, so a new chat starts the same way on every computer's
 * screen; they used to be localStorage keys (`<provider>-effort`,
 * `permissionMode-last-<provider>`) and so differed per computer.
 * A mode picked inside a chat still belongs to that chat (`permissionMode-<sessionId>`).
 */
type PerProvider = Record<string, string>;

const readMap = (key: 'effortDefaults' | 'permissionModeDefaults'): PerProvider => {
  const value = readUserPreference<unknown>(key, {});
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as PerProvider) : {};
};

const writeOne = (key: 'effortDefaults' | 'permissionModeDefaults', provider: string, value: string) => {
  const current = readMap(key);
  if (current[provider] === value) return;
  writeUserPreference(key, { ...current, [provider]: value });
};

export const readEffortDefault = (provider: string): string | null => readMap('effortDefaults')[provider] || null;
export const writeEffortDefault = (provider: string, effort: string) => writeOne('effortDefaults', provider, effort);
// Plan mode stays per-session only: saving it as a provider default caused one
// mode toggle to flip every untouched existing and new chat of that AI into
// read-only plan mode. Ignoring an already-saved 'plan' also heals existing prefs.
export const readPermissionModeDefault = (provider: string): string | null => {
  const mode = readMap('permissionModeDefaults')[provider] || null;
  return mode && mode !== 'plan' ? mode : null;
};
export const writePermissionModeDefault = (provider: string, mode: string) => {
  if (mode === 'plan') return;
  writeOne('permissionModeDefaults', provider, mode);
};
