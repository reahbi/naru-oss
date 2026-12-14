import { fireEvent, render, screen } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import i18n from '@/modules/i18n/config';
import ComposerModelMenu from '@/modules/chat/composer/ComposerModelMenu';
import type { ProviderModelOption } from '@/shared/types';

// naru (2026-12-11): "Default" in the reasoning list names the level it runs at.
const renderMenu = (option: ProviderModelOption) => {
  render(
    <ComposerModelMenu
      provider="claude"
      effort="default"
      effortOptions={option.effort?.values ?? []}
      onSelectEffort={vi.fn()}
      model={option.value}
      modelOptions={[option]}
      onSelectModel={vi.fn()}
      modelsLoading={false}
    />,
  );
  fireEvent.click(screen.getByRole('button'));
};

const levels = [{ value: 'low' }, { value: 'medium' }, { value: 'high' }, { value: 'xhigh' }];

describe('composer Default effort label', () => {
  beforeAll(async () => {
    await i18n.changeLanguage('ko');
  });

  it('shows the level picked in Settings', () => {
    renderMenu({ value: 'opus', label: 'Opus', effort: { default: 'medium', chosen: 'xhigh', values: levels } });
    expect(screen.getByText('기본값 (xhigh)')).toBeTruthy();
  });

  it("falls back to the maker's default when nothing is picked", () => {
    renderMenu({ value: 'opus', label: 'Opus', effort: { default: 'medium', values: levels } });
    expect(screen.getByText('기본값 (medium)')).toBeTruthy();
  });

  it('stays plain when the level is unknown', () => {
    renderMenu({ value: 'gemini-4-neon', label: 'Gemini 4 Neon', effort: { values: levels } });
    expect(screen.getByText('기본값')).toBeTruthy();
  });
});
