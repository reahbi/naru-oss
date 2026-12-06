import assert from 'node:assert/strict';
import test from 'node:test';

import { HubJoinError, joinRemoteComputer } from '@/modules/hub/hub.join.js';

const ORIGIN = 'https://desktop-x.tail1.ts.net';

/** A fake other computer: who it is at /api/computer, and what its identity exchange says. */
function other({ computer, exchange }: { computer: () => Response | Promise<Response>; exchange?: () => Response | Promise<Response> }) {
  return (async (url: string) => {
    if (url === `${ORIGIN}/api/computer`) return computer();
    if (url === `${ORIGIN}/api/auth/tailscale`) return (exchange ?? (() => Response.json({ success: true, token: 'jwt' })))();
    throw new TypeError('fetch failed');
  }) as typeof fetch;
}

async function failure(address: string, fetchImpl: typeof fetch) {
  try {
    await joinRemoteComputer(address, { fetchImpl });
  } catch (error) {
    assert.ok(error instanceof HubJoinError, String(error));
    return error.toJSON();
  }
  assert.fail('expected the join to fail');
}

const NARU = () => Response.json({ id: 'win-1', name: 'DESKTOP', platform: 'win32' });

test('adding a computer: it answers and lets the hub in', async () => {
  const computer = await joinRemoteComputer('Desktop-X.tail1.ts.net', { fetchImpl: other({ computer: NARU }) });
  assert.deepEqual(computer, { id: 'win-1', name: 'DESKTOP', origin: ORIGIN });
});

test('adding a computer: every failure has a plain localized cause and keeps the technical detail', async () => {
  const bad = await failure('desktop-x', other({ computer: NARU }));
  assert.equal(bad.code, 'bad-address');
  assert.match(bad.error, /tailnet name|tailnet 이름/);

  const down = await failure(ORIGIN, (async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); }) as typeof fetch);
  assert.equal(down.code, 'unreachable');
  assert.match(down.error, /Tailscale/);
  assert.match(down.detail, /fetch failed — ECONNREFUSED/);
  assert.doesNotMatch(down.error, /fetch failed|Could not join/);

  const guard = await failure(ORIGIN, other({ computer: () => Response.json({ error: 'Forbidden' }, { status: 403 }) }));
  assert.equal(guard.code, 'not-opened');

  const notNaru = await failure(ORIGIN, other({ computer: () => new Response('<html></html>') }));
  assert.equal(notNaru.code, 'not-naru');

  const unknown = await failure(ORIGIN, other({
    computer: NARU,
    exchange: () => Response.json({ success: false, error: { code: 'TAILSCALE_IDENTITY_REFUSED', message: 'no owner logins configured (NARU_OWNER_LOGINS)' } }, { status: 403 }),
  }));
  assert.equal(unknown.code, 'identity-refused');
  assert.match(unknown.error, /does not recognize this computer|이 컴퓨터를 아직 모릅니다/);
  assert.match(unknown.detail, /NARU_OWNER_LOGINS/);

  const stranger = await failure(ORIGIN, other({
    computer: NARU,
    exchange: () => Response.json({ success: false, error: { code: 'TAILSCALE_IDENTITY_REFUSED', message: 'not an owner of this computer' } }, { status: 403 }),
  }));
  assert.equal(stranger.code, 'not-owner');
  assert.match(stranger.error, /same Tailscale account|같은 Tailscale 계정/);

  const noAccount = await failure(ORIGIN, other({
    computer: NARU,
    exchange: () => Response.json({ success: false, error: { code: 'AUTH_NOT_SET_UP', message: 'Create the login account on this computer first.' } }, { status: 409 }),
  }));
  assert.equal(noAccount.code, 'no-account');

  const exchangeDown = await failure(ORIGIN, other({ computer: NARU, exchange: () => { throw new TypeError('fetch failed'); } }));
  assert.equal(exchangeDown.code, 'unreachable');
});
