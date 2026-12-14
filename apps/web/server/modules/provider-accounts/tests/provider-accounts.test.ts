import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import type { PlanUsage } from '@/modules/plan-usage/plan-usage.service.js';
import {
  createAccountQuotaProber,
  createClaudeCredentialAdapter,
  createFileSecretVault,
  createGeminiCredentialAdapter,
  createProviderAccountsService,
  decodeKeyringJson,
  extractClaudePlanMetaFromSnapshot,
  extractCooldownsFromUsage,
  extractEmailFromGeminiPayload,
  resolveBucketForModel,
  type AllProviderAccountsState,
  type CredentialAdapter,
  type KeychainAdapter,
  type MetadataStore,
  type ProviderCredentialSnapshot,
} from '@/modules/provider-accounts/index.js';

function createMemoryMetadataStore(): MetadataStore {
  let stored: AllProviderAccountsState | null = null;
  return {
    load: () => (stored ? structuredClone(stored) : null),
    save: (next) => { stored = structuredClone(next); },
  };
}

function createFakeKeychain(): KeychainAdapter & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    read(service, account) {
      return map.get(`${service}:${account ?? ''}`) ?? null;
    },
    write(service, account, value) {
      map.set(`${service}:${account ?? ''}`, value);
      return true;
    },
  };
}

function makeUsage(fiveHourUsed: number, fiveHourResetIso: string | null, weeklyUsed = 20, extraModels: PlanUsage['models'] = []): PlanUsage {
  return {
    fiveHour: { usedPct: fiveHourUsed, resetsAt: fiveHourResetIso },
    weekly: { usedPct: weeklyUsed, resetsAt: '2026-12-10T00:00:00.000Z' },
    models: extraModels,
    fetchedAt: '2026-12-04T08:00:00.000Z',
    planLabel: 'AI Pro',
    planTier: 'ai_pro',
    isPaid: true,
  };
}

test('encrypted file vault round-trips snapshots and never stores plaintext tokens', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-vault-test-'));
  try {
    const vault = createFileSecretVault(tmpDir);
    const snapshot: ProviderCredentialSnapshot = {
      provider: 'gemini',
      email: 'alpha@example.com',
      keychainSecret: 'super-secret-refresh-token-value',
      oauthCredsRaw: JSON.stringify({ refresh_token: '1//secret-refresh' }),
      antigravityTokenRaw: null,
      googleAccountsRaw: JSON.stringify({ active: 'alpha@example.com' }),
      settingsAuthType: 'oauth',
      capturedAt: '2026-12-04T08:00:00.000Z',
    };

    vault.write('acc_1', snapshot);
    assert.equal(vault.has('acc_1'), true);
    assert.deepEqual(vault.read('acc_1'), snapshot);

    const diskRaw = fs.readFileSync(path.join(tmpDir, 'vault.enc.json'), 'utf8');
    assert.equal(diskRaw.includes('super-secret-refresh-token-value'), false);
    assert.equal(diskRaw.includes('1//secret-refresh'), false);

    vault.remove('acc_1');
    assert.equal(vault.has('acc_1'), false);
    assert.equal(vault.read('acc_1'), null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Gemini and Claude credential adapters capture and apply snapshots cleanly', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-cred-home-'));
  try {
    const keychain = createFakeKeychain();

    // Seed Gemini files + go-keyring-base64 keychain (agy actual format on macOS)
    fs.mkdirSync(path.join(home, '.gemini'), { recursive: true });
    fs.writeFileSync(path.join(home, '.gemini', 'oauth_creds.json'), JSON.stringify({ refresh_token: 'tok-old' }));
    // Legacy google_accounts.json still holds an older account while agy keychain holds the new login
    fs.writeFileSync(path.join(home, '.gemini', 'google_accounts.json'), JSON.stringify({ active: 'old@example.com' }));
    fs.writeFileSync(path.join(home, '.gemini', 'settings.json'), JSON.stringify({ security: { auth: { selectedType: 'oauth' } } }));
    const agyPayload = `go-keyring-base64:${Buffer.from(JSON.stringify({
      token: { access_token: 'acc-live-A', refresh_token: 'ref-live-A', expiry: '2026-12-06T00:00:00Z' },
      auth_method: 'consumer',
      id_token_email: 'a@example.com',
    })).toString('base64')}`;
    keychain.write('gemini', 'antigravity', agyPayload);

    assert.equal(extractEmailFromGeminiPayload(agyPayload), 'a@example.com');
    assert.equal(decodeKeyringJson(agyPayload)?.auth_method, 'consumer');

    const geminiAdapter = createGeminiCredentialAdapter({ homedir: () => home, platform: 'darwin', keychain });
    const snapA = await geminiAdapter.captureCurrent();
    assert.ok(snapA && snapA.provider === 'gemini');
    assert.equal(snapA.email, 'a@example.com');
    assert.equal(snapA.keychainSecret, agyPayload);

    await geminiAdapter.applySnapshot({
      ...snapA,
      email: 'b@example.com',
      keychainSecret: 'kc-tok-B',
      oauthCredsRaw: JSON.stringify({ refresh_token: 'tok-B' }),
      googleAccountsRaw: JSON.stringify({ active: 'b@example.com' }),
    });
    assert.equal(keychain.read('gemini', 'antigravity'), 'kc-tok-B');
    assert.equal(JSON.parse(fs.readFileSync(path.join(home, '.gemini', 'google_accounts.json'), 'utf8')).active, 'b@example.com');

    // Seed Claude files + keychain
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'c-tok-1' }, email: 'c1@test.com' }));
    fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'c1@test.com' } }));
    keychain.write('Claude Code-credentials', undefined, 'kc-c1');

    const claudeAdapter = createClaudeCredentialAdapter({ homedir: () => home, platform: 'darwin', keychain });
    const cSnap = await claudeAdapter.captureCurrent();
    assert.ok(cSnap && cSnap.provider === 'claude');
    assert.equal(cSnap.email, 'c1@test.com');
    assert.equal(cSnap.keychainSecret, 'kc-c1');

    await claudeAdapter.applySnapshot({
      ...cSnap,
      email: 'c2@test.com',
      keychainSecret: 'kc-c2',
      credentialsFileRaw: JSON.stringify({ claudeAiOauth: { accessToken: 'c-tok-2' }, email: 'c2@test.com' }),
      oauthAccountRaw: JSON.stringify({ emailAddress: 'c2@test.com' }),
    });
    assert.equal(keychain.read('Claude Code-credentials'), 'kc-c2');
    assert.equal(JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8')).oauthAccount.emailAddress, 'c2@test.com');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('Gemini usage comes only from agy: the signed-in account asks agy, resting accounts never send a token', async () => {
  const fetchCalls: string[] = [];
  const geminiSnap: ProviderCredentialSnapshot = {
    provider: 'gemini',
    email: 'rest@example.com',
    keychainSecret: JSON.stringify({ token: { access_token: 'acc', refresh_token: 'ref' } }),
    oauthCredsRaw: null,
    antigravityTokenRaw: null,
    googleAccountsRaw: null,
    settingsAuthType: 'oauth',
    capturedAt: '2026-12-05T00:00:00.000Z',
  };
  const agyUsage: PlanUsage = {
    fiveHour: { usedPct: 7, resetsAt: '2026-12-09T10:27:49.000Z' },
    weekly: { usedPct: 47, resetsAt: '2026-12-12T23:55:10.000Z' },
    models: [],
    modelWindow: 'weekly',
    fetchedAt: '2026-12-09T09:00:00.000Z',
  };
  let agyAnswer: PlanUsage | 'no-plan' | null = agyUsage;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request) => {
    fetchCalls.push(String(url));
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  const prober = createAccountQuotaProber({ probeActiveGemini: async () => agyAnswer });

  const active = await prober.probeAccount({ provider: 'gemini', isActive: true, snapshot: geminiSnap });
  assert.deepEqual(active, { ok: true, usage: agyUsage });

  const resting = await prober.probeAccount({ provider: 'gemini', isActive: false, snapshot: geminiSnap });
  assert.equal(resting.ok, false);
  assert.equal(!resting.ok && resting.authExpired, undefined); // keeps the account switchable

  agyAnswer = null;
  const agyDown = await prober.probeAccount({ provider: 'gemini', isActive: true, snapshot: geminiSnap });
  assert.equal(agyDown.ok, false);
  assert.equal(!agyDown.ok && agyDown.authExpired, undefined);

  globalThis.fetch = realFetch;
  assert.deepEqual(fetchCalls, []);

  // An exhausted weekly window still walls the account until its reset time.
  const walls = extractCooldownsFromUsage('gemini', {
    ...agyUsage,
    weekly: { usedPct: 100, resetsAt: '2026-12-12T23:55:10.000Z' },
  }, Date.parse('2026-12-09T09:00:00.000Z'));
  assert.equal(walls.gemini_weekly, '2026-12-12T23:55:10.000Z');
  assert.equal(walls.claude_gpt_weekly, undefined);

  assert.deepEqual(
    extractClaudePlanMetaFromSnapshot({
      provider: 'claude',
      email: 'claude@test.com',
      keychainSecret: JSON.stringify({ claudeAiOauth: { subscriptionType: 'max', rateLimitTier: 'default_claude_max_20x' } }),
      credentialsFileRaw: null,
      oauthAccountRaw: null,
      capturedAt: '2026-12-05T00:00:00.000Z',
    }),
    { planTier: 'default_claude_max_20x', planLabel: 'Max 20x', isPaid: true },
  );
});

test('account rotation handles bucket walls, automatic failover, shortest-reset resume, and mid-turn manual switch queueing', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-rot-test-'));
  let nowMs = Date.parse('2026-12-04T08:00:00.000Z');
  let liveGemini: ProviderCredentialSnapshot | null = null;
  let liveClaude: ProviderCredentialSnapshot | null = null;
  const switchEvents: Array<{ provider: string; to: string }> = [];

  const adapters: Record<'gemini' | 'claude', CredentialAdapter> = {
    gemini: {
      captureCurrent: async () => liveGemini,
      applySnapshot: async (s) => { liveGemini = s; },
      clearActiveLocal: async () => { liveGemini = null; },
    },
    claude: {
      captureCurrent: async () => liveClaude,
      applySnapshot: async (s) => { liveClaude = s; },
      clearActiveLocal: async () => { liveClaude = null; },
    },
  };

  try {
    const service = createProviderAccountsService({
      metadataStore: createMemoryMetadataStore(),
      vault: createFileSecretVault(tmpDir),
      adapters,
      prober: createAccountQuotaProber({
        probeActiveGemini: async () => null,
      }),
      now: () => new Date(nowMs),
      onAccountSwitched: ({ provider, toAccountId }) => {
        switchEvents.push({ provider, to: toAccountId });
      },
    });

    // Capture 3 Gemini accounts
    liveGemini = {
      provider: 'gemini', email: 'me@example.com', keychainSecret: 'k1',
      oauthCredsRaw: null, antigravityTokenRaw: null, googleAccountsRaw: null, settingsAuthType: 'oauth',
      capturedAt: new Date(nowMs).toISOString(),
    };
    const a1 = await service.captureCurrentAccount('gemini', {
      alias: '개인',
      usage: makeUsage(96, '2026-12-04T09:20:00.000Z', 30, [
        { name: 'Claude & GPT', usedPct: 15, resetsAt: '2026-12-10T00:00:00.000Z' },
      ]),
    });

    liveGemini = {
      provider: 'gemini', email: 'work@company.com', keychainSecret: 'k2',
      oauthCredsRaw: null, antigravityTokenRaw: null, googleAccountsRaw: null, settingsAuthType: 'oauth',
      capturedAt: new Date(nowMs).toISOString(),
    };
    const a2 = await service.captureCurrentAccount('gemini', {
      alias: '회사',
      usage: makeUsage(10, '2026-12-04T11:10:00.000Z', 10),
    });

    liveGemini = {
      provider: 'gemini', email: 'sub@example.com', keychainSecret: 'k3',
      oauthCredsRaw: null, antigravityTokenRaw: null, googleAccountsRaw: null, settingsAuthType: 'oauth',
      capturedAt: new Date(nowMs).toISOString(),
    };
    const a3 = await service.captureCurrentAccount('gemini', {
      alias: '보조',
      usage: makeUsage(100, '2026-12-04T08:42:00.000Z', 50),
    });

    // Switch back to 개인 as active (disable min-interval guard for back-to-back failover scenario below)
    service.updatePolicy('gemini', { minAutoSwitchIntervalMinutes: 0 });
    await service.switchAccount('gemini', a1.account.id);
    assert.equal(service.getActiveAccount('gemini')?.id, a1.account.id);

    // Bucket resolution separates Gemini vs Claude & GPT
    assert.equal(resolveBucketForModel('gemini', 'gemini-4-neon-high'), 'gemini_5h');
    assert.equal(resolveBucketForModel('gemini', 'claude-sonnet-5.5'), 'claude_gpt_weekly');

    // 1. Limit hit on 개인 -> rotates to 회사 (since 보조 is walled until 08:42)
    const rot1 = await service.rotateAfterLimit({
      provider: 'gemini',
      model: 'gemini-4-neon-high',
      resetsAtMs: Date.parse('2026-12-04T09:20:00.000Z'),
      swapsSoFar: 0,
    });
    assert.equal(rot1.rotated, true);
    if (rot1.rotated) {
      assert.equal(rot1.toAccountId, a2.account.id);
      assert.equal(rot1.toAlias, '회사');
    }
    assert.equal(service.getActiveAccount('gemini')?.id, a2.account.id);

    // 2. Limit hit on 회사 too -> all 3 accounts exhausted -> returns soonestReset = 보조 (08:42)
    const rot2 = await service.rotateAfterLimit({
      provider: 'gemini',
      model: 'gemini-4-neon-high',
      resetsAtMs: Date.parse('2026-12-04T11:10:00.000Z'),
      swapsSoFar: 1,
    });
    assert.equal(rot2.rotated, false);
    if (!rot2.rotated) {
      assert.equal(rot2.reason, 'all_exhausted');
      assert.equal(rot2.soonestReset?.accountId, a3.account.id);
      assert.equal(rot2.soonestReset?.alias, '보조');
      assert.equal(rot2.soonestReset?.resetsAtMs, Date.parse('2026-12-04T08:42:00.000Z'));
    }

    // 3. Advance clock past 08:42 -> 보조's cooldown wall expires automatically!
    nowMs = Date.parse('2026-12-04T08:43:00.000Z');
    const prep = await service.prepareAccountForTurn({
      provider: 'gemini',
      model: 'gemini-4-neon-high',
      isNewSession: false,
    });
    assert.equal(prep.switched, true);
    assert.equal(prep.accountId, a3.account.id);

    // 4. Mid-turn manual switch queues safely and applies on endTurn
    service.beginTurn('gemini');
    const queued = await service.switchAccount('gemini', a1.account.id);
    assert.equal(queued.queued, true);
    assert.equal(queued.switched, false);
    assert.equal(service.getActiveAccount('gemini')?.id, a3.account.id);

    const applied = await service.endTurn('gemini');
    assert.equal(applied?.switched, true);
    assert.equal(service.getActiveAccount('gemini')?.id, a1.account.id);

    // 5. Multi-session rotation mode rotates on brand-new sessions
    nowMs = Date.parse('2026-12-04T12:00:00.000Z'); // all cooldowns expired
    service.updatePolicy('gemini', { multiSessionMode: 'per_new_session_rotate', priorityMode: 'most_remaining' });
    const newSessPrep = await service.prepareAccountForTurn({
      provider: 'gemini',
      model: 'gemini-4-neon-high',
      isNewSession: true,
    });
    assert.equal(newSessPrep.switched, true);
    assert.equal(newSessPrep.reason, 'new_session_rotate');
    assert.ok(switchEvents.length >= 3);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('prepareAddAnotherAccount detaches local login without losing backup, adds new login or restores on cancel', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-add-acc-test-'));
  let liveGemini: ProviderCredentialSnapshot | null = {
    provider: 'gemini',
    email: 'first@example.com',
    keychainSecret: 'go-keyring-base64:' + Buffer.from(JSON.stringify({ id_token_email: 'first@example.com', token: { access_token: 't1' } })).toString('base64'),
    oauthCredsRaw: null,
    antigravityTokenRaw: null,
    googleAccountsRaw: null,
    settingsAuthType: 'oauth',
    capturedAt: '2026-12-05T01:00:00.000Z',
  };
  let liveClaude: ProviderCredentialSnapshot | null = null;

  const adapters: Record<'gemini' | 'claude', CredentialAdapter> = {
    gemini: {
      captureCurrent: async () => liveGemini,
      applySnapshot: async (s) => { liveGemini = s; },
      clearActiveLocal: async () => { liveGemini = null; },
    },
    claude: {
      captureCurrent: async () => liveClaude,
      applySnapshot: async (s) => { liveClaude = s; },
      clearActiveLocal: async () => { liveClaude = null; },
    },
  };

  try {
    const service = createProviderAccountsService({
      metadataStore: createMemoryMetadataStore(),
      vault: createFileSecretVault(tmpDir),
      adapters,
      prober: createAccountQuotaProber({
        probeActiveGemini: async () => null,
      }),
    });

    // 1. Prepare add -> backs up first@example.com and detaches liveGemini
    const prep1 = await service.prepareAddAnotherAccount('gemini');
    assert.equal(prep1.backedUpEmail, 'first@example.com');
    assert.equal(liveGemini, null);
    assert.equal(prep1.pool.accounts.length, 1);

    // 2. User cancels without logging in -> restores first@example.com automatically!
    const cancelled = await service.finishAddAnotherAccount('gemini', { previousAccountId: prep1.backedUpAccountId });
    assert.equal(cancelled.outcome, 'restored');
    const restoredSnap = liveGemini as ProviderCredentialSnapshot | null;
    assert.equal(restoredSnap?.email, 'first@example.com');

    // 3. Prepare add again -> user completes login as second@example.com -> adds 2nd account!
    const prep2 = await service.prepareAddAnotherAccount('gemini');
    assert.equal(liveGemini, null);
    liveGemini = {
      provider: 'gemini',
      email: 'second@example.com',
      keychainSecret: 'go-keyring-base64:' + Buffer.from(JSON.stringify({ id_token_email: 'second@example.com', token: { access_token: 't2' } })).toString('base64'),
      oauthCredsRaw: null,
      antigravityTokenRaw: null,
      googleAccountsRaw: null,
      settingsAuthType: 'oauth',
      capturedAt: '2026-12-05T01:05:00.000Z',
    };
    const added = await service.finishAddAnotherAccount('gemini', { previousAccountId: prep2.backedUpAccountId });
    assert.equal(added.outcome, 'added');
    assert.equal(added.account?.email, 'second@example.com');
    assert.equal(added.pool.accounts.length, 2);

    // 4. Adding a 3rd account while a turn IS running does not block and restores the active OS login
    service.beginTurn('gemini');
    const prep3 = await service.prepareAddAnotherAccount('gemini');
    assert.equal(prep3.hadActiveTurn, true);
    liveGemini = {
      provider: 'gemini',
      email: 'third@example.com',
      keychainSecret: 'go-keyring-base64:' + Buffer.from(JSON.stringify({ id_token_email: 'third@example.com', token: { access_token: 't3' } })).toString('base64'),
      oauthCredsRaw: null,
      antigravityTokenRaw: null,
      googleAccountsRaw: null,
      settingsAuthType: 'oauth',
      capturedAt: '2026-12-05T01:10:00.000Z',
    };
    const addedMidTurn = await service.finishAddAnotherAccount('gemini', { previousAccountId: prep3.backedUpAccountId });
    assert.equal(addedMidTurn.outcome, 'added');
    assert.equal(addedMidTurn.pool.accounts.length, 3);
    assert.equal(addedMidTurn.pool.activeAccountId, prep3.backedUpAccountId);
    const liveAfterMidTurn = liveGemini as ProviderCredentialSnapshot | null;
    assert.equal(liveAfterMidTurn?.email, 'second@example.com');
    await service.endTurn('gemini');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('safety guards enforce minimum auto-switch interval and refresh cooldown without blocking manual switch', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-safety-guard-test-'));
  let nowMs = Date.parse('2026-12-05T10:00:00.000Z');
  let liveGemini: ProviderCredentialSnapshot | null = null;
  let probeCalls = 0;

  const adapters: Record<'gemini' | 'claude', CredentialAdapter> = {
    gemini: {
      captureCurrent: async () => liveGemini,
      applySnapshot: async (s) => { liveGemini = s; },
      clearActiveLocal: async () => { liveGemini = null; },
    },
    claude: {
      captureCurrent: async () => null,
      applySnapshot: async () => {},
      clearActiveLocal: async () => {},
    },
  };

  try {
    const service = createProviderAccountsService({
      metadataStore: createMemoryMetadataStore(),
      vault: createFileSecretVault(tmpDir),
      adapters,
      prober: {
        async probeAccount() {
          probeCalls += 1;
          return {
            ok: true as const,
            usage: makeUsage(25, new Date(nowMs + 3_600_000).toISOString(), 15),
            planTier: 'ai_pro',
            planLabel: 'AI Pro',
          };
        },
      },
      now: () => new Date(nowMs),
    });

    // Capture 3 Gemini accounts
    liveGemini = {
      provider: 'gemini', email: 'acc1@example.com', keychainSecret: 'k1',
      oauthCredsRaw: null, antigravityTokenRaw: null, googleAccountsRaw: null, settingsAuthType: 'oauth',
      capturedAt: new Date(nowMs).toISOString(),
    };
    const a1 = await service.captureCurrentAccount('gemini', { alias: '계정1', usage: makeUsage(10, null) });

    liveGemini = {
      provider: 'gemini', email: 'acc2@example.com', keychainSecret: 'k2',
      oauthCredsRaw: null, antigravityTokenRaw: null, googleAccountsRaw: null, settingsAuthType: 'oauth',
      capturedAt: new Date(nowMs).toISOString(),
    };
    const a2 = await service.captureCurrentAccount('gemini', { alias: '계정2', usage: makeUsage(10, null) });

    liveGemini = {
      provider: 'gemini', email: 'acc3@example.com', keychainSecret: 'k3',
      oauthCredsRaw: null, antigravityTokenRaw: null, googleAccountsRaw: null, settingsAuthType: 'oauth',
      capturedAt: new Date(nowMs).toISOString(),
    };
    const a3 = await service.captureCurrentAccount('gemini', { alias: '계정3', usage: makeUsage(10, null) });

    // Defaults should enable both safety guards (10 min / 60 sec)
    const defaultPolicy = service.getPolicy('gemini');
    assert.equal(defaultPolicy.minAutoSwitchIntervalMinutes, 10);
    assert.equal(defaultPolicy.refreshCooldownSeconds, 60);

    await service.switchAccount('gemini', a1.account.id);

    // 1. First automatic switch succeeds and starts the 10-minute guard window
    const rot1 = await service.rotateAfterLimit({
      provider: 'gemini',
      model: 'gemini-4-neon-high',
      resetsAtMs: nowMs + 3_600_000,
      swapsSoFar: 0,
    });
    assert.equal(rot1.rotated, true);
    assert.equal(service.getActiveAccount('gemini')?.id, a2.account.id);
    assert.ok(service.getPoolView('gemini').autoSwitchBlockedUntil);

    // 2. 2 minutes later 계정2 hits its limit too: leaving a walled account ignores the guard
    //    (naru 2026-12-11: the guard used to hold the turn for hours while 계정3 had room).
    nowMs += 2 * 60_000;
    const rot2 = await service.rotateAfterLimit({
      provider: 'gemini',
      model: 'gemini-4-neon-high',
      resetsAtMs: nowMs + 3_600_000,
      swapsSoFar: 1,
      fromAccountId: a2.account.id,
      triedAccountIds: new Set([a1.account.id, a2.account.id]),
    });
    assert.equal(rot2.rotated, true);
    if (rot2.rotated) {
      assert.equal(rot2.toAccountId, a3.account.id);
    }
    assert.equal(service.getActiveAccount('gemini')?.id, a3.account.id);

    // 3. Explicit manual switch is NOT blocked by the auto-switch guard — even onto a walled account,
    //    and the next turn then leaves that walled account at once, guard or not.
    const manual = await service.switchAccount('gemini', a2.account.id);
    assert.equal(manual.switched, true);
    assert.equal(service.getActiveAccount('gemini')?.id, a2.account.id);
    const leaveWalled = await service.prepareAccountForTurn({ provider: 'gemini', model: 'gemini-4-neon-high', isNewSession: false });
    assert.equal(leaveWalled.switched, true);
    assert.equal(leaveWalled.reason, 'cooldown_wall');
    assert.equal(leaveWalled.accountId, a3.account.id);

    // 4. Optional early switches still wait for the guard (here: rotate per new conversation).
    service.updatePolicy('gemini', { multiSessionMode: 'per_new_session_rotate', strategy: 'round_robin' });
    const optional = await service.prepareAccountForTurn({ provider: 'gemini', model: 'gemini-4-neon-high', isNewSession: true });
    assert.equal(optional.switched, false);
    assert.equal(optional.reason, 'switch_cooldown_guard');
    service.updatePolicy('gemini', { multiSessionMode: 'shared_active', strategy: 'sticky' });

    // 5. Refresh-all cooldown throttles repeated calls within 60 seconds
    probeCalls = 0;
    const ref1 = await service.refreshAccountsUsage('gemini');
    assert.equal(ref1.throttled, false);
    assert.equal(ref1.retryAfterSec, 0);
    assert.equal(probeCalls, 3);
    assert.ok(ref1.pool.refreshCooldownUntil);

    nowMs += 20_000; // 20s later -> still 40s left
    const ref2 = await service.refreshAccountsUsage('gemini');
    assert.equal(ref2.throttled, true);
    assert.equal(ref2.retryAfterSec, 40);
    assert.equal(probeCalls, 3); // external probe NOT called again

    nowMs += 45_000; // 65s after ref1 -> cooldown expired
    const ref3 = await service.refreshAccountsUsage('gemini');
    assert.equal(ref3.throttled, false);
    assert.equal(probeCalls, 6);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('several conversations hitting the wall together: the later ones follow the account the first moved to', async () => {
  // naru (2026-12-11): five agy conversations on 계정1 hit the quota within seconds.
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-concurrent-limit-test-'));
  const nowMs = Date.parse('2026-12-11T08:09:30.000Z');
  let liveGemini: ProviderCredentialSnapshot | null = null;
  const adapters: Record<'gemini' | 'claude', CredentialAdapter> = {
    gemini: {
      captureCurrent: async () => liveGemini,
      applySnapshot: async (s) => { liveGemini = s; },
      clearActiveLocal: async () => { liveGemini = null; },
    },
    claude: { captureCurrent: async () => null, applySnapshot: async () => {}, clearActiveLocal: async () => {} },
  };
  try {
    const service = createProviderAccountsService({
      metadataStore: createMemoryMetadataStore(),
      vault: createFileSecretVault(tmpDir),
      adapters,
      prober: { async probeAccount() { return { ok: true as const, usage: makeUsage(10, null), planTier: 'ai_pro', planLabel: 'AI Pro' }; } },
      now: () => new Date(nowMs),
    });
    const capture = async (email: string, alias: string) => {
      liveGemini = {
        provider: 'gemini', email, keychainSecret: email, oauthCredsRaw: null, antigravityTokenRaw: null,
        googleAccountsRaw: null, settingsAuthType: 'oauth', capturedAt: new Date(nowMs).toISOString(),
      };
      return (await service.captureCurrentAccount('gemini', { alias, usage: makeUsage(10, null) })).account;
    };
    const a1 = await capture('one@example.com', '계정1');
    const a2 = await capture('two@example.com', '계정2');
    await service.switchAccount('gemini', a1.id);
    const resetsAtMs = Date.parse('2026-12-11T12:34:59.000Z');

    // The first conversation moves the pool to 계정2.
    const first = await service.rotateAfterLimit({
      provider: 'gemini', model: 'gemini-4-neon-high', resetsAtMs, swapsSoFar: 0,
      triedAccountIds: new Set([a1.id]), fromAccountId: a1.id,
    });
    assert.equal(first.rotated, true);
    assert.equal(service.getActiveAccount('gemini')?.id, a2.id);

    // The second, also started on 계정1, follows 계정2 instead of walling it off.
    const second = await service.rotateAfterLimit({
      provider: 'gemini', model: 'gemini-4-neon-high', resetsAtMs, swapsSoFar: 0,
      triedAccountIds: new Set([a1.id]), fromAccountId: a1.id,
    });
    assert.equal(second.rotated, true);
    if (second.rotated) {
      assert.equal(second.fromAccountId, a1.id);
      assert.equal(second.toAccountId, a2.id);
    }
    assert.equal(service.getActiveAccount('gemini')?.id, a2.id);
    const view = service.getPoolView('gemini');
    const two = view.accounts.find((a) => a.id === a2.id);
    assert.notEqual(two?.status, 'cooldown', '계정2 must not be marked exhausted by a turn that never ran on it');

    // When 계정2 runs dry too, its own turn finds nothing left and gets the soonest reset.
    const third = await service.rotateAfterLimit({
      provider: 'gemini', model: 'gemini-4-neon-high', resetsAtMs: resetsAtMs + 3_600_000, swapsSoFar: 1,
      triedAccountIds: new Set([a1.id, a2.id]), fromAccountId: a2.id,
    });
    assert.equal(third.rotated, false);
    if (!third.rotated) {
      assert.equal(third.soonestReset?.accountId, a1.id);
      assert.equal(third.soonestReset?.resetsAtMs, resetsAtMs);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Claude usage comes only from the signed-in Claude Code: resting accounts never send their login', async () => {
  const fetchCalls: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request) => {
    fetchCalls.push(String(url));
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  let activeAnswer: PlanUsage | null = {
    fiveHour: null,
    weekly: { usedPct: 91, resetsAt: '2026-12-05T23:59:59+00:00' },
    models: [{ name: 'Fable', usedPct: 25, resetsAt: '2026-12-05T23:59:59+00:00' }],
    modelWindow: 'weekly',
    fetchedAt: '2026-12-05T03:00:00.000Z',
  };
  const prober = createAccountQuotaProber({ probeActiveClaude: async () => activeAnswer });

  const snap: ProviderCredentialSnapshot = {
    provider: 'claude',
    email: 'max@test.com',
    keychainSecret: JSON.stringify({
      claudeAiOauth: {
        accessToken: 'sk-ant-oat01-demo',
        refreshToken: 'sk-ant-ort01-demo',
        subscriptionType: 'max',
        rateLimitTier: 'default_claude_max_20x',
      },
    }),
    credentialsFileRaw: null,
    oauthAccountRaw: null,
    capturedAt: '2026-12-05T03:00:00.000Z',
  };

  try {
    const okRes = await prober.probeAccount({ provider: 'claude', isActive: true, snapshot: snap });
    assert.equal(okRes.ok, true);
    if (okRes.ok) {
      assert.equal(okRes.usage.weekly?.usedPct, 91);
      assert.equal(okRes.usage.models[0]?.name, 'Fable');
      // Plan tier is read from the local snapshot, never fetched.
      assert.equal(okRes.usage.planLabel, 'Max 20x');
      assert.equal(okRes.usage.isPaid, true);
    }

    const resting = await prober.probeAccount({ provider: 'claude', isActive: false, snapshot: snap });
    assert.equal(resting.ok, false);
    assert.equal(!resting.ok && resting.authExpired, undefined); // keeps the account switchable

    activeAnswer = null;
    const down = await prober.probeAccount({ provider: 'claude', isActive: true, snapshot: snap });
    assert.equal(down.ok, false);
    assert.equal(!down.ok && down.authExpired, undefined);

    assert.deepEqual(fetchCalls, []);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('a resting account keeps its last reading through "refresh all" and gets a fresh one once it is switched to', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-resting-'));
  let liveClaude: ProviderCredentialSnapshot | null = null;
  const nowMs = Date.parse('2026-12-09T09:00:00.000Z');
  const usageByEmail: Record<string, PlanUsage> = {
    'a@test.com': makeUsage(40, '2026-12-09T12:00:00.000Z', 30),
    'b@test.com': makeUsage(5, '2026-12-09T13:00:00.000Z', 10),
  };
  const probedEmails: string[] = [];
  const claudeSnap = (email: string): ProviderCredentialSnapshot => ({
    provider: 'claude', email, keychainSecret: `kc-${email}`, credentialsFileRaw: null, oauthAccountRaw: null,
    capturedAt: new Date(nowMs).toISOString(),
  });
  const adapters: Record<'gemini' | 'claude', CredentialAdapter> = {
    gemini: { captureCurrent: async () => null, applySnapshot: async () => {}, clearActiveLocal: async () => {} },
    claude: {
      captureCurrent: async () => liveClaude,
      applySnapshot: async (s) => { liveClaude = s; },
      clearActiveLocal: async () => { liveClaude = null; },
    },
  };
  try {
    const service = createProviderAccountsService({
      metadataStore: createMemoryMetadataStore(),
      vault: createFileSecretVault(tmpDir),
      adapters,
      prober: createAccountQuotaProber({
        // Stands in for the official Claude Code: it only ever sees the signed-in login.
        probeActiveClaude: async () => {
          const email = liveClaude?.email ?? '';
          probedEmails.push(email);
          return usageByEmail[email] ?? null;
        },
      }),
      now: () => new Date(nowMs),
    });
    service.updatePolicy('claude', { refreshCooldownSeconds: 0, minAutoSwitchIntervalMinutes: 0 });

    liveClaude = claudeSnap('b@test.com');
    const b = await service.captureCurrentAccount('claude', { usage: makeUsage(70, '2026-12-09T13:00:00.000Z', 60) });
    liveClaude = claudeSnap('a@test.com');
    const a = await service.captureCurrentAccount('claude', { usage: makeUsage(40, '2026-12-09T12:00:00.000Z', 30) });
    await service.switchAccount('claude', a.account.id);

    const refreshed = await service.refreshAccountsUsage('claude');
    const restingB = refreshed.pool.accounts.find((x) => x.id === b.account.id)!;
    assert.equal(restingB.status, 'ready'); // never marked as logged out
    assert.equal(restingB.usage?.fiveHour?.usedPct, 70); // last reading kept
    assert.deepEqual(probedEmails, ['a@test.com']); // only the signed-in login was asked

    await service.switchAccount('claude', b.account.id);
    service.recordActiveAccountUsage('claude', usageByEmail['b@test.com']); // what the official probe reports after the switch
    const after = service.getPoolView('claude');
    assert.equal(after.accounts.find((x) => x.id === b.account.id)?.usage?.fiveHour?.usedPct, 5);
    assert.equal(after.accounts.find((x) => x.id === a.account.id)?.usage?.fiveHour?.usedPct, 40);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Gemini credential adapter removes stale sibling files and throws when darwin keychain write fails', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-cred-guard-'));
  const store = new Map<string, string>();
  let failKeychainWrite = false;
  const keychain: KeychainAdapter = {
    read: (s, a) => store.get(`${s}:${a ?? ''}`) ?? null,
    write: (s, a, v) => {
      if (failKeychainWrite) return false;
      store.set(`${s}:${a ?? ''}`, v);
      return true;
    },
    remove: (s, a) => store.delete(`${s}:${a ?? ''}`),
  };

  try {
    fs.mkdirSync(path.join(home, '.gemini', 'antigravity-cli'), { recursive: true });
    const oauthFile = path.join(home, '.gemini', 'oauth_creds.json');
    const agyFile = path.join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');
    fs.writeFileSync(oauthFile, JSON.stringify({ refresh_token: 'old-oauth' }));
    fs.writeFileSync(agyFile, JSON.stringify({ token: 'old-agy' }));

    const adapter = createGeminiCredentialAdapter({ homedir: () => home, platform: 'darwin', keychain });
    await adapter.applySnapshot({
      provider: 'gemini',
      email: 'kc-only@example.com',
      keychainSecret: 'go-keyring-base64:eyJpZF90b2tlbl9lbWFpbCI6ImtjLW9ubHlAZXhhbXBsZS5jb20ifQ==',
      oauthCredsRaw: null,
      antigravityTokenRaw: null,
      googleAccountsRaw: null,
      settingsAuthType: 'oauth',
      capturedAt: '2026-12-11T00:00:00.000Z',
    });

    assert.equal(fs.existsSync(oauthFile), false, 'stale oauth_creds.json should be removed when target snapshot has none');
    assert.equal(fs.existsSync(agyFile), false, 'stale antigravity-oauth-token should be removed when target snapshot has none');

    failKeychainWrite = true;
    await assert.rejects(
      () => adapter.applySnapshot({
        provider: 'gemini',
        email: 'kc-fail@example.com',
        keychainSecret: 'go-keyring-base64:eyJ0ZXN0IjoxfQ==',
        oauthCredsRaw: null,
        antigravityTokenRaw: null,
        googleAccountsRaw: null,
        settingsAuthType: 'oauth',
        capturedAt: '2026-12-11T00:00:00.000Z',
      }),
      /Keychain/,
    );
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
