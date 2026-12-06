import { describe, expect, it } from 'vitest';

import { answersFromResult, withLiveAnswers } from '@/modules/chat/tools/askAnswers';

// naru: a live question card shows the pick (the server adds it only when it reads history).
describe('live question answers', () => {
  const ack = 'Your questions have been answered: "어떤 화면을 켤까요?"="손님이 보는 쇼핑몰 (추천)". You can now continue with these answers in mind.';
  const input = { questions: [{ question: '어떤 화면을 켤까요?', header: '켤 화면', options: [] }] };

  it('reads the pick from Claude\'s acknowledgement, as text or as text parts', () => {
    expect(answersFromResult({ content: ack })).toEqual({ '어떤 화면을 켤까요?': '손님이 보는 쇼핑몰 (추천)' });
    expect(answersFromResult({ content: [{ type: 'text', text: ack }] })).toEqual({ '어떤 화면을 켤까요?': '손님이 보는 쇼핑몰 (추천)' });
    expect(answersFromResult({ content: 'User declined to answer questions' })).toEqual({});
    expect(answersFromResult(null)).toEqual({});
  });

  it('adds the answers only when the input has none', () => {
    expect(withLiveAnswers(input, { content: ack })).toEqual({ ...input, answers: { '어떤 화면을 켤까요?': '손님이 보는 쇼핑몰 (추천)' } });
    const folded = { ...input, answers: { '어떤 화면을 켤까요?': '관리자 화면' } };
    expect(withLiveAnswers(folded, { content: ack })).toBe(folded);
    expect(withLiveAnswers(input, undefined)).toBe(input);
    expect(withLiveAnswers('raw', { content: ack })).toBe('raw');
  });
});
