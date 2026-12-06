import assert from 'node:assert/strict';
import test from 'node:test';

import { download, find } from '../theme.find.js';

// naru (docs/specs/theming.md §4.2 — P2): public-domain search, offline with a fake fetch.

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const AIC = {
  data: [
    { id: 1, title: 'Misty Mountains', artist_title: 'William West', image_id: '530189ad-24d4-56c3-40c5-bb36b90ec0af', is_public_domain: true, classification_title: 'ink or chalk wash', thumbnail: { width: 3000, height: 2135 } },
    { id: 2, title: 'Portrait of a Lady', artist_title: 'Someone', image_id: '11111111-2222-3333-4444-555555555555', is_public_domain: true, classification_title: 'painting', thumbnail: { width: 800, height: 1000 } },
    { id: 3, title: 'River at Dusk', artist_title: null, artist_display: 'Unknown Japanese\n19th century', image_id: '22222222-2222-3333-4444-555555555555', is_public_domain: true, classification_title: 'print', thumbnail: { width: 900, height: 1400 } },
    { id: 4, title: 'Modern Work', image_id: '33333333-2222-3333-4444-555555555555', is_public_domain: false },
    { id: 5, title: 'Calligraphy Scroll', image_id: '44444444-2222-3333-4444-555555555555', is_public_domain: true, classification_title: 'calligraphy' },
    { id: 6, title: 'Rain Bridge', image_id: '55555555-2222-3333-4444-555555555555', is_public_domain: true, classification_title: 'print', thumbnail: { width: 2000, height: 1000 } },
  ],
};
const MET_OBJECTS: Record<number, unknown> = {
  10: { objectID: 10, isPublicDomain: true, primaryImage: 'https://images.metmuseum.org/CRDImages/as/original/A.jpg', primaryImageSmall: 'https://images.metmuseum.org/CRDImages/as/web-large/A.jpg', title: 'Under the Wave', artistDisplayName: 'Katsushika Hokusai', objectURL: 'https://www.metmuseum.org/art/collection/search/10', classification: 'Prints', objectName: 'Woodblock print' },
  11: { objectID: 11, isPublicDomain: false, primaryImage: 'https://images.metmuseum.org/x.jpg', title: 'Pine in the misty Mountains' },
  12: { objectID: 12, isPublicDomain: true, primaryImage: '', title: 'No picture' },
  13: { objectID: 13, isPublicDomain: true, primaryImage: 'https://images.metmuseum.org/B.jpg', title: 'Letter to a friend', classification: 'Manuscripts' },
  14: { objectID: 14, isPublicDomain: true, primaryImage: 'https://images.metmuseum.org/C.jpg', title: 'Autumn Moon', artistDisplayName: '', classification: 'Paintings' },
};

function fakeFetch(calls: string[], options: { aicFails?: boolean; metFails?: boolean } = {}) {
  return async (url: string, init?: RequestInit) => {
    calls.push(url);
    const headers = new Headers(init?.headers);
    if (url.startsWith('https://api.artic.edu/')) {
      assert.ok(headers.get('AIC-User-Agent'), 'AIC wants its user-agent header');
      if (options.aicFails) return new Response('<html>Just a moment...</html>', { status: 403, headers: { 'content-type': 'text/html' } });
      const q = new URL(url).searchParams;
      assert.equal(q.get('query[term][is_public_domain]'), 'true');
      return json(AIC);
    }
    if (url.startsWith('https://collectionapi.metmuseum.org/public/collection/v1.1/search')) {
      if (options.metFails) return json({ message: 'down' }, 503);
      assert.equal(new URL(url).searchParams.get('hasImages'), 'true');
      return json({ total: 5, objectIDs: [10, 11, 12, 13, 14] });
    }
    const object = url.match(/\/v1\/objects\/(\d+)$/);
    if (object) return json(MET_OBJECTS[Number(object[1])] ?? {}, MET_OBJECTS[Number(object[1])] ? 200 : 404);
    throw new Error(`unexpected ${url}`);
  };
}

test('find: public domain only, no portraits or lettering, both museums alternating', async () => {
  const calls: string[] = [];
  const results = await find('misty mountains', { fetchImpl: fakeFetch(calls) });
  assert.deepEqual(results.map((r) => r.id), ['aic:1', 'met:10', 'aic:3', 'met:14', 'aic:6']);
  for (const r of results) assert.equal(r.license, 'public domain');
  const first = results[0];
  assert.deepEqual(first, {
    id: 'aic:1', title: 'Misty Mountains', by: 'William West', source: 'aic', license: 'public domain',
    url: 'https://www.artic.edu/artworks/1',
    imageUrl: 'https://www.artic.edu/iiif/2/530189ad-24d4-56c3-40c5-bb36b90ec0af/full/1686,/0/default.jpg',
    previewUrl: 'https://www.artic.edu/iiif/2/530189ad-24d4-56c3-40c5-bb36b90ec0af/full/843,/0/default.jpg',
    width: 3000, height: 2135,
  });
  assert.equal(results[2].by, 'Unknown Japanese');
  assert.equal(results[1].imageUrl, 'https://images.metmuseum.org/CRDImages/as/original/A.jpg');
  assert.equal(results[3].by, 'Unknown');
  assert.ok(calls.some((u) => u.includes('/v1.1/search')), 'the retired /v1/search is not used');
});

test('find: wide pictures first for the first-screen slot, limit respected', async () => {
  const results = await find('river', { slot: 'landscape', limit: 3, fetchImpl: fakeFetch([]) });
  assert.equal(results.length, 3);
  assert.deepEqual(results.map((r) => r.id), ['aic:1', 'met:10', 'aic:6']);
});

test('find: one museum down is fine; both down throws with the reasons', async () => {
  const onlyMet = await find('wave', { fetchImpl: fakeFetch([], { aicFails: true }) });
  assert.ok(onlyMet.length > 0 && onlyMet.every((r) => r.source === 'met'));
  await assert.rejects(find('wave', { fetchImpl: fakeFetch([], { aicFails: true, metFails: true }) }), /picture search failed: .*403.*503/);
  await assert.rejects(find('   ', { fetchImpl: fakeFetch([]) }), /what to look for/);
});

test('download: images only, from the museums only, 25 MB cap with the smaller copy as fallback', async () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  const seen: string[] = [];
  const fetchImpl = async (url: string) => {
    seen.push(url);
    if (url.endsWith('/huge.jpg')) return new Response(new Uint8Array(26 * 1024 * 1024), { headers: { 'content-type': 'image/jpeg' } });
    if (url.endsWith('/huge-declared.jpg')) return new Response(jpeg, { headers: { 'content-type': 'image/jpeg', 'content-length': String(30 * 1024 * 1024) } });
    if (url.endsWith('/page.jpg')) return new Response('<html></html>', { headers: { 'content-type': 'text/html' } });
    if (url.endsWith('/vector.jpg')) return new Response('<svg/>', { headers: { 'content-type': 'image/svg+xml' } });
    return new Response(jpeg, { headers: { 'content-type': 'image/jpeg' } });
  };
  assert.deepEqual(await download({ imageUrl: 'https://images.metmuseum.org/ok.jpg' }, fetchImpl), jpeg);
  await assert.rejects(download({ imageUrl: 'https://images.metmuseum.org/page.jpg' }, fetchImpl), /not a picture \(text\/html/);
  await assert.rejects(download({ imageUrl: 'https://images.metmuseum.org/vector.jpg' }, fetchImpl), /not a picture/);
  await assert.rejects(download({ imageUrl: 'https://images.metmuseum.org/huge.jpg' }, fetchImpl), /25 MB/);
  await assert.rejects(download({ imageUrl: 'https://images.metmuseum.org/huge-declared.jpg' }, fetchImpl), /25 MB/);
  assert.deepEqual(await download({ imageUrl: 'https://images.metmuseum.org/huge.jpg', previewUrl: 'https://images.metmuseum.org/small.jpg' }, fetchImpl), jpeg);
  const before = seen.length;
  await assert.rejects(download({ imageUrl: 'https://evil.example/x.jpg' }, fetchImpl), /only from the museums/);
  await assert.rejects(download({ imageUrl: 'http://images.metmuseum.org/x.jpg' }, fetchImpl), /only from the museums/);
  await assert.rejects(download({ imageUrl: 'file:///etc/passwd' }, fetchImpl), /only from the museums/);
  assert.equal(seen.length, before, 'nothing is fetched from elsewhere');
});
