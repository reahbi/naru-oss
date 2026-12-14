import assert from 'node:assert/strict';

import { describe, it } from 'vitest';

import { deriveNextPromptHint } from '@/modules/chat/utils/nextPromptHint';
import type { ChatMessage } from '@/shared/types';

describe('deriveNextPromptHint', () => {
  it('prefers the Claude SDK prompt suggestion when present', () => {
    const hint = deriveNextPromptHint({
      messages: [],
      isLoading: false,
      sdkSuggestion: 'Run the test suite',
      language: 'ko',
    });
    assert.equal(hint, 'Run the test suite');
  });

  it('returns null while loading or disabled', () => {
    assert.equal(
      deriveNextPromptHint({ messages: [], isLoading: true, sdkSuggestion: 'Next step' }),
      null,
    );
    assert.equal(
      deriveNextPromptHint({ messages: [], isLoading: false, sdkSuggestion: 'Next step', enabled: false }),
      null,
    );
  });

  it('suggests executing a plan right after ExitPlanMode', () => {
    const messages: ChatMessage[] = [
      { type: 'user', content: '계획 짜 줘', timestamp: '2026-12-14T00:00:00Z' },
      { type: 'assistant', content: '', isToolUse: true, toolName: 'ExitPlanMode', timestamp: '2026-12-14T00:00:01Z' },
    ];
    assert.equal(deriveNextPromptHint({ messages, isLoading: false, language: 'ko' }), '이 계획대로 진행해 줘');
    assert.equal(deriveNextPromptHint({ messages, isLoading: false, language: 'en' }), 'Go ahead with this plan');
  });

  it('suggests fixing an error when a shell command failed', () => {
    const messages: ChatMessage[] = [
      { type: 'user', content: '테스트 돌려 줘', timestamp: '2026-12-14T00:00:00Z' },
      {
        type: 'assistant',
        content: '',
        isToolUse: true,
        toolName: 'Bash',
        toolResult: { isError: true, content: 'FAIL' },
        timestamp: '2026-12-14T00:00:01Z',
      },
    ];
    assert.equal(deriveNextPromptHint({ messages, isLoading: false, language: 'ko' }), '실패한 원인 확인하고 고쳐 줘');
  });

  it('suggests reviewing and committing after edits without a commit', () => {
    const messages: ChatMessage[] = [
      { type: 'user', content: '고쳐 줘', timestamp: '2026-12-14T00:00:00Z' },
      { type: 'assistant', content: '', isToolUse: true, toolName: 'Edit', timestamp: '2026-12-14T00:00:01Z' },
      { type: 'assistant', content: '수정 완료했습니다.', timestamp: '2026-12-14T00:00:02Z' },
    ];
    assert.equal(deriveNextPromptHint({ messages, isLoading: false, language: 'ko' }), '변경 사항 확인하고 커밋해 줘');
  });

  it('does not suggest committing if the turn already committed', () => {
    const messages: ChatMessage[] = [
      { type: 'user', content: '고치고 커밋해 줘', timestamp: '2026-12-14T00:00:00Z' },
      { type: 'assistant', content: '', isToolUse: true, toolName: 'Edit', timestamp: '2026-12-14T00:00:01Z' },
      { type: 'assistant', content: '변경 사항을 커밋했습니다.', timestamp: '2026-12-14T00:00:02Z' },
    ];
    assert.equal(deriveNextPromptHint({ messages, isLoading: false, language: 'ko' }), null);
  });
});
