import type { BrowserTab } from './aside.adapter.js';
import { AsideMcpClient, LIVE_CALL_TIMEOUT_MS } from './aside-mcp.client.js';

/** Resolve once, before publishing a request. A typo must never select an unrelated active tab. */
export function loginTab(tabs: BrowserTab[], raw: string): BrowserTab | null {
  const hint = raw.trim().replace(/^tab:/, '');
  const only = (matches: BrowserTab[]) => matches.length === 1 ? matches[0] : null;
  if (!hint) return only(tabs.filter(t => t.active));
  const id = hint.split(/\s+/)[0];
  const exact = tabs.find(t => t.id === id);
  if (exact) return exact;
  if (/^[a-f\d]{8,32}$/i.test(id)) {
    return only(tabs.filter(t => t.id.toUpperCase().startsWith(id.toUpperCase())));
  }
  if (hint !== id || !hint.includes('.') && !hint.includes('/')) return null;
  const exactUrl = tabs.filter(t => t.url === hint);
  if (exactUrl.length) return only(exactUrl);
  if (/^https?:\/\//i.test(hint)) return null;
  return only(tabs.filter(t => {
    try {
      const url = new URL(t.url);
      return hint.startsWith('/') ? url.pathname === hint : url.host === hint || url.host + url.pathname === hint;
    } catch { return false; }
  }));
}

/** Old cards also saved a URL after the ID. A GET at that URL cannot restore a POST or window.opener. */
export function savedLoginTab(tabs: BrowserTab[], raw: string | null): BrowserTab | null {
  const id = raw?.trim().split(/\s+/)[0]?.replace(/^tab:/, '');
  if (!id) return null;
  if (/^https?:\/\//i.test(id)) {
    const matches = tabs.filter(t => t.url === id);
    return matches.length === 1 ? matches[0] : null;
  }
  return tabs.find(t => t.id === id) ?? null;
}

type Client = Pick<AsideMcpClient, 'repl' | 'stop'>;

/**
 * Aside closes the owning AI's tabs at the end of a turn. Its public handOff moves
 * the actual tab to the user's strip. A handed-off REPL can no longer drive other
 * tabs, so never use the shared capture REPL for this. No URLs leave the probe.
 */
export async function preserveLoginTab(
  tab: BrowserTab, opener: BrowserTab | null, sessionTabIds: string[],
  clientFactory: () => Client = () => new AsideMcpClient(),
): Promise<void> {
  const client = clientFactory();
  const keep = async (connection: Client, id: string) => {
    const result = await connection.repl(`await (async () => {
      const id = ${JSON.stringify(id)};
      const p = getTabByTargetId(id) || await attachBrowserTab(id);
      if (!p || p.targetId !== id) return;
      await handOff(p, { reason: 'naru login' });
      console.log('NARU_KEPT:' + id);
    })()`, 'naru: preserve login tab', LIVE_CALL_TIMEOUT_MS);
    if (result.isError || !result.text.split('\n').some(line => line.trim() === 'NARU_KEPT:' + id)) {
      throw new Error('Aside could not keep the login tab open.');
    }
  };
  try {
    // Cross-origin referrers can be origin-only. Infer only from this conversation,
    // and require an explicit openerTab if several pages could be the parent.
    const result = await client.repl(`await (async () => {
      const id = ${JSON.stringify(tab.id)};
      const p = getTabByTargetId(id) || await attachBrowserTab(id);
      if (!p || p.targetId !== id) return;
      const source = await p.evaluate(() => window.opener && !window.opener.closed ? document.referrer : null);
      if (source === null) return console.log('NARU_PARENT:none');
      const candidates = new Set(${JSON.stringify(sessionTabIds)});
      const matches = (await listBrowserTabs()).filter(t => {
        if (!source || !candidates.has(t.targetId) || t.targetId === id) return false;
        try {
          const url = new URL(t.url);
          url.hash = '';
          return url.href === source || url.origin + '/' === source;
        } catch { return false; }
      });
      console.log('NARU_PARENT:' + (matches.length === 1 ? matches[0].targetId : 'unknown'));
    })()`, 'naru: identify login popup', LIVE_CALL_TIMEOUT_MS);
    const parent = /^NARU_PARENT:(none|unknown|[a-f\d]{32})\s*$/im.exec(result.text)?.[1];
    if (result.isError || !parent) throw new Error('Login tab unavailable.');
    const parentId = opener?.id ?? (parent === 'none' ? null : parent);
    if (parentId === 'unknown' || parentId === tab.id) throw new Error('The popup needs its openerTab.');
    if (parentId) {
      const other = clientFactory();
      try { await keep(other, parentId); } finally { other.stop(); }
    }
    await keep(client, tab.id);
  } finally { client.stop(); }
}
