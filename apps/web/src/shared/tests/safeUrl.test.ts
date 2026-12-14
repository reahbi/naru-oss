import { expect, test } from 'vitest';

import { safeHttpUrl } from '@/shared/safeUrl';

test('safeHttpUrl: web addresses pass, everything else is no link', () => {
  expect(safeHttpUrl('https://example.com/card/123?a=1#x')).toBe('https://example.com/card/123?a=1#x');
  expect(safeHttpUrl('  http://localhost:5173/  ')).toBe('http://localhost:5173/');
  expect(safeHttpUrl('HTTPS://Example.com')).toBe('https://example.com/');
  for (const bad of [
    'javascript:alert(1)',
    ' JavaScript:alert(1)',
    'java\tscript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'file:///etc/passwd',
    'blob:https://example.com/abc',
    'vbscript:x',
    'ms-settings:x',
    '/relative/path',
    'example.com',
    '',
    '   ',
    null,
    undefined,
    42,
  ]) expect(safeHttpUrl(bad), String(bad)).toBeNull();
});
