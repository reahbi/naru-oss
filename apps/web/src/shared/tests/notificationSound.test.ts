import assert from 'node:assert/strict';

import { afterEach, beforeEach, test } from 'vitest';

import { findNotificationSound } from '@/shared/notificationSounds';
import {
  getNotificationSoundId,
  playNotificationSound,
  setNotificationSoundEnabled,
  setNotificationSoundId,
} from '@/shared/utils';

/** Stands in for the browser's Audio element so the tests can see what would have played. */
class FakeAudio {
  static played: string[] = [];
  static failOn = new Set<string>();

  volume = 1;
  currentTime = 0;
  preload = '';

  constructor(public readonly src: string) {}

  play(): Promise<void> {
    if (FakeAudio.failOn.has(this.src)) {
      return Promise.reject(new Error('blocked'));
    }

    FakeAudio.played.push(this.src);
    return Promise.resolve();
  }
}

const originalAudio = (globalThis as { Audio?: unknown }).Audio;

beforeEach(() => {
  FakeAudio.played = [];
  FakeAudio.failOn = new Set();
  (globalThis as { Audio?: unknown }).Audio = FakeAudio;
  localStorage.clear();
});

afterEach(() => {
  (globalThis as { Audio?: unknown }).Audio = originalAudio;
  localStorage.clear();
});

test('falls back to the built-in chime when no sound has been picked', () => {
  assert.equal(getNotificationSoundId(), 'chime');
  assert.equal(findNotificationSound(getNotificationSoundId()).src, null);
});

test('keeps a picked sound and ignores an id that is no longer in the catalog', () => {
  setNotificationSoundId('argon');
  assert.equal(getNotificationSoundId(), 'argon');

  setNotificationSoundId('a-sound-we-removed');
  assert.equal(getNotificationSoundId(), 'chime');
});

test('plays the file of the picked sound when a run finishes', async () => {
  setNotificationSoundId('argon');

  await playNotificationSound();

  assert.deepEqual(FakeAudio.played, ['/sounds/argon.mp3']);
});

test('previews another sound without changing the picked one', async () => {
  setNotificationSoundId('argon');

  await playNotificationSound({ force: true, soundId: 'krypton' });

  assert.deepEqual(FakeAudio.played, ['/sounds/krypton.mp3']);
  assert.equal(getNotificationSoundId(), 'argon');
});

test('stays silent when sounds are off, and previews anyway when forced', async () => {
  setNotificationSoundId('proxima');
  setNotificationSoundEnabled(false);

  await playNotificationSound();
  assert.deepEqual(FakeAudio.played, []);

  await playNotificationSound({ force: true });
  assert.deepEqual(FakeAudio.played, ['/sounds/proxima.mp3']);
});

test('falls back to the synthesized chime when the browser will not play the file', async () => {
  // jsdom has no AudioContext, so the fallback has nothing to play; the point is that a
  // blocked or missing file neither throws nor leaves the caller waiting.
  FakeAudio.failOn = new Set(['/sounds/selenium.mp3']);
  setNotificationSoundId('selenium');

  await playNotificationSound();

  assert.deepEqual(FakeAudio.played, []);
});
