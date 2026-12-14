import React from 'react';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import '@/modules/i18n';
import MessageComponent from '@/modules/chat/transcript/MessageComponent';
import { UiPreferencesProvider } from '@/shared/context/UiPreferencesContext';
import type { ChatMessage } from '@/shared/types';

const waiting: ChatMessage = {
  type: 'user',
  content: 'one more thing',
  timestamp: '2026-12-12T04:20:02.000Z',
  awaitingRead: true,
};

const waitingLabel = (provider: string) => {
  const { container, unmount } = render(
    <UiPreferencesProvider>
      <MessageComponent message={waiting} prevMessage={null} createDiff={() => []} provider={provider} />
    </UiPreferencesProvider>,
  );
  const text = container.querySelector('[data-naru="steer-waiting"]')?.textContent;
  unmount();
  return text;
};

describe('the waiting-to-read note on a queued message', () => {
  it('names the AI the conversation is with, not always Claude', () => {
    expect(waitingLabel('gemini')).toMatch(/^Gemini /);
    expect(waitingLabel('codex')).toMatch(/^Codex /);
    expect(waitingLabel('claude')).toMatch(/^Claude /);
  });
});
