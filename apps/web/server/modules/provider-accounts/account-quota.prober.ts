import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';

import { formatClaudePlanLabel, isClaudePaidPlan } from '@/modules/plan-usage/claude-plan-meta.js';
import { parseGeminiUsageJsonOutput, probeGeminiPlanUsage } from '@/modules/plan-usage/gemini-plan-usage.js';
import {
  normalizePlanUsage,
  usageReaderOf,
  type PlanUsage,
  type PlanUsageModelWindow,
  type PlanUsageWindow,
  type RawUsageResponse,
} from '@/modules/plan-usage/plan-usage.service.js';
import { resolveClaudeCodeExecutablePath } from '@/shared/claude-cli-path.js';
import { readObjectRecord, readOptionalString } from '@/shared/utils.js';

import { decodeKeyringJson } from './credential-adapters.js';
import type {
  ClaudeCredentialSnapshot,
  GeminiCredentialSnapshot,
  ProviderCredentialSnapshot,
} from './account-pool.types.js';

const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const CLOUDCODE_QUOTA_SUMMARY_URL = 'https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary';
const CLOUDCODE_MODELS_URL = 'https://daily-cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels';
const CLOUDCODE_LOAD_ASSIST_URL = 'https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist';
const CLAUDE_OAUTH_USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
const AGY_QUOTA_USER_AGENT = 'antigravity/acp/1.5.14';
const CLAUDE_QUOTA_USER_AGENT = 'claude-code/2.1.0';

export type AccountPlanMeta = {
  planTier: string | null;
  planLabel: string | null;
  isPaid: boolean | null;
};

/**
 * Parses subscription tier metadata (`AI Ultra`, `AI Pro`, `AI Plus`, `Workspace`, `Free`)
 * from Google Cloud Code Assist `v1internal:loadCodeAssist` response JSON.
 */
export function parseCloudCodePlanMeta(payload: unknown): AccountPlanMeta {
  const root = readObjectRecord(payload);
  if (!root) return { planTier: null, planLabel: null, isPaid: null };

  const paidTier = readObjectRecord(root.paidTier);
  const currentTier = readObjectRecord(root.currentTier);
  const paidHint = [readOptionalString(paidTier?.id), readOptionalString(paidTier?.name)].filter(Boolean).join(' ');
  const currentHint = [readOptionalString(currentTier?.id), readOptionalString(currentTier?.name)].filter(Boolean).join(' ');
  const primaryHint = paidHint || currentHint;

  if (/ultra/i.test(primaryHint)) {
    return { planTier: 'ai_ultra', planLabel: 'AI Ultra', isPaid: true };
  }
  if (/\bpro\b|g1-pro/i.test(primaryHint)) {
    return { planTier: 'ai_pro', planLabel: 'AI Pro', isPaid: true };
  }
  if (/\bplus\b|g1-plus/i.test(primaryHint)) {
    return { planTier: 'ai_plus', planLabel: 'AI Plus', isPaid: true };
  }
  if (root.isWorkspaceUser === true || /workspace|enterprise|standard/i.test(primaryHint)) {
    return { planTier: 'workspace', planLabel: 'Workspace', isPaid: true };
  }
  if (/free/i.test(primaryHint)) {
    return { planTier: 'free', planLabel: 'Free', isPaid: false };
  }
  return { planTier: null, planLabel: null, isPaid: null };
}

/**
 * Extracts Claude subscription tier (`Max 20x`, `Max 5x`, `Max`, `Pro`, `Team`, `Free`)
 * directly from a stored Claude credential snapshot without spawning a CLI.
 */
export function extractClaudePlanMetaFromSnapshot(snapshot: ClaudeCredentialSnapshot): AccountPlanMeta {
  for (const raw of [snapshot.credentialsFileRaw, snapshot.keychainSecret]) {
    const parsed = tryParseJson(raw);
    const oauth = readObjectRecord(parsed?.claudeAiOauth) ?? parsed;
    if (!oauth) continue;
    const subscriptionType = readOptionalString(oauth.subscriptionType) ?? null;
    const rateLimitTier = readOptionalString(oauth.rateLimitTier) ?? null;
    if (!subscriptionType && !rateLimitTier) continue;
    const rawTier = rateLimitTier || subscriptionType;
    return {
      planTier: rawTier ? rawTier.toLowerCase() : null,
      planLabel: formatClaudePlanLabel(rawTier, subscriptionType),
      isPaid: isClaudePaidPlan(subscriptionType, rawTier),
    };
  }
  return { planTier: null, planLabel: null, isPaid: null };
}

export type AccountProbeResult =
  | { ok: true; usage: PlanUsage }
  | { ok: false; authExpired?: boolean; reason: string };

export type ExtractedGoogleToken = {
  accessToken: string | null;
  refreshToken: string | null;
  clientId: string | null;
  clientSecret: string | null;
  expiryMs: number | null;
};

function tryParseJson(raw: string | null | undefined): Record<string, unknown> | null {
  return decodeKeyringJson(raw);
}

function parseExpiryMs(record: Record<string, unknown>): number | null {
  const numeric = record.expiry_date ?? record.expires_at ?? record.expiresAt;
  if (typeof numeric === 'number' && Number.isFinite(numeric) && numeric > 0) {
    return numeric < 1e12 ? numeric * 1000 : numeric;
  }
  const iso = readOptionalString(record.expiry) ?? readOptionalString(record.expiry_date);
  if (iso) {
    const parsed = Date.parse(iso);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

/**
 * Extracts OAuth token fields from a stored Gemini credential snapshot without
 * ever logging or exposing raw secret strings.
 */
export function extractGoogleTokenFromSnapshot(snapshot: GeminiCredentialSnapshot): ExtractedGoogleToken {
  const candidates = [
    tryParseJson(snapshot.keychainSecret),
    tryParseJson(snapshot.oauthCredsRaw),
    tryParseJson(snapshot.antigravityTokenRaw),
  ].filter((item): item is Record<string, unknown> => item !== null);

  let accessToken: string | null = null;
  let refreshToken: string | null = null;
  let clientId: string | null = null;
  let clientSecret: string | null = null;
  let expiryMs: number | null = null;

  for (const root of candidates) {
    const nested = readObjectRecord(root.token) ?? readObjectRecord(root.oauth) ?? root;
    accessToken = accessToken
      ?? readOptionalString(nested.access_token)
      ?? readOptionalString(nested.accessToken)
      ?? null;
    refreshToken = refreshToken
      ?? readOptionalString(nested.refresh_token)
      ?? readOptionalString(nested.refreshToken)
      ?? null;
    clientId = clientId
      ?? readOptionalString(nested.client_id)
      ?? readOptionalString(nested.clientId)
      ?? readOptionalString(root.client_id)
      ?? null;
    clientSecret = clientSecret
      ?? readOptionalString(nested.client_secret)
      ?? readOptionalString(nested.clientSecret)
      ?? readOptionalString(root.client_secret)
      ?? null;
    expiryMs = expiryMs ?? parseExpiryMs(nested) ?? parseExpiryMs(root);
  }

  return { accessToken, refreshToken, clientId, clientSecret, expiryMs };
}

function clampUsedPct(remainingFraction: number): number {
  const clamped = Math.max(0, Math.min(1, remainingFraction));
  return Math.max(0, Math.min(100, Math.round((1 - clamped) * 1000) / 10));
}

function parseIsoReset(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return new Date(ms).toISOString();
}

function readBucketRemainingFraction(
  bucket: Record<string, unknown>,
  resetsAt: string | null,
): number | null {
  if (typeof bucket.remainingFraction === 'number' && Number.isFinite(bucket.remainingFraction)) {
    return bucket.remainingFraction;
  }
  if (typeof bucket.remaining_fraction === 'number' && Number.isFinite(bucket.remaining_fraction)) {
    return bucket.remaining_fraction;
  }
  // Proto3 JSON omits default numeric values (0). When a bucket carries a future
  // resetTime (or limit-hit description) with no remainingFraction, it is exhausted (0).
  const desc = readOptionalString(bucket.description) ?? '';
  if (resetsAt !== null || /\b(?:hit your|limit reached|exhausted)\b/i.test(desc)) {
    return 0;
  }
  return null;
}

function classifyBucketWindowKind(bucket: Record<string, unknown>): 'fiveHour' | 'weekly' | null {
  const hint = [
    readOptionalString(bucket.window),
    readOptionalString(bucket.bucketId),
    readOptionalString(bucket.id),
    readOptionalString(bucket.displayName),
    readOptionalString(bucket.name),
  ].filter(Boolean).join(' ').toLowerCase();
  if (/\b(?:5h|5-?hour|five[_ -]?hour)\b/.test(hint)) return 'fiveHour';
  if (/\b(?:weekly|7d|week)\b/.test(hint)) return 'weekly';
  return null;
}

function formatCloudCodeGroupLabel(raw: string): string {
  if (/\b(?:3p|claude|gpt)\b/i.test(raw)) return 'Claude & GPT';
  if (/argon/i.test(raw)) return 'Gemini 4 Argon';
  return raw.replace(/\s+models$/i, '').trim() || 'Model Group';
}

/**
 * Parses Google Cloud Code Assist `retrieveUserQuotaSummary` or `fetchAvailableModels`
 * response JSON into naru's canonical `PlanUsage` shape.
 */
export function parseCloudCodeQuotaResponse(payload: unknown, now: Date = new Date()): PlanUsage | null {
  if (!payload || typeof payload !== 'object') return null;

  // First try the agy JSON groups format (snake_case output from `agy usage --json`).
  const direct = parseGeminiUsageJsonOutput(JSON.stringify(payload), now);
  if (direct) return direct;

  const root = payload as Record<string, unknown>;
  let fiveHour: PlanUsageWindow | null = null;
  let weekly: PlanUsageWindow | null = null;
  const modelsByName = new Map<string, PlanUsageModelWindow>();

  // Shape 1: `groups[].buckets[]` camelCase response from `v1internal:retrieveUserQuotaSummary`
  if (Array.isArray(root.groups)) {
    for (const rawGroup of root.groups) {
      const group = readObjectRecord(rawGroup);
      if (!group || !Array.isArray(group.buckets)) continue;
      const groupName = readOptionalString(group.displayName) ?? readOptionalString(group.name) ?? '';
      const isGeminiGroup = /^gemini\s+models$/i.test(groupName)
        || (/^gemini\b/i.test(groupName) && !/argon/i.test(groupName));
      const groupLabel = formatCloudCodeGroupLabel(groupName);

      // Check whether any active bucket in this group is already exhausted (0% left)
      // so disabled companion buckets (e.g. `gemini-5h` disabled when weekly is 0%)
      // are not misreported as "100% 남음".
      const groupHasExhaustedBucket = group.buckets.some((rawB) => {
        const b = readObjectRecord(rawB);
        if (!b || b.disabled === true) return false;
        const r = parseIsoReset(b.resetTime ?? b.reset_time);
        const f = readBucketRemainingFraction(b, r);
        return f !== null && f <= 0;
      });

      for (const rawBucket of group.buckets) {
        const bucket = readObjectRecord(rawBucket);
        if (!bucket) continue;
        if (bucket.disabled === true && groupHasExhaustedBucket) continue;

        const resetsAt = parseIsoReset(bucket.resetTime ?? bucket.reset_time);
        const fraction = readBucketRemainingFraction(bucket, resetsAt);
        if (fraction === null) continue;

        const windowKind = classifyBucketWindowKind(bucket);
        const window: PlanUsageWindow = { usedPct: clampUsedPct(fraction), resetsAt };

        const bucketIdHint = [
          readOptionalString(bucket.bucketId),
          readOptionalString(bucket.id),
          groupName,
        ].filter(Boolean).join(' ').toLowerCase();

        if (isGeminiGroup && !/\b(?:3p|claude|gpt|argon)\b/.test(bucketIdHint)) {
          if (windowKind === 'fiveHour') {
            fiveHour = window;
          } else if (windowKind === 'weekly') {
            weekly = window;
          }
        } else if (windowKind === 'weekly' || (!modelsByName.has(groupLabel) && windowKind !== 'fiveHour')) {
          modelsByName.set(groupLabel, { name: groupLabel, ...window });
        }
      }
    }
  }

  // Shape 2: flat `buckets` / `quotaBuckets` array
  const buckets = !fiveHour && !weekly && modelsByName.size === 0
    ? (Array.isArray(root.buckets)
      ? root.buckets
      : Array.isArray(root.quotaBuckets)
        ? root.quotaBuckets
        : null)
    : null;

  if (buckets) {
    for (const rawBucket of buckets) {
      const bucket = readObjectRecord(rawBucket);
      if (!bucket) continue;
      if (bucket.disabled === true) continue;
      const resetsAt = parseIsoReset(bucket.resetTime ?? bucket.reset_time);
      const fraction = readBucketRemainingFraction(bucket, resetsAt);
      if (fraction === null) continue;

      const idText = [
        readOptionalString(bucket.bucketId),
        readOptionalString(bucket.id),
        readOptionalString(bucket.name),
        readOptionalString(bucket.modelId),
        readOptionalString(bucket.group),
      ].filter(Boolean).join(' ').toLowerCase();

      const window: PlanUsageWindow = { usedPct: clampUsedPct(fraction), resetsAt };

      if (/\b(?:3p|claude|gpt)\b/.test(idText)) {
        if (/weekly|7d|week/.test(idText) || !modelsByName.has('Claude & GPT')) {
          modelsByName.set('Claude & GPT', { name: 'Claude & GPT', ...window });
        }
      } else if (/argon/.test(idText)) {
        modelsByName.set('Gemini 4 Argon', { name: 'Gemini 4 Argon', ...window });
      } else if (/5h|5-?hour|five[_ -]?hour/.test(idText)) {
        fiveHour = window;
      } else if (/weekly|7d|week/.test(idText)) {
        weekly = window;
      } else if (!fiveHour) {
        fiveHour = window;
      }
    }
  }

  // Shape 3: `models` map from fetchAvailableModels
  const modelsMap = readObjectRecord(root.models);
  if (modelsMap && !fiveHour && !weekly && modelsByName.size === 0) {
    let worstGemini: PlanUsageWindow | null = null;
    let worstThirdParty: PlanUsageWindow | null = null;
    for (const [modelId, rawModel] of Object.entries(modelsMap)) {
      const model = readObjectRecord(rawModel);
      const quotaInfo = readObjectRecord(model?.quotaInfo);
      if (!quotaInfo) continue;
      const resetsAt = parseIsoReset(quotaInfo.resetTime);
      const fraction = readBucketRemainingFraction(quotaInfo, resetsAt);
      if (fraction === null) continue;
      const candidate: PlanUsageWindow = {
        usedPct: clampUsedPct(fraction),
        resetsAt,
      };
      if (/claude|gpt/i.test(modelId)) {
        if (!worstThirdParty || candidate.usedPct > worstThirdParty.usedPct) {
          worstThirdParty = candidate;
        }
      } else if (/gemini/i.test(modelId)) {
        if (!worstGemini || candidate.usedPct > worstGemini.usedPct) {
          worstGemini = candidate;
        }
      }
    }
    if (worstGemini) fiveHour = worstGemini;
    if (worstThirdParty) modelsByName.set('Claude & GPT', { name: 'Claude & GPT', ...worstThirdParty });
  }

  const models = Array.from(modelsByName.values());
  if (!fiveHour && !weekly && models.length === 0) return null;

  return {
    fiveHour,
    weekly,
    models,
    modelWindow: 'weekly',
    fetchedAt: now.toISOString(),
  };
}

export type AccountQuotaProberDeps = {
  fetchFn?: typeof fetch;
  now?: () => Date;
  probeActiveGemini?: () => Promise<PlanUsage | 'no-plan' | null>;
  probeActiveClaude?: () => Promise<PlanUsage | null>;
  probeIsolatedClaude?: (snapshot: ClaudeCredentialSnapshot) => Promise<PlanUsage | null>;
};

async function defaultProbeIsolatedClaude(snapshot: ClaudeCredentialSnapshot): Promise<PlanUsage | null> {
  const credsRaw = snapshot.credentialsFileRaw ?? snapshot.keychainSecret;
  if (!credsRaw) return null;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-claude-probe-'));
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let instance: ReturnType<typeof query> | null = null;
  try {
    if (process.platform !== 'win32') {
      try { fs.chmodSync(tmpDir, 0o700); } catch { /* ignore */ }
    }
    fs.writeFileSync(path.join(tmpDir, '.credentials.json'), credsRaw, { encoding: 'utf8', mode: 0o600 });

    const noPrompt = {
      [Symbol.asyncIterator]: () => ({ next: () => gate.then(() => ({ done: true as const, value: undefined })) }),
    } as AsyncIterable<SDKUserMessage>;
    const executable = resolveClaudeCodeExecutablePath(process.env.CLAUDE_CLI_PATH);
    instance = query({
      prompt: noPrompt,
      options: {
        cwd: os.tmpdir(),
        env: { ...process.env, CLAUDE_CONFIG_DIR: tmpDir },
        settingSources: [],
        persistSession: false,
        ...(executable ? { pathToClaudeCodeExecutable: executable } : {}),
      },
    });
    const read = usageReaderOf(instance);
    if (!read) return null;

    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      try {
        const raw: RawUsageResponse = await read();
        const normalized = normalizePlanUsage(raw);
        if (normalized && normalized !== 'no-plan') return normalized;
        if (normalized === 'no-plan') return null;
      } catch {
        // Process still initializing.
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    return null;
  } catch {
    return null;
  } finally {
    release();
    try { instance?.close(); } catch { /* ignore */ }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

export function createAccountQuotaProber(deps: AccountQuotaProberDeps = {}) {
  const fetchFn = deps.fetchFn ?? fetch;
  const now = deps.now ?? (() => new Date());
  const probeActiveGemini = deps.probeActiveGemini ?? (() => probeGeminiPlanUsage());
  const probeIsolatedClaude = deps.probeIsolatedClaude ?? defaultProbeIsolatedClaude;

  async function resolveGeminiAccessToken(snapshot: GeminiCredentialSnapshot): Promise<
    { ok: true; accessToken: string; hasUnrefreshableRefreshToken?: boolean }
    | { ok: false; authExpired?: boolean; reason: string }
  > {
    const token = extractGoogleTokenFromSnapshot(snapshot);
    const nowMs = now().getTime();
    if (token.accessToken && (!token.expiryMs || token.expiryMs > nowMs + 120_000)) {
      return {
        ok: true,
        accessToken: token.accessToken,
        hasUnrefreshableRefreshToken: Boolean(token.refreshToken && !token.clientId),
      };
    }
    if (!token.refreshToken || !token.clientId) {
      if (token.accessToken) {
        return {
          ok: true,
          accessToken: token.accessToken,
          hasUnrefreshableRefreshToken: Boolean(token.refreshToken),
        };
      }
      return { ok: false, reason: 'missing_oauth_refresh_credentials' };
    }

    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: token.refreshToken,
      client_id: token.clientId,
      ...(token.clientSecret ? { client_secret: token.clientSecret } : {}),
    });

    try {
      const response = await fetchFn(GOOGLE_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
        signal: AbortSignal.timeout(10_000),
      });
      const json = (await response.json().catch(() => null)) as Record<string, unknown> | null;
      if (!response.ok) {
        const errCode = readOptionalString(json?.error)?.toLowerCase() ?? '';
        if (errCode === 'invalid_grant' || response.status === 400 || response.status === 401) {
          return { ok: false, authExpired: errCode === 'invalid_grant', reason: errCode || `http_${response.status}` };
        }
        return { ok: false, reason: `token_refresh_http_${response.status}` };
      }
      const accessToken = readOptionalString(json?.access_token);
      if (!accessToken) return { ok: false, reason: 'missing_access_token_in_refresh' };
      return { ok: true, accessToken };
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : 'token_refresh_failed' };
    }
  }

  async function fetchGeminiPlanMetaWithToken(accessToken: string): Promise<AccountPlanMeta> {
    try {
      const res = await fetchFn(CLOUDCODE_LOAD_ASSIST_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          'User-Agent': AGY_QUOTA_USER_AGENT,
        },
        body: JSON.stringify({
          metadata: { ideType: 'ANTIGRAVITY', platform: 'PLATFORM_UNSPECIFIED', pluginType: 'GEMINI' },
        }),
        signal: AbortSignal.timeout(8_000),
      });
      if (!res.ok) return { planTier: null, planLabel: null, isPaid: null };
      const json = await res.json().catch(() => null);
      return parseCloudCodePlanMeta(json);
    } catch {
      return { planTier: null, planLabel: null, isPaid: null };
    }
  }

  function mergePlanMeta(usage: PlanUsage, meta: AccountPlanMeta): PlanUsage {
    return {
      ...usage,
      ...(usage.planLabel == null && meta.planLabel ? { planLabel: meta.planLabel } : {}),
      ...(usage.planTier == null && meta.planTier ? { planTier: meta.planTier } : {}),
      ...(usage.isPaid == null && meta.isPaid !== null ? { isPaid: meta.isPaid } : {}),
    };
  }

  async function probeGeminiDirect(snapshot: GeminiCredentialSnapshot): Promise<AccountProbeResult> {
    const tokenRes = await resolveGeminiAccessToken(snapshot);
    if (!tokenRes.ok) {
      return { ok: false, authExpired: tokenRes.authExpired, reason: tokenRes.reason };
    }

    const headers = {
      Authorization: `Bearer ${tokenRes.accessToken}`,
      'Content-Type': 'application/json',
      'User-Agent': AGY_QUOTA_USER_AGENT,
    };

    const metaPromise = fetchGeminiPlanMetaWithToken(tokenRes.accessToken);

    for (const url of [CLOUDCODE_QUOTA_SUMMARY_URL, CLOUDCODE_MODELS_URL]) {
      try {
        const res = await fetchFn(url, {
          method: 'POST',
          headers,
          body: JSON.stringify({}),
          signal: AbortSignal.timeout(10_000),
        });
        if (res.status === 401) {
          // If the snapshot holds a refresh_token that only the native CLI (`agy`) can
          // refresh (because OAuth client_id is compiled into agy), a 1-hour access_token
          // 401 does NOT mean the account is logged out — keep it switchable!
          return {
            ok: false,
            authExpired: !tokenRes.hasUnrefreshableRefreshToken,
            reason: tokenRes.hasUnrefreshableRefreshToken
              ? 'access_token_expired_refresh_on_activate'
              : 'unauthorized',
          };
        }
        if (!res.ok) continue;
        const json = await res.json().catch(() => null);
        const parsed = parseCloudCodeQuotaResponse(json, now());
        if (parsed) {
          const meta = await metaPromise;
          return { ok: true, usage: mergePlanMeta(parsed, meta) };
        }
      } catch {
        // Try fallback endpoint.
      }
    }

    return { ok: false, reason: 'quota_endpoint_unavailable' };
  }

  async function probeClaudeDirect(
    snapshot: ClaudeCredentialSnapshot,
    planMeta: AccountPlanMeta,
  ): Promise<AccountProbeResult | null> {
    let accessToken: string | null = null;
    let refreshToken: string | null = null;
    for (const raw of [snapshot.keychainSecret, snapshot.credentialsFileRaw]) {
      const parsed = tryParseJson(raw);
      const oauth = readObjectRecord(parsed?.claudeAiOauth) ?? parsed;
      if (!oauth) continue;
      accessToken = accessToken ?? readOptionalString(oauth.accessToken) ?? readOptionalString(oauth.access_token) ?? null;
      refreshToken = refreshToken ?? readOptionalString(oauth.refreshToken) ?? readOptionalString(oauth.refresh_token) ?? null;
    }
    if (!accessToken) return null;

    try {
      const res = await fetchFn(CLAUDE_OAUTH_USAGE_URL, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'anthropic-beta': 'oauth-2025-04-20',
          'User-Agent': CLAUDE_QUOTA_USER_AGENT,
        },
        signal: AbortSignal.timeout(10_000),
      });
      if (res.status === 401) {
        return {
          ok: false,
          authExpired: !refreshToken,
          reason: refreshToken ? 'access_token_expired_refresh_on_activate' : 'unauthorized',
        };
      }
      if (!res.ok) return null;
      const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      if (!json) return null;
      const normalized = normalizePlanUsage({ rate_limits_available: true, rate_limits: json }, now());
      if (normalized && normalized !== 'no-plan') {
        return { ok: true, usage: mergePlanMeta(normalized, planMeta) };
      }
      return null;
    } catch {
      return null;
    }
  }

  return {
    async probeAccount(input: {
      provider: 'gemini' | 'claude';
      isActive: boolean;
      snapshot: ProviderCredentialSnapshot | null;
    }): Promise<AccountProbeResult> {
      if (input.provider === 'gemini') {
        if (input.isActive) {
          try {
            const activeUsage = await probeActiveGemini();
            if (activeUsage && activeUsage !== 'no-plan') {
              if (!activeUsage.planLabel && input.snapshot?.provider === 'gemini') {
                const tokenRes = await resolveGeminiAccessToken(input.snapshot);
                if (tokenRes.ok) {
                  const meta = await fetchGeminiPlanMetaWithToken(tokenRes.accessToken);
                  return { ok: true, usage: mergePlanMeta(activeUsage, meta) };
                }
              }
              return { ok: true, usage: activeUsage };
            }
          } catch {
            // Fall through to direct API probe when snapshot exists.
          }
        }
        if (input.snapshot?.provider === 'gemini') {
          return probeGeminiDirect(input.snapshot);
        }
        return { ok: false, reason: 'no_snapshot' };
      }

      // Claude
      const claudeSnapMeta = input.snapshot?.provider === 'claude'
        ? extractClaudePlanMetaFromSnapshot(input.snapshot)
        : { planTier: null, planLabel: null, isPaid: null };

      if (input.isActive && deps.probeActiveClaude) {
        const activeUsage = await deps.probeActiveClaude().catch(() => null);
        if (activeUsage) return { ok: true, usage: mergePlanMeta(activeUsage, claudeSnapMeta) };
      }
      if (input.snapshot?.provider === 'claude') {
        const directRes = await probeClaudeDirect(input.snapshot, claudeSnapMeta);
        if (directRes?.ok) return directRes;
        // Fall back to isolated Claude SDK probe (e.g. Linux/Windows file credentials or refreshed token).
        const usage = await probeIsolatedClaude(input.snapshot);
        if (usage) return { ok: true, usage: mergePlanMeta(usage, claudeSnapMeta) };
        if (directRes) return directRes;
        return { ok: false, reason: 'claude_probe_unavailable' };
      }
      return { ok: false, reason: 'no_snapshot' };
    },
  };
}
