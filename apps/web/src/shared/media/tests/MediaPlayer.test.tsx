import assert from 'node:assert/strict';

import { fireEvent, render } from '@testing-library/react';
import { test } from 'vitest';

import MediaPlayer from '@/shared/media/MediaPlayer';
import { mediaKindOf } from '@/shared/media/mediaKind';

/**
 * The chat media player (2026-11-05): ←/→ move 10 seconds and Space plays or
 * pauses — for the player that has focus or is under the mouse, never while
 * the user is typing.
 */

function setup(kind: 'video' | 'audio' = 'video') {
  const view = render(
    <>
      <textarea aria-label="composer" />
      <MediaPlayer src="blob:clip" kind={kind} name="clip" />
    </>,
  );
  const media = view.container.querySelector(kind) as HTMLMediaElement;
  const state = { paused: true };
  Object.defineProperty(media, 'duration', { configurable: true, value: 60 });
  Object.defineProperty(media, 'paused', { configurable: true, get: () => state.paused });
  media.play = async () => { state.paused = false; };
  media.pause = () => { state.paused = true; };
  media.currentTime = 30;
  const wrapper = view.container.querySelector('[data-naru="media-player"]') as HTMLElement;
  return { view, media, wrapper, state };
}

test('arrows move 10 seconds for the hovered player, clamped to the clip', () => {
  const { media, wrapper } = setup();
  fireEvent.mouseEnter(wrapper);
  fireEvent.keyDown(document.body, { key: 'ArrowRight' });
  assert.equal(media.currentTime, 40);
  fireEvent.keyDown(document.body, { key: 'ArrowLeft' });
  fireEvent.keyDown(document.body, { key: 'ArrowLeft' });
  assert.equal(media.currentTime, 20);
  media.currentTime = 55;
  fireEvent.keyDown(document.body, { key: 'ArrowRight' });
  assert.equal(media.currentTime, 60);
  media.currentTime = 4;
  fireEvent.keyDown(document.body, { key: 'ArrowLeft' });
  assert.equal(media.currentTime, 0);
});

test('Space toggles playback for the focused player', () => {
  const { wrapper, state } = setup('audio');
  wrapper.focus();
  fireEvent.keyDown(wrapper, { key: ' ' });
  assert.equal(state.paused, false);
  fireEvent.keyDown(wrapper, { key: ' ' });
  assert.equal(state.paused, true);
});

test('keys are left alone while typing, without hover, or with a modifier', () => {
  const { view, media, wrapper } = setup();
  fireEvent.keyDown(document.body, { key: 'ArrowRight' });
  assert.equal(media.currentTime, 30, 'not hovered, not focused');

  fireEvent.mouseEnter(wrapper);
  const composer = view.getByLabelText('composer');
  composer.focus();
  fireEvent.keyDown(composer, { key: 'ArrowRight' });
  assert.equal(media.currentTime, 30, 'typing in the composer');

  composer.blur();
  fireEvent.keyDown(document.body, { key: 'ArrowRight', metaKey: true });
  assert.equal(media.currentTime, 30, 'with a modifier');
});

test('media kind comes from the extension first, then the type', () => {
  assert.equal(mediaKindOf('application/mp4', 'clip.mp4'), 'video');
  assert.equal(mediaKindOf('application/octet-stream', 'Voice.M4A'), 'audio');
  assert.equal(mediaKindOf('video/quicktime', 'phone.mov'), 'video');
  assert.equal(mediaKindOf('audio/mpeg', null), 'audio');
  assert.equal(mediaKindOf('application/mp4', 'noext'), 'video');
  assert.equal(mediaKindOf('image/png', 'shot.png'), null);
  assert.equal(mediaKindOf('text/plain', 'notes.txt'), null);
});
