import fs from 'node:fs';

/**
 * naru (naru-kit §6.5 ⑧): read and add keys in apps/web/.env the way
 * server/load-env.ts reads it (`KEY=value` lines, `#` comments). Writing keeps
 * every other line, the file's line endings and its permissions.
 */

const LINE = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/;

function unquote(value: string): string {
  const trimmed = value.trim();
  return /^(['"]).*\1$/.test(trimmed) ? trimmed.slice(1, -1) : trimmed;
}

export function parseEnvText(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    if (line.trim().startsWith('#')) continue;
    const match = LINE.exec(line);
    // load-env.ts keeps the first value of a key.
    if (match && !(match[1] in values)) values[match[1]] = unquote(match[2]);
  }
  return values;
}

export function readEnvFile(file: string): Record<string, string> {
  try {
    return parseEnvText(fs.readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

/**
 * Sets each key in `updates` to its value: an existing line for the key is
 * rewritten in place (its first one; later duplicates are dropped), a missing
 * key is appended. Returns the new text, or the same text when nothing changed.
 */
export function setEnvKeys(text: string, updates: Record<string, string>): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.length ? text.split(/\r?\n/) : [];
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  const written = new Set<string>();
  const out: string[] = [];
  for (const line of lines) {
    const match = line.trim().startsWith('#') ? null : LINE.exec(line);
    const key = match?.[1];
    if (key && key in updates) {
      if (written.has(key)) continue;
      written.add(key);
      out.push(`${key}=${updates[key]}`);
      continue;
    }
    out.push(line);
  }
  for (const [key, value] of Object.entries(updates)) {
    if (!written.has(key)) out.push(`${key}=${value}`);
  }
  const next = out.join(eol) + eol;
  return next === text ? text : next;
}

/** Writes the keys into the file (created owner-only when missing). True when the file changed. */
export function writeEnvKeys(file: string, updates: Record<string, string>): boolean {
  let before = '';
  let exists = true;
  try {
    before = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    exists = false;
  }
  const after = setEnvKeys(before, updates);
  if (exists && after === before) return false;
  // Writing into the existing file (not a rename) keeps its mode and, on Windows, its ACL.
  fs.writeFileSync(file, after, exists ? { encoding: 'utf8' } : { encoding: 'utf8', mode: 0o600 });
  return true;
}
