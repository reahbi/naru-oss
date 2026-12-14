import assert from 'node:assert/strict';

import { render } from '@testing-library/react';
import { test, vi } from 'vitest';

vi.mock('@/modules/command-palette', () => ({
  usePaletteOps: () => ({ openFileInEditor: vi.fn(), openDirectory: vi.fn() }),
}));

const { Markdown } = await import('@/modules/chat/transcript/Markdown');

test('renders <br> tags inside GFM table cells as real line breaks, not literal text', () => {
  const md = [
    '| 구분 | 내용 |',
    '| --- | --- |',
    '| 큰 화면 | • 첫 줄<br>• 둘째 줄<br/>• 셋째 줄<br />• 넷째 줄 |',
  ].join('\n');

  const { container } = render(<Markdown>{md}</Markdown>);
  const td = container.querySelectorAll('tbody td')[1];

  assert.ok(td, 'table cell rendered');
  assert.equal(td.querySelectorAll('br').length, 3, 'all <br> variants converted to <br> elements');
  assert.ok(!td.textContent?.includes('<br'), 'no literal <br> text leaked');
});

test('keeps <br> literal inside inline code and fenced code blocks', () => {
  const md = [
    '| 구분 | 예시 |',
    '| --- | --- |',
    '| 인라인 | `<br>` 은 그대로 |',
    '',
    '```html',
    'a<br>b',
    '```',
  ].join('\n');

  const { container } = render(<Markdown>{md}</Markdown>);
  const cellCode = container.querySelector('tbody td code');

  assert.equal(cellCode?.textContent, '<br>');
  assert.equal(container.querySelectorAll('tbody td br').length, 0);
});

test('does not execute or render arbitrary raw HTML tags as DOM elements', () => {
  const md = '| 구분 | 값 |\n| --- | --- |\n| 안전 | <script>alert(1)</script><img src=x onerror=alert(1)> |';

  const { container } = render(<Markdown>{md}</Markdown>);

  assert.equal(container.querySelectorAll('script').length, 0);
  assert.equal(container.querySelectorAll('img').length, 0);
});

test('tables opt out of max-width capping and headings keep distinct hierarchy classes', () => {
  const md = '---\n\n### 소제목\n\n#### 작은 제목\n\n| A | B |\n| --- | --- |\n| 1 | 2 |';

  const { container } = render(<Markdown>{md}</Markdown>);
  const table = container.querySelector('table');
  const h3 = container.querySelector('h3');
  const h4 = container.querySelector('h4');

  assert.ok(table?.className.includes('max-w-none'));
  assert.ok(h3?.className.includes('mt-[1.35em]'));
  assert.ok(h4?.className.includes('text-[1.08em]'));
});
