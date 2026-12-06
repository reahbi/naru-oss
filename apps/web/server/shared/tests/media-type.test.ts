import assert from 'node:assert/strict';
import test from 'node:test';

import { mediaTypeFor } from '@/shared/media-type.js';

test('an .mp4 is labelled as video, not application/mp4', () => {
  assert.equal(mediaTypeFor('/tmp/clip.mp4'), 'video/mp4');
  assert.equal(mediaTypeFor('C:\\Users\\me\\CLIP.MP4'), 'video/mp4');
  assert.equal(mediaTypeFor('/tmp/a.m4v'), 'video/mp4');
});

test('other types still come from mime-types', () => {
  assert.equal(mediaTypeFor('/tmp/memo.mp3'), 'audio/mpeg');
  assert.equal(mediaTypeFor('/tmp/voice.m4a'), 'audio/mp4');
  assert.equal(mediaTypeFor('/tmp/shot.png'), 'image/png');
  assert.equal(mediaTypeFor('/tmp/noext'), 'application/octet-stream');
});
