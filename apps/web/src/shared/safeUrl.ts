/**
 * naru (docs/specs/security-hardening.md B6): the one check for a link that came from
 * somewhere else (the mailbox, a turn's result, a plugin's manifest). Only a web address
 * is a link: `javascript:`, `data:`, `file:` and anything that does not parse give null,
 * and the caller shows plain text or nothing. The server keeps its own copy in
 * `server/modules/mailbox/mailbox.service.ts` (it cannot import from `src/`).
 */
export function safeHttpUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}
