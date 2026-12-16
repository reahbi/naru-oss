import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { appConfigDb } from '@/modules/database/index.js';
import { resolveOwnerLanguage } from '@/modules/user/user-language.js';
import { tr } from '@/shared/i18n/index.js';

import {
  DEFAULT_ROTATION_POLICY,
  MANAGED_ACCOUNT_PROVIDERS,
  type AllProviderAccountsState,
  type ManagedAccount,
  type ManagedProviderId,
  type ProviderAccountPoolState,
  type ProviderCredentialSnapshot,
  type RotationPolicy,
} from './account-pool.types.js';

export const PROVIDER_ACCOUNTS_CONFIG_KEY = 'naru_provider_accounts_v1';

const VAULT_ALGO = 'aes-256-gcm';
const IV_BYTES = 12;
const KEY_BYTES = 32;

export type MetadataStore = {
  load(): AllProviderAccountsState | null;
  save(state: AllProviderAccountsState): void;
};

export type SecretVault = {
  read(accountId: string): ProviderCredentialSnapshot | null;
  write(accountId: string, snapshot: ProviderCredentialSnapshot): void;
  remove(accountId: string): void;
  has(accountId: string): boolean;
};

export function createEmptyPool(provider: ManagedProviderId): ProviderAccountPoolState {
  return {
    provider,
    activeAccountId: null,
    pendingSwitchAccountId: null,
    roundRobinCursor: null,
    lastAutoSwitchAt: null,
    lastRefreshAllAt: null,
    policy: { ...DEFAULT_ROTATION_POLICY },
    accounts: [],
  };
}

export function createEmptyAccountsState(): AllProviderAccountsState {
  return {
    version: 1,
    providers: {
      gemini: createEmptyPool('gemini'),
      claude: createEmptyPool('claude'),
    },
  };
}

export function normalizePolicy(raw: Partial<RotationPolicy> | null | undefined): RotationPolicy {
  const autoRotate = typeof raw?.autoRotate === 'boolean' ? raw.autoRotate : DEFAULT_ROTATION_POLICY.autoRotate;
  const strategy = raw?.strategy === 'round_robin' ? 'round_robin' : 'sticky';
  const priorityMode = raw?.priorityMode === 'order' || raw?.priorityMode === 'soonest_reset'
    ? raw.priorityMode
    : 'most_remaining';
  const rawThreshold = typeof raw?.thresholdPct === 'number' && Number.isFinite(raw.thresholdPct)
    ? Math.round(raw.thresholdPct)
    : DEFAULT_ROTATION_POLICY.thresholdPct;
  const thresholdPct = Math.max(0, Math.min(50, rawThreshold));
  const multiSessionMode = raw?.multiSessionMode === 'per_new_session_rotate'
    ? 'per_new_session_rotate'
    : 'shared_active';
  const resumeShortestReset = typeof raw?.resumeShortestReset === 'boolean'
    ? raw.resumeShortestReset
    : DEFAULT_ROTATION_POLICY.resumeShortestReset;
  const rawSwitchMin = typeof raw?.minAutoSwitchIntervalMinutes === 'number' && Number.isFinite(raw.minAutoSwitchIntervalMinutes)
    ? Math.round(raw.minAutoSwitchIntervalMinutes)
    : DEFAULT_ROTATION_POLICY.minAutoSwitchIntervalMinutes;
  const minAutoSwitchIntervalMinutes = Math.max(0, Math.min(180, rawSwitchMin));
  const rawRefreshSec = typeof raw?.refreshCooldownSeconds === 'number' && Number.isFinite(raw.refreshCooldownSeconds)
    ? Math.round(raw.refreshCooldownSeconds)
    : DEFAULT_ROTATION_POLICY.refreshCooldownSeconds;
  const refreshCooldownSeconds = Math.max(0, Math.min(600, rawRefreshSec));

  return {
    autoRotate,
    strategy,
    priorityMode,
    thresholdPct,
    multiSessionMode,
    resumeShortestReset,
    minAutoSwitchIntervalMinutes,
    refreshCooldownSeconds,
  };
}

function normalizeAccount(raw: Partial<ManagedAccount>, provider: ManagedProviderId, index: number): ManagedAccount | null {
  if (!raw || typeof raw.id !== 'string' || !raw.id.trim()) return null;
  const nowIso = new Date().toISOString();
  const cooldowns: Record<string, string> = {};
  if (raw.cooldowns && typeof raw.cooldowns === 'object') {
    for (const [k, v] of Object.entries(raw.cooldowns)) {
      if (typeof v === 'string' && Number.isFinite(Date.parse(v))) {
        cooldowns[k] = v;
      }
    }
  }
  const status = raw.status === 'cooldown' || raw.status === 'auth_expired' ? raw.status : 'ready';
  return {
    id: raw.id.trim(),
    provider,
    alias: typeof raw.alias === 'string' && raw.alias.trim() ? raw.alias.trim() : tr(resolveOwnerLanguage(), 'accounts.defaultName', { n: index + 1 }),
    email: typeof raw.email === 'string' && raw.email.trim() ? raw.email.trim() : null,
    planTier: typeof raw.planTier === 'string' && raw.planTier.trim() ? raw.planTier.trim() : null,
    planLabel: typeof raw.planLabel === 'string' && raw.planLabel.trim() ? raw.planLabel.trim() : null,
    priority: typeof raw.priority === 'number' && Number.isFinite(raw.priority) ? raw.priority : index,
    enabled: raw.enabled !== false,
    status,
    cooldowns,
    usage: raw.usage && typeof raw.usage === 'object' ? raw.usage : null,
    lastUsedAt: typeof raw.lastUsedAt === 'string' ? raw.lastUsedAt : null,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : nowIso,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : nowIso,
  };
}

export function normalizeAccountsState(raw: unknown): AllProviderAccountsState {
  const base = createEmptyAccountsState();
  if (!raw || typeof raw !== 'object') return base;
  const record = raw as Record<string, unknown>;
  const providersRaw = record.providers && typeof record.providers === 'object'
    ? record.providers as Record<string, unknown>
    : {};

  for (const provider of MANAGED_ACCOUNT_PROVIDERS) {
    const poolRaw = providersRaw[provider];
    if (!poolRaw || typeof poolRaw !== 'object') continue;
    const pool = poolRaw as Partial<ProviderAccountPoolState>;
    const accounts = Array.isArray(pool.accounts)
      ? pool.accounts
        .map((item, idx) => normalizeAccount(item as Partial<ManagedAccount>, provider, idx))
        .filter((item): item is ManagedAccount => item !== null)
      : [];
    const ids = new Set(accounts.map((a) => a.id));
    const activeAccountId = typeof pool.activeAccountId === 'string' && ids.has(pool.activeAccountId)
      ? pool.activeAccountId
      : (accounts[0]?.id ?? null);
    const pendingSwitchAccountId = typeof pool.pendingSwitchAccountId === 'string' && ids.has(pool.pendingSwitchAccountId)
      ? pool.pendingSwitchAccountId
      : null;
    const roundRobinCursor = typeof pool.roundRobinCursor === 'string' && ids.has(pool.roundRobinCursor)
      ? pool.roundRobinCursor
      : null;
    const lastAutoSwitchAt = typeof pool.lastAutoSwitchAt === 'string' && Number.isFinite(Date.parse(pool.lastAutoSwitchAt))
      ? pool.lastAutoSwitchAt
      : null;
    const lastRefreshAllAt = typeof pool.lastRefreshAllAt === 'string' && Number.isFinite(Date.parse(pool.lastRefreshAllAt))
      ? pool.lastRefreshAllAt
      : null;

    base.providers[provider] = {
      provider,
      activeAccountId,
      pendingSwitchAccountId,
      roundRobinCursor,
      lastAutoSwitchAt,
      lastRefreshAllAt,
      policy: normalizePolicy(pool.policy),
      accounts,
    };
  }
  return base;
}

export function createAppConfigMetadataStore(): MetadataStore {
  return {
    load() {
      const raw = appConfigDb.get(PROVIDER_ACCOUNTS_CONFIG_KEY);
      if (!raw) return null;
      try {
        return normalizeAccountsState(JSON.parse(raw));
      } catch {
        return null;
      }
    },
    save(state) {
      appConfigDb.set(PROVIDER_ACCOUNTS_CONFIG_KEY, JSON.stringify(state));
    },
  };
}

type VaultFileEnvelope = {
  v: 1;
  entries: Record<string, { iv: string; tag: string; data: string }>;
};

function safeChmod(filePath: string, mode: number): void {
  if (process.platform === 'win32') return;
  try {
    fs.chmodSync(filePath, mode);
  } catch {
    // Ignore permission errors on filesystems that do not support POSIX modes.
  }
}

function ensureDir(dirPath: string): void {
  fs.mkdirSync(dirPath, { recursive: true });
  safeChmod(dirPath, 0o700);
}

/**
 * Cross-platform encrypted local credential vault (`~/.cloudcli/provider-accounts/`).
 * Encrypts each account's OAuth snapshot with AES-256-GCM using a machine-local
 * key file (`0600`) so Mac, Windows, and Linux all share one reliable storage format.
 */
export function createFileSecretVault(vaultDir: string = path.join(os.homedir(), '.cloudcli', 'provider-accounts')): SecretVault {
  const keyPath = path.join(vaultDir, '.vault-key');
  const dataPath = path.join(vaultDir, 'vault.enc.json');

  const loadOrCreateKey = (): Buffer => {
    ensureDir(vaultDir);
    try {
      const existing = fs.readFileSync(keyPath, 'utf8').trim();
      const buf = Buffer.from(existing, 'base64');
      if (buf.length === KEY_BYTES) return buf;
    } catch {
      // Create a fresh key below.
    }
    const fresh = crypto.randomBytes(KEY_BYTES);
    fs.writeFileSync(keyPath, fresh.toString('base64'), { encoding: 'utf8', mode: 0o600 });
    safeChmod(keyPath, 0o600);
    return fresh;
  };

  const readEnvelope = (): VaultFileEnvelope => {
    try {
      const raw = fs.readFileSync(dataPath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<VaultFileEnvelope>;
      if (parsed && parsed.v === 1 && parsed.entries && typeof parsed.entries === 'object') {
        return { v: 1, entries: { ...parsed.entries } };
      }
    } catch {
      // Missing or unreadable vault starts empty.
    }
    return { v: 1, entries: {} };
  };

  const writeEnvelope = (envelope: VaultFileEnvelope): void => {
    ensureDir(vaultDir);
    const tmpPath = `${dataPath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmpPath, JSON.stringify(envelope, null, 2), { encoding: 'utf8', mode: 0o600 });
    safeChmod(tmpPath, 0o600);
    fs.renameSync(tmpPath, dataPath);
    safeChmod(dataPath, 0o600);
  };

  return {
    read(accountId) {
      const envelope = readEnvelope();
      const item = envelope.entries[accountId];
      if (!item) return null;
      try {
        const key = loadOrCreateKey();
        const decipher = crypto.createDecipheriv(VAULT_ALGO, key, Buffer.from(item.iv, 'base64'));
        decipher.setAuthTag(Buffer.from(item.tag, 'base64'));
        const decrypted = Buffer.concat([
          decipher.update(Buffer.from(item.data, 'base64')),
          decipher.final(),
        ]);
        return JSON.parse(decrypted.toString('utf8')) as ProviderCredentialSnapshot;
      } catch {
        return null;
      }
    },

    write(accountId, snapshot) {
      const key = loadOrCreateKey();
      const iv = crypto.randomBytes(IV_BYTES);
      const cipher = crypto.createCipheriv(VAULT_ALGO, key, iv);
      const plaintext = Buffer.from(JSON.stringify(snapshot), 'utf8');
      const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      const tag = cipher.getAuthTag();

      const envelope = readEnvelope();
      envelope.entries[accountId] = {
        iv: iv.toString('base64'),
        tag: tag.toString('base64'),
        data: encrypted.toString('base64'),
      };
      writeEnvelope(envelope);
    },

    remove(accountId) {
      const envelope = readEnvelope();
      if (!(accountId in envelope.entries)) return;
      delete envelope.entries[accountId];
      writeEnvelope(envelope);
    },

    has(accountId) {
      const envelope = readEnvelope();
      return Boolean(envelope.entries[accountId]);
    },
  };
}
