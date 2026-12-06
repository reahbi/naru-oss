/**
 * Shared Korean postposition (조사) helpers — consolidated from
 * `secretary.action.ts`, `secretary.learn.ts`, `secretary.presets.ts`, and `briefing.compose.ts`.
 * Isolated here so non-Korean locales never carry Korean phonology code.
 */

export type LastSound = 'none' | 'rieul' | 'final';

/** Digits as pronounced in Korean: 영 · 일 · 이 · 삼 · 사 · 오 · 육 · 칠 · 팔 · 구. */
const DIGIT_SOUND: Record<string, LastSound> = {
  0: 'final',
  1: 'rieul',
  2: 'none',
  3: 'final',
  4: 'none',
  5: 'none',
  6: 'final',
  7: 'rieul',
  8: 'rieul',
  9: 'none',
};

/** Final consonant class of a Korean word or digit (trailing punctuation skipped). */
export function lastSound(word: string): LastSound {
  const w = String(word ?? '').replace(/[\s.,!?…'"“”‘’)\]}>》」』-]+$/u, '');
  const c = w.slice(-1);
  if (/[0-9]/.test(c)) return DIGIT_SOUND[c];
  const code = c.charCodeAt(0);
  if (code >= 0xac00 && code <= 0xd7a3) {
    const jong = (code - 0xac00) % 28;
    return jong === 0 ? 'none' : jong === 8 ? 'rieul' : 'final';
  }
  return 'none';
}

export const iga = (word: string): string => (lastSound(word) === 'none' ? '가' : '이');
export const eulReul = (word: string): string => (lastSound(word) === 'none' ? '를' : '을');
export const euro = (word: string): string => (lastSound(word) === 'final' ? '으로' : '로');
export const rago = (word: string): string => (lastSound(word) === 'none' ? '라고' : '이라고');
export const ieyo = (word: string): string => (lastSound(word) === 'none' ? '예요' : '이에요');
export const eunNeun = (word: string): string => (lastSound(word) === 'none' ? '는' : '은');

const PARTICLE_FORMS: Record<string, [string, string]> = {
  을: ['을', '를'],
  를: ['을', '를'],
  은: ['은', '는'],
  는: ['은', '는'],
  과: ['과', '와'],
  와: ['과', '와'],
};

/** Reattaches a detached particle after a Hangul syllable and harmonizes its batchim form. */
export function attachDetachedParticles(text: string): string {
  return text.replace(/([가-힣])\s+(을|를|은|는|과|와)(?=[\s,.!?]|$)/g, (_match, syllable: string, particle: string) => {
    const withFinal = (syllable.charCodeAt(0) - 0xac00) % 28 !== 0;
    return `${syllable}${PARTICLE_FORMS[particle][withFinal ? 0 : 1]}`;
  });
}
