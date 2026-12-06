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
  extractGoogleTokenFromSnapshot,
  parseCloudCodePlanMeta,
  parseCloudCodeQuotaResponse,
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
    const extracted = extractGoogleTokenFromSnapshot(snapA);
    assert.equal(extracted.accessToken, 'acc-live-A');
    assert.equal(extracted.refreshToken, 'ref-live-A');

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

test('parseCloudCodeQuotaResponse parses 5h, weekly, and 3P model buckets with reset timestamps', () => {
  const now = new Date('2026-12-04T08:00:00.000Z');
  const parsed = parseCloudCodeQuotaResponse({
    buckets: [
      { bucketId: 'gemini-5h', remainingFraction: 0.25, resetTime: '2026-12-04T11:30:00Z' },
      { bucketId: 'gemini-weekly', remainingFraction: 0.7, resetTime: '2026-12-09T00:00:00Z' },
      { bucketId: '3p-weekly', remainingFraction: 0.9, resetTime: '2026-12-09T00:00:00Z' },
    ],
  }, now);
  assert.ok(parsed);
  assert.equal(parsed.fiveHour?.usedPct, 75);
  assert.equal(parsed.fiveHour?.resetsAt, '2026-12-04T11:30:00.000Z');
  assert.equal(parsed.weekly?.usedPct, 30);
  assert.equal(parsed.models[0]?.name, 'Claude & GPT');
  assert.equal(parsed.models[0]?.usedPct, 10);

  // Real camelCase `groups[].buckets[]` shape from retrieveUserQuotaSummary when weekly limit is hit
  const exhausted = parseCloudCodeQuotaResponse({
    groups: [
      {
        displayName: 'Gemini Models',
        buckets: [
          {
            bucketId: 'gemini-weekly',
            window: 'weekly',
            resetTime: '2026-12-08T08:07:00Z',
            description: 'You have hit your weekly limit, it refreshes in 3 days, 5 hours.',
            remainingFraction: 0,
          },
          {
            bucketId: 'gemini-5h',
            window: '5h',
            resetTime: '2026-12-05T07:56:31Z',
            description: 'You have hit your weekly limit, the 5-hour limit does not currently apply.',
            disabled: true,
            remainingFraction: 1,
          },
        ],
      },
      {
        displayName: 'Claude and GPT models',
        buckets: [
          { bucketId: '3p-weekly', window: 'weekly', remainingFraction: 1 },
          { bucketId: '3p-5h', window: '5h', remainingFraction: 1 },
        ],
      },
    ],
  }, new Date('2026-12-05T02:53:00.000Z'));
  assert.ok(exhausted);
  assert.equal(exhausted.weekly?.usedPct, 100);
  assert.equal(exhausted.weekly?.resetsAt, '2026-12-08T08:07:00.000Z');
  assert.equal(exhausted.fiveHour, null); // disabled 5h bucket is omitted when weekly is exhausted
  assert.equal(exhausted.models[0]?.name, 'Claude & GPT');
  assert.equal(exhausted.models[0]?.usedPct, 0);

  const walls = extractCooldownsFromUsage('gemini', exhausted, Date.parse('2026-12-05T02:53:00.000Z'));
  assert.equal(walls.gemini_weekly, '2026-12-08T08:07:00.000Z');
  assert.equal(walls.claude_gpt_weekly, undefined);

  // Proto3 fallback in fetchAvailableModels where remainingFraction=0 is omitted
  const protoZero = parseCloudCodeQuotaResponse({
    models: {
      'gemini-4-carbon-low': { quotaInfo: { resetTime: '2026-12-08T08:07:00Z' } },
      'claude-sonnet-5-5-low': { quotaInfo: { remainingFraction: 1, resetTime: '2026-12-05T07:56:30Z' } },
    },
  }, new Date('2026-12-05T02:53:00.000Z'));
  assert.ok(protoZero);
  assert.equal(protoZero.fiveHour?.usedPct, 100);
  assert.equal(protoZero.fiveHour?.resetsAt, '2026-12-08T08:07:00.000Z');
  assert.equal(protoZero.models[0]?.usedPct, 0);

  // Per-account plan tier parsing for Gemini (loadCodeAssist) & Claude (OAuth snapshot)
  assert.deepEqual(
    parseCloudCodePlanMeta({ currentTier: { id: 'free-tier' }, paidTier: { id: 'g1-ultra-lite-tier', name: 'Google AI Ultra' } }),
    { planTier: 'ai_ultra', planLabel: 'AI Ultra', isPaid: true },
  );
  assert.deepEqual(
    parseCloudCodePlanMeta({ currentTier: { id: 'free-tier' }, paidTier: { id: 'g1-pro-tier', name: 'Google AI Pro' } }),
    { planTier: 'ai_pro', planLabel: 'AI Pro', isPaid: true },
  );
  assert.deepEqual(
    parseCloudCodePlanMeta({ currentTier: { id: 'free-tier', name: 'Antigravity' } }),
    { planTier: 'free', planLabel: 'Free', isPaid: false },
  );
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
        fetchFn: (async () => new Response('{}', { status: 404 })) as typeof fetch,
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
        fetchFn: (async () => new Response('{}', { status: 404 })) as typeof fetch,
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

    // 2. Second automatic switch 2 minutes later is blocked by safety guard
    nowMs += 2 * 60_000;
    const rot2 = await service.rotateAfterLimit({
      provider: 'gemini',
      model: 'gemini-4-neon-high',
      resetsAtMs: nowMs + 3_600_000,
      swapsSoFar: 1,
    });
    assert.equal(rot2.rotated, false);
    if (!rot2.rotated) {
      assert.equal(rot2.reason, 'switch_cooldown_guard');
    }

    // 3. Explicit manual switch is NOT blocked by the auto-switch guard
    const manual = await service.switchAccount('gemini', a3.account.id);
    assert.equal(manual.switched, true);
    assert.equal(service.getActiveAccount('gemini')?.id, a3.account.id);

    // 4. Advance past 10 minutes -> auto-switch works again
    await service.switchAccount('gemini', a2.account.id);
    nowMs += 9 * 60_000; // total 11 min after rot1
    const rot3 = await service.rotateAfterLimit({
      provider: 'gemini',
      model: 'gemini-4-neon-high',
      resetsAtMs: nowMs + 3_600_000,
      swapsSoFar: 0,
    });
    assert.equal(rot3.rotated, true);
    if (rot3.rotated) {
      assert.equal(rot3.toAccountId, a3.account.id);
    }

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

test('Claude prober uses direct OAuth usage API with plan tier and avoids false auth_expired on refreshable 401', async () => {
  let mode: 'ok' | 'expired_401' = 'ok';
  const prober = createAccountQuotaProber({
    now: () => new Date('2026-12-05T03:00:00.000Z'),
    probeIsolatedClaude: async () => null,
    fetchFn: (async () => {
      if (mode === 'expired_401') {
        return new Response('{"error":"unauthorized"}', { status: 401 });
      }
      return new Response(JSON.stringify({
        five_hour: null,
        seven_day: { utilization: 91.0, resets_at: '2026-12-05T23:59:59+00:00' },
        limits: [
          {
            kind: 'weekly_scoped',
            percent: 25,
            resets_at: '2026-12-05T23:59:59+00:00',
            scope: { model: { display_name: 'Fable' } },
          },
        ],
      }), { status: 200 });
    }) as typeof fetch,
  });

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

  const okRes = await prober.probeAccount({ provider: 'claude', isActive: false, snapshot: snap });
  assert.equal(okRes.ok, true);
  if (okRes.ok) {
    assert.equal(okRes.usage.fiveHour, null);
    assert.equal(okRes.usage.weekly?.usedPct, 91);
    assert.equal(okRes.usage.weekly?.resetsAt, '2026-12-05T23:59:59+00:00');
    assert.equal(okRes.usage.models[0]?.name, 'Fable');
    assert.equal(okRes.usage.models[0]?.usedPct, 25);
    assert.equal(okRes.usage.planLabel, 'Max 20x');
    assert.equal(okRes.usage.isPaid, true);
  }

  mode = 'expired_401';
  const expiredRes = await prober.probeAccount({ provider: 'claude', isActive: false, snapshot: snap });
  assert.equal(expiredRes.ok, false);
  if (!expiredRes.ok) {
    assert.equal(expiredRes.authExpired, false);
  }
});
