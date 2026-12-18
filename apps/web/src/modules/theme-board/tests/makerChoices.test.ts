import { afterEach, describe, expect, it, vi } from 'vitest';

const fetchMock = vi.fn();
vi.mock('@/shared/api', () => ({ authenticatedFetch: (url: string) => fetchMock(url) }));

const { loadMakerChoices, splitMaker } = await import('@/modules/theme-board/themeBoardApi');

const catalog = (options: string[], DEFAULT?: string) => ({
  json: async () => ({ data: { models: { OPTIONS: options.map((value) => ({ value, label: value })), DEFAULT } } }),
});

// codex-parity G9: the theme board's maker AI can be Codex, beside Claude and Gemini.
describe('maker AI choices', () => {
  afterEach(() => fetchMock.mockReset());

  it('splits a Codex choice into its provider and model, and unknown names into Claude', () => {
    expect(splitMaker('codex|gpt-6.1-sol')).toEqual({ provider: 'codex', model: 'gpt-6.1-sol' });
    expect(splitMaker('gemini|gemini-4-neon')).toEqual({ provider: 'gemini', model: 'gemini-4-neon' });
    expect(splitMaker('cursor|x')).toEqual({ provider: 'claude', model: 'x' });
    expect(splitMaker('')).toEqual({ provider: null, model: null });
  });

  it('lists Codex models and keeps Claude as the default', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes('/claude/')) return catalog(['opus'], 'opus');
      if (url.includes('/gemini/')) return catalog(['gemini-4-neon'], 'gemini-4-neon');
      return catalog(['gpt-6.1-sol', 'gpt-6-luna'], 'gpt-6.1-sol');
    });
    const { choices, defaultValue } = await loadMakerChoices();
    expect(choices.map((choice) => choice.value)).toEqual(['claude|opus', 'gemini|gemini-4-neon', 'codex|gpt-6.1-sol', 'codex|gpt-6-luna']);
    expect(choices.find((choice) => choice.provider === 'codex')?.label).toBe('Codex · gpt-6.1-sol');
    expect(defaultValue).toBe('claude|opus');
  });

  it('falls back to Codex\'s own default when only Codex is set up', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes('/codex/')) return catalog(['gpt-6.1-sol', 'gpt-6-luna'], 'gpt-6.1-sol');
      throw new Error('not set up');
    });
    expect((await loadMakerChoices()).defaultValue).toBe('codex|gpt-6.1-sol');
  });
});
