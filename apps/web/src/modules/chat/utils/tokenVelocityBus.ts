/**
 * naru (token-runner): lightweight per-session token velocity tracker fed directly
 * by `useChatRealtimeHandlers` as streaming deltas, tool activity, and exact
 * `token_budget` updates arrive. Keeping this out of React state avoids re-rendering
 * the transcript on every streamed chunk; the runner hook samples it smoothly.
 */

export type TokenRunnerGear = 'idle' | 'walk' | 'trot' | 'turbo';

type Sample = { at: number; tokens: number };

type SessionBucket = {
  samples: Sample[];
  lastBudgetUsed: number | null;
  turnTokens: number;
  lastActiveAt: number;
};

const WINDOW_MS = 3200;
const MAX_SINGLE_EVENT_TOKENS = 75;
const MAX_SESSIONS = 40;
const buckets = new Map<string, SessionBucket>();

function getBucket(sessionId: string): SessionBucket {
  let bucket = buckets.get(sessionId);
  if (!bucket) {
    if (buckets.size >= MAX_SESSIONS) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey) buckets.delete(oldestKey);
    }
    bucket = { samples: [], lastBudgetUsed: null, turnTokens: 0, lastActiveAt: 0 };
    buckets.set(sessionId, bucket);
  }
  return bucket;
}

/** Rough real-time token estimate from streamed text (Korean ~0.65 tok/char, Latin/code ~0.27 tok/char). */
export function estimateTokensFromText(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if ((code >= 0xac00 && code <= 0xd7a3) || (code >= 0x3130 && code <= 0x318f) || (code >= 0x4e00 && code <= 0x9fff)) {
      cjk++;
    } else {
      other++;
    }
  }
  return Math.max(1, Math.round(cjk * 0.65 + other * 0.27));
}

function prune(bucket: SessionBucket, now: number) {
  const cutoff = now - WINDOW_MS;
  let cut = 0;
  while (cut < bucket.samples.length && bucket.samples[cut].at < cutoff) cut++;
  if (cut > 0) bucket.samples.splice(0, cut);
}

/** Called whenever a streamed text/thinking chunk or tool pulse arrives for a session. */
export function recordTokenActivity(sessionId: string | null | undefined, tokens: number, now = Date.now()): void {
  if (!sessionId || !Number.isFinite(tokens) || tokens <= 0) return;
  const bucket = getBucket(sessionId);
  prune(bucket, now);
  // Cap single bulk chunk (e.g. a whole thinking block emitted at once) so instantaneous tok/s stays realistic.
  const paced = Math.min(tokens, MAX_SINGLE_EVENT_TOKENS);
  bucket.samples.push({ at: now, tokens: paced });
  bucket.turnTokens += tokens;
  bucket.lastActiveAt = now;
}

/** Called when an exact `token_budget` status arrives; captures delta without double-counting streams. */
export function recordTokenBudget(sessionId: string | null | undefined, used: number, now = Date.now()): void {
  if (!sessionId || !Number.isFinite(used) || used <= 0) return;
  const bucket = getBucket(sessionId);
  if (bucket.lastBudgetUsed !== null && used > bucket.lastBudgetUsed) {
    const delta = used - bucket.lastBudgetUsed;
    // Cap synthetic burst so large prompt-cache reads do not falsely spike visual speed forever.
    const visualBurst = Math.min(delta, 180);
    prune(bucket, now);
    bucket.samples.push({ at: now, tokens: visualBurst });
    bucket.turnTokens = Math.max(bucket.turnTokens, delta);
    bucket.lastActiveAt = now;
  }
  bucket.lastBudgetUsed = used;
}

/** Resets the current turn counter when a turn finishes or a new turn begins. */
export function resetTurnVelocity(sessionId: string | null | undefined): void {
  if (!sessionId) return;
  const bucket = buckets.get(sessionId);
  if (!bucket) return;
  bucket.turnTokens = 0;
}

/** Reads the instantaneous sliding-window rate (tokens/sec) and turn tokens for a session. */
export function sampleSessionVelocity(sessionId: string | null | undefined, now = Date.now()): {
  rawTokensPerSec: number;
  turnTokens: number;
  msSinceActive: number;
} {
  if (!sessionId) return { rawTokensPerSec: 0, turnTokens: 0, msSinceActive: Infinity };
  const bucket = buckets.get(sessionId);
  if (!bucket) return { rawTokensPerSec: 0, turnTokens: 0, msSinceActive: Infinity };
  prune(bucket, now);
  if (bucket.samples.length === 0) {
    return { rawTokensPerSec: 0, turnTokens: bucket.turnTokens, msSinceActive: now - bucket.lastActiveAt };
  }
  let sum = 0;
  for (const s of bucket.samples) sum += s.tokens;
  const spanSec = Math.max(1.25, (now - bucket.samples[0].at) / 1000);
  return {
    rawTokensPerSec: Math.min(180, sum / spanSec),
    turnTokens: bucket.turnTokens,
    msSinceActive: now - bucket.lastActiveAt,
  };
}

export function gearForVelocity(tokensPerSec: number): TokenRunnerGear {
  if (tokensPerSec < 1) return 'idle';
  if (tokensPerSec <= 20) return 'walk';
  if (tokensPerSec <= 65) return 'trot';
  return 'turbo';
}

/** Test helper to clear all recorded session buckets. */
export function clearTokenVelocityStore(): void {
  buckets.clear();
}
