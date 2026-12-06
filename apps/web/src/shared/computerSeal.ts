/**
 * The one syllable each computer goes by. Keyed by the name the computer reports,
 * so the desktop app and every screen agree. The desktop rail keeps its own copy
 * (electron/naru/hosts.js, which cannot import from the web bundle): change both.
 */
const SEALS: Record<string, string> = {};

/** A computer's seal: the one set on the hub (`custom`), its own syllable, else the first letter of its name. */
export const computerSeal = (name: string, custom?: Record<string, string>): string =>
  custom?.[name] ?? SEALS[name] ?? (Array.from(name.trim())[0] ?? '?').toUpperCase();
