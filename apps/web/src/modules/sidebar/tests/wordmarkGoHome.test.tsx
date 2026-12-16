import assert from 'node:assert/strict';

import { fireEvent, render } from '@testing-library/react';
import type { TFunction } from 'i18next';
import { test, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import SidebarHeader from '@/modules/sidebar/SidebarHeader';

/**
 * The first screen (the ink landscape and the day's sessions) shows only while
 * nothing is picked, so the wordmark is the way back to it from any project.
 */

const look = vi.hoisted(() => ({ sumuk: true }));
vi.mock('@/shared/context/UiStyleContext', () => ({
  useIsSumuk: () => look.sumuk,
  useScenes: () => ({ wordmark: look.sumuk ? 'brush' : 'tile' }),
  useThemeArt: () => ({ landscape: null, boat: false, character: 'mask' }),
  useThemeIcon: () => null,
  useThemeRunner: () => null,
  useThemeWords: () => ({ voice: look.sumuk ? 'sumuk' : 'plain', word: () => undefined, verses: null }),
}));
vi.mock('@/modules/schedules/SchedulesButton', () => ({ default: () => null }));

const t = ((key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key) as unknown as TFunction;

const renderHeader = (onGoHome: () => void) =>
  render(
    <SidebarHeader
      isPWA={false}
      isMobile={false}
      isLoading={false}
      projectsCount={0}
      runningSessionsCount={0}
      archivedSessionsCount={0}
      isArchivedSessionsLoading={false}
      searchFilter=""
      onSearchFilterChange={() => {}}
      onClearSearchFilter={() => {}}
      searchMode="projects"
      onSearchModeChange={() => {}}
      onRefresh={() => {}}
      isRefreshing={false}
      onCreateProject={() => {}}
      onCollapseSidebar={() => {}}
      onGoHome={onGoHome}
      t={t}
    />,
  );

for (const sumuk of [true, false]) {
  test(`the wordmark goes back to the first screen (${sumuk ? '수묵' : 'stock'} look)`, () => {
    look.sumuk = sumuk;
    const onGoHome = vi.fn();
    const { container, unmount } = renderHeader(onGoHome);

    const wordmarks = container.querySelectorAll<HTMLButtonElement>('button[data-naru-action="go-home"]');
    assert.ok(wordmarks.length > 0, 'the wordmark is a button');
    assert.equal(wordmarks[0].title, 'Back to the first screen');
    assert.equal(wordmarks[0].closest('h1') !== null, true, 'still the page heading');

    fireEvent.click(wordmarks[0]);
    assert.equal(onGoHome.mock.calls.length, 1);
    unmount();
  });
}

test('the brush wordmark shows 나루 in Korean and Naru in English, keeping the same icon', async () => {
  look.sumuk = true;
  await i18n.changeLanguage('ko');
  const koView = renderHeader(() => {});
  assert.equal(koView.container.querySelector('[data-naru="sumuk-wordmark"]')?.textContent?.trim(), '나루');
  assert.ok(koView.container.querySelector('[data-naru="sumuk-mark"]'));
  koView.unmount();

  await i18n.changeLanguage('en');
  const enView = renderHeader(() => {});
  assert.equal(enView.container.querySelector('[data-naru="sumuk-wordmark"]')?.textContent?.trim(), 'Naru');
  assert.ok(enView.container.querySelector('[data-naru="sumuk-mark"]'));
  enView.unmount();
  await i18n.changeLanguage('ko');
});
