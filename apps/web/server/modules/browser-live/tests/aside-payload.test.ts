import assert from 'node:assert/strict';
import test from 'node:test';

import { AsideAdapter } from '@/modules/browser-live/aside.adapter.js';
import type { AsideMcpClient } from '@/modules/browser-live/aside-mcp.client.js';

// naru (docs/specs/side-view.md §16): Aside cuts a call's printed output at 32 KB, so pictures take another way out.

const LIMIT = 32 * 1024;
const picture = (bytes: number) => Buffer.from(Array.from({ length: bytes }, (_, i) => (i * 31 + (i >> 8)) % 256));

/** A REPL like Aside's: runs the code with its globals, and cuts what it printed at 32 KB. */
function fakeAside(options: { shot: Buffer; tabs?: unknown[]; post?: (url: string, init: { body: Buffer }) => Promise<{ status: number }> }) {
  const shared: Record<string, unknown> = {};
  let calls = 0;
  let longest = 0;
  const page = { screenshot: async () => options.shot, evaluate: async () => ({ w: 1440, h: 900, dpr: 2, title: 'T', url: 'https://example.com/' }), url: () => 'https://example.com/' };
  const client = {
    async repl(code: string) {
      calls += 1;
      const lines: string[] = [];
      const run = new Function('console', 'globalThis', 'getTabByTargetId', 'attachBrowserTab', 'listBrowserTabs', 'fetch', 'sleep', 'AbortSignal', `return (async () => { ${code} })()`);
      await run({ log: (...args: unknown[]) => lines.push(args.join(' ')) }, shared, () => page, async () => page, async () => options.tabs ?? [], options.post ?? fetch, (ms: number) => new Promise((r) => { setTimeout(r, ms).unref(); }), undefined);
      const text = lines.join('\n');
      longest = Math.max(longest, text.length);
      return { text: text.slice(0, LIMIT), isError: false };
    },
    stop() {},
  };
  return { adapter: new AsideAdapter(client as unknown as AsideMcpClient), shared, calls: () => calls, longest: () => longest };
}
const shoot = async (adapter: AsideAdapter) => (await adapter.capture('A'.repeat(32), [{ key: 'full', clip: null }], 70, true)).images.get('full');

test('a small picture is printed, a big one is posted to naru: both arrive whole in one call', async () => {
  for (const size of [5_000, 200_000, 1_100_000]) {
    const shot = picture(size);
    const aside = fakeAside({ shot });
    assert.ok((await shoot(aside.adapter))?.equals(shot), `${size} bytes`);
    assert.equal(aside.calls(), 1);
    assert.ok(aside.longest() < LIMIT);
    aside.adapter.close();
  }
});

test('where the REPL cannot post, the picture comes in pieces, still whole, and posting is not tried again', async () => {
  const shot = picture(200_000);
  let posts = 0;
  const aside = fakeAside({ shot, post: async () => { posts += 1; throw new Error('refused'); } });
  assert.ok((await shoot(aside.adapter))?.equals(shot));
  assert.ok((await shoot(aside.adapter))?.equals(shot));
  assert.equal(posts, 1);
  assert.ok(aside.longest() < LIMIT);
  assert.deepEqual(aside.shared.__naruParts, {});
  aside.adapter.close();
});

test('a picture that did not arrive whole is an error, never shown as the page', async () => {
  const aside = fakeAside({ shot: picture(200_000), post: async (url, init) => fetch(url, { method: 'POST', body: new Uint8Array(init.body.subarray(0, 1000)) }) });
  await assert.rejects(shoot(aside.adapter), /did not arrive whole/);
  aside.adapter.close();
});

test('a long tab list (many tabs, long addresses) is read whole', async () => {
  const tabs = Array.from({ length: 80 }, (_, i) => ({ targetId: String(i).padStart(32, 'A'), title: `탭 ${i}`, url: `https://example.com/${'q'.repeat(900)}${i}`, active: i === 3 }));
  const aside = fakeAside({ shot: picture(10), tabs });
  const listed = await aside.adapter.listTabs();
  assert.equal(listed.length, 80);
  assert.equal(listed[79].title, '탭 79');
  aside.adapter.close();
});

test('the box takes nothing without its secret address', async () => {
  const aside = fakeAside({ shot: picture(200_000), post: async (url, init) => {
    const wrong = await fetch(new URL('/guess/full', url), { method: 'POST', body: 'x' }).then((r) => r.status, () => 0);
    assert.notEqual(wrong, 204);
    assert.equal((await fetch(url).then((r) => r.status, () => 0)) === 204, false);
    return fetch(url, { method: 'POST', body: new Uint8Array(init.body) });
  } });
  assert.ok(await shoot(aside.adapter));
  aside.adapter.close();
});
