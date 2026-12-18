/**
 * naru (docs/specs/handoff-summary.md §5, 2026-12-17): which AI does naru's own background work —
 * flow summaries, memory tidy, the secretary's helper brains.
 *
 * "Auto" follows Settings › "새 대화 기본 AI" first, then Claude → Gemini → Codex, taking the first
 * that is signed in here and has not just been failing. Being signed in is not enough: when a
 * subscription ends the login usually stays, so the AI looks ready while every call fails. A call
 * that fails with a plan / limit / sign-in error benches that AI at once; any other failure benches
 * it after two in a row. A success clears it.
 */

export type AuxAi = 'claude' | 'gemini' | 'codex';
export type AuxMode = 'auto' | AuxAi;

export const AUX_AIS: readonly AuxAi[] = ['claude', 'gemini', 'codex'];

/** A plan, limit or sign-in problem: retrying the same AI soon will not help. */
const ACCOUNT_ERROR = /subscription|usage limit|rate.?limit|quota|credit|billing|payment|exceeded|limit reached|out of (?:extra )?usage|\b(?:401|402|403|429)\b|unauthori[sz]ed|forbidden|not (?:logged|signed) in|log ?in again|authentication|invalid.{0,12}api.?key|expired|resource.?exhausted|model_not_in_accessible_catalog|not supported when using codex with a chatgpt account/i;
const ACCOUNT_BENCH_MS = 30 * 60_000;
const STREAK_BENCH_MS = 10 * 60_000;
const STREAK_LIMIT = 2;

type Health = { streak: number; benchedUntil: number; lastError: string | null; at: number };
const health = new Map<AuxAi, Health>();

const isAuxAi = (value: unknown): value is AuxAi => typeof value === 'string' && (AUX_AIS as readonly string[]).includes(value);

export function noteAuxFailure(provider: string, error: unknown, now = Date.now()): void {
  if (!isAuxAi(provider)) return;
  const message = error instanceof Error ? error.message : String(error ?? '');
  const entry = health.get(provider) ?? { streak: 0, benchedUntil: 0, lastError: null, at: 0 };
  entry.streak += 1;
  entry.lastError = message.slice(0, 300);
  entry.at = now;
  const bench = ACCOUNT_ERROR.test(message) ? ACCOUNT_BENCH_MS : entry.streak >= STREAK_LIMIT ? STREAK_BENCH_MS : 0;
  if (bench) {
    entry.benchedUntil = Math.max(entry.benchedUntil, now + bench);
    console.warn(`[aux] ${provider} set aside for ${Math.round(bench / 60_000)} min after: ${entry.lastError}`);
  }
  health.set(provider, entry);
}

export function noteAuxSuccess(provider: string): void {
  if (!isAuxAi(provider)) return;
  health.delete(provider);
}

export function isAuxBenched(provider: string, now = Date.now()): boolean {
  if (!isAuxAi(provider)) return false;
  return (health.get(provider)?.benchedUntil ?? 0) > now;
}

/** For settings and diagnostics: the AIs set aside right now, with why and until when. */
export function auxBenchStatus(now = Date.now()): Array<{ provider: AuxAi; until: string; error: string | null }> {
  return [...health.entries()]
    .filter(([, entry]) => entry.benchedUntil > now)
    .map(([provider, entry]) => ({ provider, until: new Date(entry.benchedUntil).toISOString(), error: entry.lastError }));
}

/** Tests. */
export function resetAuxHealth(): void {
  health.clear();
}

/**
 * The AIs to try, best first. `mode` is the user's setting; `preferred` the new-chat default AI;
 * `ready` the AIs signed in here. A chosen AI (not auto) stays first unless it is set aside.
 */
export function orderAuxProviders(input: {
  mode: AuxMode;
  ready: ReadonlySet<string>;
  preferred?: string | null;
  benched?: (provider: AuxAi) => boolean;
}): AuxAi[] {
  const benched = input.benched ?? ((provider: AuxAi) => isAuxBenched(provider));
  const head: AuxAi[] = input.mode !== 'auto' ? [input.mode] : isAuxAi(input.preferred) ? [input.preferred] : [];
  const order = [...new Set<AuxAi>([...head, ...AUX_AIS])];
  const usable = order.filter((provider) => input.ready.has(provider) && !benched(provider));
  const restingReady = order.filter((provider) => input.ready.has(provider) && benched(provider));
  // Everything ready is set aside: still try them (the bench may be stale) rather than nothing.
  const list = usable.length ? [...usable, ...restingReady] : restingReady;
  if (input.mode !== 'auto' && !list.includes(input.mode)) list.unshift(input.mode);
  return list.length ? list : [head[0] ?? 'claude'];
}

/** The new-chat default AI (Settings › 새 대화 기본 AI) of this computer's owner, or null. */
export function readPreferredAuxAi(read: () => unknown = defaultPreferenceReader): AuxAi | null {
  try {
    const value = read();
    return isAuxAi(value) ? value : null;
  } catch {
    return null;
  }
}

let preferenceReader: (() => unknown) | null = null;
function defaultPreferenceReader(): unknown {
  return preferenceReader?.() ?? null;
}

/** index.ts wires the owner's preference store (kept out of this module so tests need no database). */
export function setAuxPreferenceReader(read: (() => unknown) | null): void {
  preferenceReader = read;
}
