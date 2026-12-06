import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC_ROOT = path.resolve(__dirname, '../../..');
const EN_DIR = path.resolve(__dirname, '../locales/en');
const PLURAL_SUFFIX = /_(zero|one|two|few|many|other)$/;

function walkSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'tests' || entry.name === '__tests__' || entry.name === 'locales') continue;
      out.push(...walkSourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function collectKeys(obj: Record<string, unknown>, prefix = ''): Set<string> {
  const set = new Set<string>();
  for (const [k, v] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      for (const ck of collectKeys(v as Record<string, unknown>, full)) set.add(ck);
    } else {
      set.add(full);
      set.add(full.replace(PLURAL_SUFFIX, ''));
    }
  }
  return set;
}

describe('i18n used keys audit', () => {
  const namespaces = new Map<string, Set<string>>();
  for (const file of fs.readdirSync(EN_DIR)) {
    if (!file.endsWith('.json')) continue;
    const ns = file.replace(/\.json$/, '');
    const data = JSON.parse(fs.readFileSync(path.join(EN_DIR, file), 'utf8')) as Record<string, unknown>;
    namespaces.set(ns, collectKeys(data));
  }

  const files = walkSourceFiles(SRC_ROOT);

  it('every explicit ns:key call in t(...) resolves in canonical en locale', () => {
    const missing: string[] = [];
    const callPattern = /\bt\(\s*['"]([a-zA-Z]+):([a-zA-Z0-9_.-]+)['"]/g;
    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      for (const m of content.matchAll(callPattern)) {
        const [, ns, key] = m;
        const nsKeys = namespaces.get(ns);
        if (!nsKeys) continue;
        if (!nsKeys.has(key)) {
          missing.push(`${path.relative(SRC_ROOT, file)} -> ${ns}:${key}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it('forbids Korean defaultValue fallbacks in t(...) calls', () => {
    const violations: string[] = [];
    const defaultValPattern = /defaultValue\s*:\s*['"`]([^'"`]*[가-힣][^'"`]*)['"`]/g;
    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      for (const m of content.matchAll(defaultValPattern)) {
        violations.push(`${path.relative(SRC_ROOT, file)} -> defaultValue: "${m[1]}"`);
      }
    }
    expect(violations).toEqual([]);
  });
});
