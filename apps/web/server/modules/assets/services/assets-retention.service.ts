import { promises as fs } from 'node:fs';
import path from 'node:path';

import { getGlobalImageAssetsDir } from '@/shared/image-attachments.js';

/**
 * naru (specs/file-transfer.md P1): keeps `~/.cloudcli/assets` from growing
 * without end.
 *
 * Nothing used to delete a stored asset. Every turn of a voice reply left an
 * mp3 behind and every send_file copied up to 100MB in, so the folder only ever
 * grew. The Slack bridge had a 7-day sweep, but it was dropped as a Slack-quota
 * feature (FEATURE_MAP §7) and nothing replaced it.
 *
 * Decision §7 (a): chat attachments are worth keeping for a month so photos in
 * an older session still open, voice replies are listened to once, and a total
 * cap protects the disk whatever the dates say.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** A voice reply, named by voice-reply.service's `speechAssetName`. */
const isSpeechAsset = (name: string): boolean => name.startsWith('naru-speech-') && name.endsWith('.mp3');

export type RetentionLimits = {
  /** Voice replies are heard once; they go first. */
  speechTtlMs: number;
  /** Everything else: uploads and files Claude sent. */
  defaultTtlMs: number;
  /** Total folder budget, enforced oldest-first after the TTLs have run. */
  maxBytes: number;
};

export type RetentionResult = {
  removed: number;
  freedBytes: number;
  keptBytes: number;
};

/** Reads one positive number from the environment, or falls back. */
function envNumber(name: string, fallback: number): number {
  const raw = (process.env[name] ?? '').trim();
  if (!raw) {
    return fallback;
  }
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/** The configured limits. Tune them in `.env`, which is never committed. */
export function readRetentionLimits(): RetentionLimits {
  return {
    speechTtlMs: envNumber('NARU_ASSET_SPEECH_TTL_DAYS', 3) * DAY_MS,
    defaultTtlMs: envNumber('NARU_ASSET_TTL_DAYS', 30) * DAY_MS,
    maxBytes: envNumber('NARU_ASSET_MAX_MB', 2048) * 1024 * 1024,
  };
}

type Candidate = { path: string; size: number; mtimeMs: number };

/**
 * Deletes expired assets, then the oldest survivors while the folder is over
 * budget. Only direct children are considered, so P2's `.thumbs` cache and
 * anything else in a subfolder is left alone.
 *
 * A missing folder is not an error: nothing has been stored yet.
 */
export async function sweepAssets(
  assetsDir: string,
  limits: RetentionLimits,
  now: number = Date.now(),
): Promise<RetentionResult> {
  let dirEntries;
  try {
    dirEntries = await fs.readdir(assetsDir, { withFileTypes: true });
  } catch {
    return { removed: 0, freedBytes: 0, keptBytes: 0 };
  }

  const result: RetentionResult = { removed: 0, freedBytes: 0, keptBytes: 0 };
  const survivors: Candidate[] = [];

  for (const entry of dirEntries) {
    if (!entry.isFile()) {
      continue;
    }
    const assetPath = path.join(assetsDir, entry.name);
    // A file deleted by something else between readdir and stat is already gone.
    const stat = await fs.stat(assetPath).catch(() => null);
    if (!stat) {
      continue;
    }

    const ttlMs = isSpeechAsset(entry.name) ? limits.speechTtlMs : limits.defaultTtlMs;
    if (now - stat.mtimeMs > ttlMs) {
      if (await fs.rm(assetPath, { force: true }).then(() => true, () => false)) {
        result.removed += 1;
        result.freedBytes += stat.size;
        continue;
      }
    }
    survivors.push({ path: assetPath, size: stat.size, mtimeMs: stat.mtimeMs });
  }

  let keptBytes = survivors.reduce((total, candidate) => total + candidate.size, 0);
  if (keptBytes > limits.maxBytes) {
    // Oldest first, so the newest assets — the ones a card on screen is most
    // likely to still be showing — are the last to go.
    survivors.sort((left, right) => left.mtimeMs - right.mtimeMs);
    for (const candidate of survivors) {
      if (keptBytes <= limits.maxBytes) {
        break;
      }
      if (await fs.rm(candidate.path, { force: true }).then(() => true, () => false)) {
        result.removed += 1;
        result.freedBytes += candidate.size;
        keptBytes -= candidate.size;
      }
    }
  }

  result.keptBytes = keptBytes;
  return result;
}

const asMb = (bytes: number): string => (bytes / 1024 / 1024).toFixed(1);

/** One sweep of the global assets folder, with a line in the log if it did anything. */
export async function runAssetsRetention(now: number = Date.now()): Promise<RetentionResult> {
  const limits = readRetentionLimits();
  const result = await sweepAssets(getGlobalImageAssetsDir(), limits, now);
  if (result.removed > 0) {
    console.log(
      `[naru] assets retention: removed ${result.removed} file(s), freed ${asMb(result.freedBytes)} MB, ${asMb(result.keptBytes)} MB kept`,
    );
  }
  return result;
}

/** How long after startup the first sweep runs, and the gap between sweeps. */
const FIRST_SWEEP_DELAY_MS = 5 * 60 * 1000;
const SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000;

/**
 * Schedules the sweep: once a few minutes after startup — late enough to stay
 * out of the way of boot — and every six hours after that. The timers are
 * unref'd so they never hold the process open.
 */
export function startAssetsRetention(): void {
  const sweep = () => {
    void runAssetsRetention().catch((error) => {
      console.error('[naru] assets retention failed:', error);
    });
  };

  setTimeout(() => {
    sweep();
    setInterval(sweep, SWEEP_INTERVAL_MS).unref?.();
  }, FIRST_SWEEP_DELAY_MS).unref?.();
}
