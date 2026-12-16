import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';

import {
  OWNER_MAX_ENTRIES,
  OWNER_TTL_MS,
  findAssetOwner,
  forgetAssetOwner,
  forgetAssetOwners,
  rememberOwner,
  rememberedOwner,
} from '@/modules/hub/hub.asset-owners.js';
import type { RemoteComputer } from '@/modules/hub/hub.registry.js';

/**
 * naru (specs/file-transfer.md P3): the hub used to HEAD every computer in turn
 * with an eight-second timeout before fetching an asset, once per photo. A
 * sleeping computer delayed everything behind it.
 */
const computer = (id: string): RemoteComputer => ({ id, origin: `https://${id}.tail.ts.net`, name: id } as RemoteComputer);
const MAC = computer('mac');
const WIN = computer('win');
const RM = computer('rm');
const ALL = [MAC, WIN, RM];

beforeEach(() => {
  forgetAssetOwners();
});

test('the probes run together, so one dead computer does not hold up the rest', async () => {
  const started: string[] = [];
  let resolveSlow: (() => void) | null = null;
  const slow = new Promise<void>((resolve) => { resolveSlow = resolve; });

  const owner = await findAssetOwner(ALL, async (candidate) => {
    started.push(candidate.id);
    // The first computer never answers until we let it.
    if (candidate.id === 'mac') {
      await slow;
      return false;
    }
    return candidate.id === 'win';
  });

  assert.equal(owner?.id, 'win');
  // All three were asked before any of them answered — that is the point.
  assert.deepEqual(started.sort(), ['mac', 'rm', 'win']);
  (resolveSlow as (() => void) | null)?.();
});

test('nobody having it resolves to null rather than throwing', async () => {
  assert.equal(await findAssetOwner(ALL, async () => false), null);
  // A probe that blows up counts as "not here", not as a failed lookup.
  assert.equal(await findAssetOwner(ALL, async () => { throw new Error('offline'); }), null);
});

test('the answer is remembered, so the next request probes nothing', async () => {
  let probes = 0;
  const probe = async (candidate: RemoteComputer) => { probes += 1; return candidate.id === 'rm'; };

  const first = await findAssetOwner(ALL, probe);
  rememberOwner('uuid-shot.png', first!.id);
  assert.equal(probes, 3);

  assert.equal(rememberedOwner('uuid-shot.png', ALL)?.id, 'rm');
  assert.equal(probes, 3, 'a remembered owner must not probe again');
});

test('a remembered owner is dropped once it ages out', () => {
  const now = Date.now();
  rememberOwner('uuid-shot.png', 'win', now);

  assert.equal(rememberedOwner('uuid-shot.png', ALL, now + OWNER_TTL_MS - 1)?.id, 'win');
  assert.equal(rememberedOwner('uuid-shot.png', ALL, now + OWNER_TTL_MS + 1), null);
  // Expiry also forgets it, so the stale entry cannot come back.
  assert.equal(rememberedOwner('uuid-shot.png', ALL, now), null);
});

test('a computer removed from the hub stops being an answer', () => {
  rememberOwner('uuid-shot.png', 'rm');
  assert.equal(rememberedOwner('uuid-shot.png', [MAC, WIN]), null);
  // Forgotten for good, not just skipped this once.
  assert.equal(rememberedOwner('uuid-shot.png', ALL), null);
});

test('forgetting one entry leaves the others alone', () => {
  rememberOwner('a.png', 'mac');
  rememberOwner('b.png', 'win');
  forgetAssetOwner('a.png');
  assert.equal(rememberedOwner('a.png', ALL), null);
  assert.equal(rememberedOwner('b.png', ALL)?.id, 'win');
});

test('the map is capped, and a hit keeps an entry from being the next evicted', () => {
  for (let index = 0; index < OWNER_MAX_ENTRIES; index += 1) {
    rememberOwner(`asset-${index}.png`, 'mac');
  }
  // Touch the oldest so it moves to the back of the queue.
  rememberOwner('asset-0.png', 'mac');
  rememberOwner('one-too-many.png', 'win');

  assert.equal(rememberedOwner('asset-0.png', ALL)?.id, 'mac');
  assert.equal(rememberedOwner('asset-1.png', ALL), null, 'the oldest untouched entry is the one dropped');
  assert.equal(rememberedOwner('one-too-many.png', ALL)?.id, 'win');
});
