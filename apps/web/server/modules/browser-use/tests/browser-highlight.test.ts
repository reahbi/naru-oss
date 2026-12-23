import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test, { after, before } from 'node:test';

import {
  DEFAULT_HIGHLIGHT_DURATION_MS,
  MAX_HIGHLIGHT_DURATION_MS,
  MAX_HIGHLIGHT_LABEL_LENGTH,
  MIN_HIGHLIGHT_DURATION_MS,
  highlightInPage,
  normalizeHighlightDuration,
  normalizeHighlightLabel,
} from '@/modules/browser-use/browser-highlight.js';
import { findChromeExecutable } from '@/modules/browser-use/naru-chrome.runtime.js';

const require = createRequire(import.meta.url);

test('normalizeHighlightDuration clamps positive durations and preserves 0 for persistent highlights', () => {
  assert.equal(normalizeHighlightDuration(undefined), DEFAULT_HIGHLIGHT_DURATION_MS);
  assert.equal(normalizeHighlightDuration(0), 0);
  assert.equal(normalizeHighlightDuration(-100), 0);
  assert.equal(normalizeHighlightDuration(500), MIN_HIGHLIGHT_DURATION_MS);
  assert.equal(normalizeHighlightDuration(500_000), MAX_HIGHLIGHT_DURATION_MS);
  assert.equal(normalizeHighlightDuration(12_345.6), 12_346);
});

test('normalizeHighlightLabel trims whitespace and caps length', () => {
  assert.equal(normalizeHighlightLabel(undefined), null);
  assert.equal(normalizeHighlightLabel('   \n\t  '), null);
  assert.equal(normalizeHighlightLabel('  여기를   누르세요  '), '여기를 누르세요');
  assert.equal(normalizeHighlightLabel('a'.repeat(300))?.length, MAX_HIGHLIGHT_LABEL_LENGTH);
});

test('highlightInPage validates missing target when clear is not set', async () => {
  await assert.rejects(
    () => highlightInPage({}, {}),
    /Provide selector, text, x\/y coordinates, or clear: true/,
  );
});

describeRealBrowserTests();

function describeRealBrowserTests() {
  let playwright: any = null;
  try {
    playwright = require('playwright-core');
  } catch {
    playwright = null;
  }
  const executable = playwright ? findChromeExecutable(playwright) : null;
  if (!playwright || !executable) return;

  let browser: any = null;
  let page: any = null;

  before(async () => {
    browser = await playwright.chromium.launch({
      headless: true,
      executablePath: executable.path,
    });
    const context = await browser.newContext({ viewport: { width: 900, height: 600 } });
    page = await context.newPage();
    await page.setContent(`
      <!doctype html>
      <html>
        <head>
          <meta http-equiv="Content-Security-Policy" content="require-trusted-types-for 'script'">
          <style>
            body { margin: 0; font-family: sans-serif; height: 2200px; }
            #save-btn { position: absolute; left: 60px; top: 80px; width: 140px; height: 42px; }
            #below-fold { position: absolute; left: 80px; top: 1500px; width: 160px; height: 44px; }
          </style>
        </head>
        <body>
          <button id="save-btn" type="button"><span id="save-label">저장하기</span></button>
          <button id="below-fold" type="button">아래 버튼</button>
          <script>
            window.__clicks = [];
            document.getElementById('save-btn').addEventListener('click', () => window.__clicks.push('save'));
            document.getElementById('below-fold').addEventListener('click', () => window.__clicks.push('below'));
          </script>
        </body>
      </html>
    `);
  });

  after(async () => {
    await browser?.close().catch(() => undefined);
  });

  test('real Chromium (Trusted Types CSP): highlights by selector/text/coords, appends numbered steps, clicks straight through, and cleans up on click/Escape/clear', async () => {
    // 1. Highlight by visible text -> snaps from inner <span> to interactive <button>
    const byText = await highlightInPage(page, { text: '저장하기', label: '여기를 누르세요', durationMs: 0 });
    assert.equal(byText.activeCount, 1);
    assert.equal(byText.target?.tag, 'button');
    assert.equal(byText.target?.label, '여기를 누르세요');
    assert.equal(byText.target?.rect.width, 140);
    assert.equal(await page.locator('naru-ai-guide').count(), 1);

    // 2. Append a coordinate highlight -> 2 active items with numbered badges
    const byCoords = await highlightInPage(page, { x: 320, y: 180, label: '2단계 위치', append: true, durationMs: 0 });
    assert.equal(byCoords.activeCount, 2);
    assert.equal(byCoords.target?.index, 2);
    assert.equal(byCoords.target?.tag, null);

    // 3. Clicking the highlighted button passes straight through (non-blocking) AND auto-dismisses that highlight
    await page.click('#save-btn');
    await page.waitForTimeout(220);
    assert.deepEqual(await page.evaluate(() => (globalThis as any).__clicks), ['save']);
    const remaining = await page.evaluate(() => (globalThis as any)[Symbol.for('naru.aiGuide.v1')]?.items?.length ?? 0);
    assert.equal(remaining, 1, 'clicking the highlighted target dismisses only that highlight');

    // 4. Escape clears remaining highlights and removes <naru-ai-guide> host cleanly
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('naru-ai-guide').count(), 0);

    // 5. Off-screen element scrolls into view automatically before highlighting
    const below = await highlightInPage(page, { selector: '#below-fold', label: '스크롤된 버튼', durationMs: 0 });
    assert.equal(below.activeCount, 1);
    assert.ok((below.target?.rect.y ?? -1) >= 0 && (below.target?.rect.y ?? 9999) < 600, 'scrolled into viewport');

    // 6. Explicit clear removes overlay
    const cleared = await highlightInPage(page, { clear: true });
    assert.equal(cleared.cleared, true);
    assert.equal(cleared.activeCount, 0);
    assert.equal(await page.locator('naru-ai-guide').count(), 0);
  });
}
