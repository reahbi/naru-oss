import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import spawn from 'cross-spawn';

import { resolveClaudeCodeExecutablePath } from '@/shared/claude-cli-path.js';
import type { ProviderAuthStatus } from '@/shared/types.js';
import { readObjectRecord, readOptionalString } from '@/shared/utils.js';

type ClaudeAuthStatusReader = () => Promise<ProviderAuthStatus>;
let defaultAuthStatusReader: ClaudeAuthStatusReader | null = null;

export function setClaudePlanUsageAuthReader(reader: ClaudeAuthStatusReader): void {
  defaultAuthStatusReader = reader;
}

export async function getClaudePlanUsageAuthStatus(): Promise<ProviderAuthStatus | null> {
  if (!defaultAuthStatusReader) {
    return null;
  }
  try {
    return await defaultAuthStatusReader();
  } catch {
    return null;
  }
}

export type ClaudePlanMeta = {
  planTier: string | null;
  planLabel: string | null;
  isPaid: boolean | null;
};

const PAID_CLAUDE_TIERS = new Set(['pro', 'max', 'max_5x', 'max_20x', 'team', 'enterprise']);

export function isClaudePaidPlan(
  subscriptionType: string | null | undefined,
  planTier: string | null | undefined,
): boolean | null {
  const candidates = [planTier, subscriptionType]
    .map((value) => value?.trim().toLowerCase() ?? '')
    .filter(Boolean);
  if (candidates.length === 0) return null;
  for (const candidate of candidates) {
    if (candidate === 'free' || candidate === 'none') return false;
    if (PAID_CLAUDE_TIERS.has(candidate)) return true;
    if (/pro|max|team|enterprise/i.test(candidate)) return true;
  }
  return null;
}

export function formatClaudePlanLabel(
  planTier: string | null | undefined,
  subscriptionType: string | null | undefined,
): string | null {
  const tier = planTier?.trim().toLowerCase() ?? '';
  const sub = subscriptionType?.trim().toLowerCase() ?? '';

  if (tier === 'max_20x' || /max[_-]?20x/i.test(tier)) return 'Max 20x';
  if (tier === 'max_5x' || /max[_-]?5x/i.test(tier)) return 'Max 5x';
  if (tier === 'max' || sub === 'max') return 'Max';
  if (tier === 'pro' || sub === 'pro') return 'Pro';
  if (tier === 'team' || sub === 'team') return 'Team';
  if (tier === 'enterprise' || sub === 'enterprise') return 'Enterprise';
  if (tier === 'free' || sub === 'free') return 'Free';

  const fallback = tier || sub;
  return fallback ? `${fallback[0].toUpperCase()}${fallback.slice(1)}` : null;
}

export function parseClaudeCliPlanMeta(stdout: string): ClaudePlanMeta | null {
  try {
    const parsed = readObjectRecord(JSON.parse(stdout));
    if (!parsed || parsed.loggedIn !== true) {
      return null;
    }
    const authMethod = readOptionalString(parsed.authMethod)?.toLowerCase() ?? null;
    if (authMethod && authMethod !== 'claude.ai' && authMethod !== 'oauth') {
      return { planTier: null, planLabel: null, isPaid: false };
    }
    const subscriptionType = readOptionalString(parsed.subscriptionType) ?? null;
    const planTier = readOptionalString(parsed.planTier) ?? subscriptionType;
    return {
      planTier: planTier ? planTier.toLowerCase() : null,
      planLabel: formatClaudePlanLabel(planTier, subscriptionType),
      isPaid: isClaudePaidPlan(subscriptionType, planTier),
    };
  } catch {
    return null;
  }
}

async function readCredentialsFilePlanMeta(homedir: () => string = os.homedir): Promise<ClaudePlanMeta | null> {
  try {
    const credPath = path.join(homedir(), '.claude', '.credentials.json');
    const content = await readFile(credPath, 'utf8');
    const creds = readObjectRecord(JSON.parse(content));
    const oauth = readObjectRecord(creds?.claudeAiOauth);
    if (!oauth) return null;
    const subscriptionType = readOptionalString(oauth.subscriptionType) ?? null;
    const rateLimitTier = readOptionalString(oauth.rateLimitTier) ?? null;
    if (!subscriptionType && !rateLimitTier) return null;
    const rawTier = rateLimitTier || subscriptionType;
    return {
      planTier: rawTier ? rawTier.toLowerCase() : null,
      planLabel: formatClaudePlanLabel(rawTier, subscriptionType),
      isPaid: isClaudePaidPlan(subscriptionType, rawTier),
    };
  } catch {
    return null;
  }
}

function queryClaudeCliPlanMeta(): Promise<ClaudePlanMeta | null> {
  const cliPath = resolveClaudeCodeExecutablePath(process.env.CLAUDE_CLI_PATH) ?? 'claude';
  return new Promise((resolve) => {
    let stdout = '';
    let child;
    try {
      child = spawn(cliPath, ['auth', 'status', '--json'], {
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 5_000,
        windowsHide: true,
      });
    } catch {
      resolve(null);
      return;
    }
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.on('error', () => resolve(null));
    child.on('close', () => resolve(parseClaudeCliPlanMeta(stdout)));
  });
}

const META_CACHE_TTL_MS = 5 * 60_000;
let cachedMeta: { value: ClaudePlanMeta; fetchedAt: number } | null = null;

/** Clears cached Claude tier metadata when switching Claude accounts. */
export function invalidateClaudePlanMetaCache(): void {
  cachedMeta = null;
}

/**
 * Reads Claude's subscription tier (`Max 20x`, `Pro`, etc.) with an in-memory
 * cache so overview requests stay fast across Mac (Keychain) and Windows.
 */
export async function readClaudePlanMeta({
  forceRefresh = false,
  homedir = os.homedir,
}: { forceRefresh?: boolean; homedir?: () => string } = {}): Promise<ClaudePlanMeta> {
  if (!forceRefresh && cachedMeta && Date.now() - cachedMeta.fetchedAt < META_CACHE_TTL_MS) {
    return cachedMeta.value;
  }

  const fromFile = await readCredentialsFilePlanMeta(homedir);
  if (fromFile && (fromFile.planLabel || fromFile.isPaid !== null)) {
    cachedMeta = { value: fromFile, fetchedAt: Date.now() };
    return fromFile;
  }

  const fromCli = await queryClaudeCliPlanMeta();
  const value = fromCli ?? { planTier: null, planLabel: null, isPaid: null };
  cachedMeta = { value, fetchedAt: Date.now() };
  return value;
}
