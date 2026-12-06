import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SUPPORTED_LOCALES } from '@shared/locales';

const LOCALES_DIR = path.resolve(__dirname, '../locales');
const PLURAL_SUFFIX = /_(zero|one|two|few|many|other)$/;

function flattenKeys(obj: Record<string, unknown>, prefix = ''): Map<string, string> {
  const out = new Map<string, string>();
  for (const [k, v] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      for (const [ck, cv] of flattenKeys(v as Record<string, unknown>, full)) {
        out.set(ck, cv);
      }
    } else if (typeof v === 'string') {
      out.set(full, v);
    }
  }
  return out;
}

function foldPluralBase(keys: Map<string, string>): Map<string, Set<string>> {
  const bases = new Map<string, Set<string>>();
  for (const [key, val] of keys) {
    const base = key.replace(PLURAL_SUFFIX, '');
    const vars = bases.get(base) ?? new Set<string>();
    for (const m of val.matchAll(/\{\{(\w+)\}\}/g)) {
      vars.add(m[1]);
    }
    bases.set(base, vars);
  }
  return bases;
}

describe('i18n locale parity', () => {
  const localeDirs = fs
    .readdirSync(LOCALES_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  const registered = SUPPORTED_LOCALES.map((l) => l.code).sort();

  it('has locale directories matching SUPPORTED_LOCALES exactly', () => {
    expect(localeDirs).toEqual(registered);
  });

  const enFiles = fs
    .readdirSync(path.join(LOCALES_DIR, 'en'))
    .filter((f) => f.endsWith('.json'))
    .sort();

  it('has zero Hangul characters in canonical en locale files', () => {
    const leaks: string[] = [];
    for (const file of enFiles) {
      const text = fs.readFileSync(path.join(LOCALES_DIR, 'en', file), 'utf8');
      const data = JSON.parse(text) as Record<string, unknown>;
      for (const [k, v] of flattenKeys(data)) {
        if (/[가-힣]/.test(v)) {
          leaks.push(`en/${file}:${k} -> ${v}`);
        }
      }
    }
    expect(leaks).toEqual([]);
  });

  for (const locale of SUPPORTED_LOCALES) {
    if (locale.code === 'en') continue;

    describe(`locale "${locale.code}" vs canonical "en"`, () => {
      it('has the exact same namespace files', () => {
        const files = fs
          .readdirSync(path.join(LOCALES_DIR, locale.code))
          .filter((f) => f.endsWith('.json'))
          .sort();
        expect(files).toEqual(enFiles);
      });

      for (const file of enFiles) {
        it(`${file}: matches all keys and interpolation placeholders`, () => {
          const enJson = JSON.parse(
            fs.readFileSync(path.join(LOCALES_DIR, 'en', file), 'utf8')
          ) as Record<string, unknown>;
          const targetJson = JSON.parse(
            fs.readFileSync(path.join(LOCALES_DIR, locale.code, file), 'utf8')
          ) as Record<string, unknown>;

          const enBases = foldPluralBase(flattenKeys(enJson));
          const targetBases = foldPluralBase(flattenKeys(targetJson));

          const missingInTarget = [...enBases.keys()].filter((k) => !targetBases.has(k));
          const extraInTarget = [...targetBases.keys()].filter((k) => !enBases.has(k));

          expect(missingInTarget, `missing keys in ${locale.code}/${file}`).toEqual([]);
          expect(extraInTarget, `extra keys in ${locale.code}/${file}`).toEqual([]);

          const ALLOWED_OMITTED_PLACEHOLDERS = new Set(['chat.json:input.placeholder']);
          const placeholderMismatches: string[] = [];
          for (const [key, enVars] of enBases) {
            const targetVars = targetBases.get(key);
            if (!targetVars) continue;
            const enList = [...enVars].sort().join(',');
            const targetList = [...targetVars].sort().join(',');
            if (enList !== targetList) {
              if (ALLOWED_OMITTED_PLACEHOLDERS.has(`${file}:${key}`) && [...targetVars].every((v) => enVars.has(v))) {
                continue;
              }
              placeholderMismatches.push(`${key}: en=[${enList}] vs ${locale.code}=[${targetList}]`);
            }
          }
          expect(placeholderMismatches, `placeholder mismatch in ${locale.code}/${file}`).toEqual([]);
        });
      }
    });
  }
});
