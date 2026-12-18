import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC_ROOT = path.resolve(__dirname, '../../..');

// Explicit allowlist of frontend files where Korean characters are intentional:
// locale-specific brand wordmarks, Korean locale verses, Hangul language-detection regexes,
// bilingual language selector label, Korean search keywords, and legacy Korean seals,
// and the patterns that read a Korean Windows / macOS terminal's prompts and errors.
const ALLOWED_HANGUL_FILES = new Set([
  'modules/auth/AuthLanguagePicker.tsx',
  'modules/auth/AuthScreenLayout.tsx',
  'modules/flow/YesterdayBriefing.tsx',
  'modules/mailbox/MailboxView.tsx',
  'modules/provider-auth/cliSetupGuide.ts',
  'modules/memory/memoryTags.ts',
  'modules/sidebar/SidebarHeader.tsx',
  'modules/sidebar/utils/projectRail.ts',
  'shared/computerSeal.ts',
  'shared/constants.ts',
  'shared/ui/SumukArt.tsx',
]);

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

function stripComments(source: string): string {
  // Remove block comments and single-line // comments without breaking URLs in strings.
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => {
      const trimmed = line.trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('*')) return '';
      return line.replace(/(^|\s)\/\/.*$/, '');
    })
    .join('\n');
}

describe('i18n Hangul ratchet', () => {
  it('prevents new hardcoded Hangul strings from creeping into frontend source files', () => {
    const violations: string[] = [];
    for (const file of walkSourceFiles(SRC_ROOT)) {
      const rel = path.relative(SRC_ROOT, file).split(path.sep).join('/');
      if (ALLOWED_HANGUL_FILES.has(rel)) continue;
      const stripped = stripComments(fs.readFileSync(file, 'utf8'));
      const lines = stripped.split('\n');
      for (let i = 0; i < lines.length; i += 1) {
        if (/[가-힣]/.test(lines[i])) {
          violations.push(`${rel}:${i + 1}: ${lines[i].trim().slice(0, 100)}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });
});
