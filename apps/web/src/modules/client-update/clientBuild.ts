/**
 * naru: which build of the screen this window runs, and which one its server
 * serves now. A window keeps the code it loaded until it reloads, so after a
 * deploy (dist swapped, server restarted) an open window would never show the
 * new screen (2026-11-18, the mailbox button "was not there"). The served
 * index.html names the entry chunk (`assets/index-<hash>.js`); comparing that
 * name with this window's own is enough — no server change, every computer.
 */
const ENTRY = /assets\/index-[\w-]+\.js/;

/** This window's entry chunk and the folder index.html is served from, or null in dev (no hashed entry). */
export function currentBuild(doc: Document = document): { entry: string; base: string } | null {
  const scripts = Array.from(doc.querySelectorAll<HTMLScriptElement>('script[type="module"][src]'));
  for (const script of scripts) {
    const src = new URL(script.src, doc.baseURI);
    const match = src.pathname.match(ENTRY);
    if (match) return { entry: match[0], base: src.pathname.slice(0, match.index) };
  }
  return null;
}

/** The entry chunk the server serves right now, or null when it cannot tell (offline, login page, dev). */
export async function servedEntry(base: string, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  try {
    const response = await fetchImpl(base || '/', { cache: 'no-store', headers: { accept: 'text/html' } });
    if (!response.ok) return null;
    return (await response.text()).match(ENTRY)?.[0] ?? null;
  } catch {
    return null;
  }
}
