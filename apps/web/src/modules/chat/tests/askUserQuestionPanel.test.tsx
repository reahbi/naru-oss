import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import { AskUserQuestionPanel } from '@/modules/chat/tools/InteractiveRenderers/AskUserQuestionPanel';
import { withLiveAnswers } from '@/modules/chat/tools/askAnswers';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { provider?: string }) => (opts?.provider ? `${key}:${opts.provider}` : key),
  }),
}));

describe('AskUserQuestionPanel', () => {
  it('shows the active provider name and submits clicked multi-step answers for Gemini', () => {
    const onDecision = vi.fn();
    render(
      <AskUserQuestionPanel
        request={{
          requestId: 'req-g1',
          toolName: 'AskUserQuestion',
          provider: 'gemini',
          input: {
            questions: [
              { question: 'Pick a color?', options: [{ label: 'Red' }, { label: 'Blue' }] },
              { question: 'Pick fruits?', options: [{ label: 'Apple' }, { label: 'Banana' }], multiSelect: true },
            ],
          },
        }}
        onDecision={onDecision}
      />,
    );

    expect(screen.getByText('chat:misc.askWaiting:Gemini')).toBeTruthy();

    fireEvent.click(screen.getByText('Blue'));
    fireEvent.click(screen.getByRole('button', { name: /chat:misc.askNext/ }));

    fireEvent.click(screen.getByText('Apple'));
    fireEvent.click(screen.getByText('Banana'));
    fireEvent.click(screen.getByRole('button', { name: /chat:misc.askSubmit/ }));

    expect(onDecision).toHaveBeenCalledWith('req-g1', {
      allow: true,
      updatedInput: {
        questions: [
          { question: 'Pick a color?', options: [{ label: 'Red' }, { label: 'Blue' }] },
          { question: 'Pick fruits?', options: [{ label: 'Apple' }, { label: 'Banana' }], multiSelect: true },
        ],
        answers: {
          'Pick a color?': 'Blue',
          'Pick fruits?': 'Apple, Banana',
        },
      },
    });
  });

  it('defaults to Claude label when provider is omitted', () => {
    render(
      <AskUserQuestionPanel
        request={{
          requestId: 'req-c1',
          toolName: 'AskUserQuestion',
          input: { questions: [{ question: 'Continue?', options: [{ label: 'Yes' }] }] },
        }}
        onDecision={vi.fn()}
      />,
    );

    expect(screen.getByText('chat:misc.askWaiting:Claude')).toBeTruthy();
  });
});

describe('withLiveAnswers', () => {
  it('reads structured answers from Gemini live tool_result.toolUseResult', () => {
    const input = { questions: [{ question: 'Pick a color?', options: [{ label: 'Red' }] }] };
    const merged = withLiveAnswers(input, { content: '', toolUseResult: { answers: { 'Pick a color?': 'Red' } } });
    expect(merged).toEqual({
      ...input,
      answers: { 'Pick a color?': 'Red' },
    });
  });
});
