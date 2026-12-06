import assert from 'node:assert/strict';
import test from 'node:test';

import { checkTailscaleIdentity, parseOwnerLogins } from '@/modules/tailscale-auth/index.js';

const policy = { tsHost: 'mac.tail1.ts.net', owners: parseOwnerLogins('Owner@example.com, me@github') };
const good = {
  host: 'mac.tail1.ts.net',
  'x-forwarded-proto': 'https',
  'x-forwarded-for': '100.101.102.103',
  'tailscale-user-login': 'owner@example.com',
};

test('an owner coming through tailscale serve gets in', () => {
  assert.deepEqual(checkTailscaleIdentity(good, policy), { ok: true, login: 'owner@example.com' });
  assert.equal(checkTailscaleIdentity({ ...good, origin: 'https://mac.tail1.ts.net' }, policy).ok, true);
  assert.equal(checkTailscaleIdentity({ ...good, 'x-forwarded-for': 'fd7a:115c:a1e0::2533:a36b' }, policy).ok, true);
  assert.equal(checkTailscaleIdentity({ ...good, 'tailscale-user-login': 'me@github' }, policy).ok, true);
});

test('each failed condition is refused', () => {
  const refused = (extra: Record<string, string | undefined>) => checkTailscaleIdentity({ ...good, ...extra } as never, policy).ok;
  assert.equal(refused({ host: 'localhost:3001' }), false, 'localhost');
  assert.equal(refused({ host: 'evil.example' }), false, 'other host');
  assert.equal(refused({ 'x-forwarded-proto': undefined }), false, 'not via serve');
  assert.equal(refused({ origin: 'https://evil.example' }), false, 'other site');
  assert.equal(refused({ origin: 'http://localhost:3001' }), false, 'localhost page');
  assert.equal(refused({ 'tailscale-funnel-request': '?1' }), false, 'funnel');
  assert.equal(refused({ 'x-forwarded-for': '203.0.113.9' }), false, 'not a tailnet address');
  assert.equal(refused({ 'tailscale-user-login': undefined }), false, 'no identity (tagged device, funnel)');
  assert.equal(refused({ 'tailscale-user-login': '' }), false, 'empty');
  assert.equal(refused({ 'tailscale-user-login': '=?utf-8?q?owner@example.com?=' }), false, 'RFC 2047');
  assert.equal(refused({ 'tailscale-user-login': 'someone-else@example.com' }), false, 'shared-in user');
});

test('nothing gets in without a ts.net name or owners configured', () => {
  assert.equal(checkTailscaleIdentity(good, { tsHost: null, owners: ['owner@example.com'] }).ok, false);
  assert.equal(checkTailscaleIdentity(good, { tsHost: 'mac.tail1.ts.net', owners: [] }).ok, false);
});
