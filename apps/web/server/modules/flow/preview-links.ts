/**
 * naru (M11, docs/specs/everyday-flow.md §5.8): the results a turn points at.
 *
 * A reply that names a deploy or preview address ("https://foo.pages.dev")
 * gets a chip under its turn line. Only hosts on a short list count — a
 * reference link to docs or a GitHub issue is not a result. The list is the
 * common static hosts, and the user can add domains in
 * 설정 > 작업 (`previewDomains` of the flow settings).
 */

/**
 * Hosts that count without any setting: Cloudflare Pages, Vercel, Netlify. The tailnet (`ts.net`) was
 * one until 2026-11-04: on real data its chips were the NAS and the computers, not previews, and the
 * user asked to drop it. Anyone who wants it adds `ts.net` in 설정 > 작업.
 */
export const DEFAULT_PREVIEW_DOMAINS: readonly string[] = ['pages.dev', 'vercel.app', 'netlify.app'];
/** §5.8: at most this many per turn. */
export const LINKS_MAX = 3;
/** How many domains the user may add. */
export const PREVIEW_DOMAINS_MAX = 20;

const URL_PATTERN = /\bhttps?:\/\/[^\s<>"'`()[\]{}|\\^]+/gi;
/** Sentence punctuation glued to the end of an address in prose or markdown. */
const TRAILING = /[.,;:!?…。、，）」』*_~]+$/u;
const DOMAIN = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * A domain as the user typed it ("*.example.com", "https://example.com/", ".Example.com")
 * reduced to "example.com", or null when it is not a host name.
 */
export function normalizeDomain(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  let domain = value.trim().toLowerCase();
  domain = domain.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  domain = domain.split(/[/?#]/)[0] ?? '';
  domain = domain.replace(/:\d+$/, '').replace(/^\*?\.+/, '').replace(/\.+$/, '');
  return domain && DOMAIN.test(domain) ? domain : null;
}

/** The user's extra domains, cleaned, without duplicates or the defaults. */
export function normalizeDomainList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  for (const item of value) {
    const domain = normalizeDomain(item);
    if (domain && !DEFAULT_PREVIEW_DOMAINS.includes(domain)) seen.add(domain);
    if (seen.size >= PREVIEW_DOMAINS_MAX) break;
  }
  return [...seen];
}

function hostMatches(host: string, domains: readonly string[]): boolean {
  return domains.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

/**
 * Stored links kept only while their host is still on the list — so dropping a domain (the
 * tailnet default, or one the user removes) takes effect on turns already logged, not only new ones.
 */
export function keepPreviewLinks(links: readonly string[], domains: readonly string[] = DEFAULT_PREVIEW_DOMAINS): string[] {
  return links.filter((link) => {
    try {
      return hostMatches(new URL(link).hostname.toLowerCase(), domains);
    } catch {
      return false;
    }
  });
}

/** The preview addresses in one piece of text, in order, without duplicates. */
export function previewLinksIn(text: string, domains: readonly string[] = DEFAULT_PREVIEW_DOMAINS): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(URL_PATTERN)) {
    // Parentheses end the match, so a markdown link `[x](https://…)` gives just the address.
    let candidate = match[0].replace(TRAILING, '');
    let url: URL;
    try {
      url = new URL(candidate);
    } catch {
      continue;
    }
    const host = url.hostname.toLowerCase();
    if (!hostMatches(host, domains)) continue;
    // `https://foo.pages.dev/` and `https://foo.pages.dev` are the same result.
    candidate = url.pathname === '/' && !url.search && !url.hash ? `${url.protocol}//${url.host}` : url.toString();
    if (!found.includes(candidate)) found.push(candidate);
  }
  return found;
}

export type LinkCollector = { add: (text: string) => void; links: () => string[] };

/**
 * Gathers a turn's addresses reply by reply. When a turn names more than
 * LINKS_MAX, the last ones win: a turn that deploys again ends on the address
 * that is live now.
 */
export function createLinkCollector(domains: readonly string[] = DEFAULT_PREVIEW_DOMAINS): LinkCollector {
  const all: string[] = [];
  return {
    add(text: string) {
      if (!text.includes('://')) return;
      for (const link of previewLinksIn(text, domains)) {
        const known = all.indexOf(link);
        if (known >= 0) all.splice(known, 1);
        all.push(link);
      }
    },
    links: () => all.slice(-LINKS_MAX),
  };
}
