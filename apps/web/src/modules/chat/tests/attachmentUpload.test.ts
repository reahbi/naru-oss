import assert from 'node:assert/strict';

import { afterEach, beforeEach, test, vi } from 'vitest';

import {
  prepareAttachmentFiles,
  readShrinkUploads,
  shrinkImageForUpload,
  uploadAttachmentFiles,
  writeShrinkUploads,
} from '@/modules/chat/utils/attachmentUpload';
import { readUserPreference } from '@/shared/userSettings';

/**
 * naru (specs/file-transfer.md P3): the composer upload.
 *
 * Shrinking is an optimisation, so every path that cannot run it has to hand
 * back the original file rather than fail the send — jsdom has no
 * OffscreenCanvas, which is exactly that case.
 */

// storeAuthToken only keeps a token it can decode and that has not expired, so
// the fixtures have to be JWT-shaped like the real thing.
const makeToken = (): string => {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ iat: now, exp: now + 600 })}.signature`;
};
const LIVE_TOKEN = makeToken();
const ROTATED_TOKEN = makeToken();

const file = (name: string, type: string, size = 1024): File => {
  const made = new File([new Uint8Array(size)], name, { type });
  return made;
};

type FakeXhr = {
  status: number;
  responseText: string;
  headers: Record<string, string>;
};

let sent: { url: string; auth: string | null; body: FormData | null };
let nextResponse: FakeXhr;
let progressEvents: Array<{ loaded: number; total: number; lengthComputable: boolean }>;

class StubXhr {
  status = 0;
  responseText = '';
  upload: { onprogress: ((event: unknown) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  private url = '';
  private auth: string | null = null;

  open(_method: string, url: string) {
    this.url = url;
  }

  setRequestHeader(name: string, value: string) {
    if (name === 'Authorization') this.auth = value;
  }

  getResponseHeader(name: string): string | null {
    return nextResponse.headers[name] ?? null;
  }

  send(body: FormData) {
    sent = { url: this.url, auth: this.auth, body };
    for (const event of progressEvents) {
      this.upload.onprogress?.(event);
    }
    this.status = nextResponse.status;
    this.responseText = nextResponse.responseText;
    this.onload?.();
  }
}

beforeEach(() => {
  localStorage.clear();
  sent = { url: '', auth: null, body: null };
  progressEvents = [];
  nextResponse = { status: 200, responseText: JSON.stringify({ attachments: [{ name: 'a.png' }] }), headers: {} };
  localStorage.setItem('auth-token', LIVE_TOKEN);
  vi.stubGlobal('XMLHttpRequest', StubXhr);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test('shrinking is on unless it was turned off, and the choice is kept with the user settings', () => {
  assert.equal(readShrinkUploads(), true);
  writeShrinkUploads(false);
  assert.equal(readUserPreference('shrinkImageUploads', true), false);
  assert.equal(readShrinkUploads(), false);
  writeShrinkUploads(true);
  assert.equal(readShrinkUploads(), true);
});

test('formats that must not be re-encoded are passed through untouched', async () => {
  // A GIF may be animated and a canvas would flatten it to one frame; an SVG is
  // already the smallest form of itself.
  const gif = file('loop.gif', 'image/gif');
  const svg = file('logo.svg', 'image/svg+xml');
  const pdf = file('report.pdf', 'application/pdf');

  assert.equal(await shrinkImageForUpload(gif), gif);
  assert.equal(await shrinkImageForUpload(svg), svg);
  assert.equal(await shrinkImageForUpload(pdf), pdf);
});

test('without a canvas to draw on, the original file is sent', async () => {
  // jsdom has no OffscreenCanvas. Shrinking must degrade to a no-op, never to
  // a failed attachment.
  const png = file('shot.png', 'image/png');
  assert.equal(await shrinkImageForUpload(png), png);
});

test('turning shrinking off keeps every file exactly as it was', async () => {
  const files = [file('a.png', 'image/png'), file('b.jpg', 'image/jpeg')];
  assert.deepEqual(await prepareAttachmentFiles(files, false), files);
});

test('an upload reports progress and stops short of 100 until the server answers', async () => {
  progressEvents = [
    { loaded: 0, total: 100, lengthComputable: true },
    { loaded: 50, total: 100, lengthComputable: true },
    { loaded: 100, total: 100, lengthComputable: true },
    // A chunked body cannot be measured; it must not move the bar.
    { loaded: 0, total: 0, lengthComputable: false },
  ];
  const seen: number[] = [];

  const attachments = await uploadAttachmentFiles([file('a.png', 'image/png')], undefined, (percent) => seen.push(percent));

  assert.deepEqual(attachments, [{ name: 'a.png' }]);
  assert.deepEqual(seen, [0, 0, 50, 99]);
  assert.equal(sent.url, '/api/assets/files');
  assert.equal(sent.auth, `Bearer ${LIVE_TOKEN}`);
});

test('another computer uploads through that computer relay path', async () => {
  await uploadAttachmentFiles([file('a.png', 'image/png')], 'e6d79ccf');
  assert.equal(sent.url, '/c/e6d79ccf/api/assets/files');
});

test('nothing to send does not reach the network', async () => {
  assert.deepEqual(await uploadAttachmentFiles([]), []);
  assert.equal(sent.url, '');
});

test('a rejected upload surfaces the server message', async () => {
  nextResponse = { status: 413, responseText: JSON.stringify({ error: 'File too large' }), headers: {} };
  await assert.rejects(
    () => uploadAttachmentFiles([file('big.png', 'image/png')]),
    /File too large/,
  );
});

test('a short result is refused rather than silently dropping an attachment', async () => {
  nextResponse = { status: 200, responseText: JSON.stringify({ attachments: [{ name: 'a.png' }] }), headers: {} };
  await assert.rejects(
    () => uploadAttachmentFiles([file('a.png', 'image/png'), file('b.png', 'image/png')]),
    /incomplete/,
  );
});

test('a refreshed token on the upload response is stored, like any other call', async () => {
  nextResponse = {
    status: 200,
    responseText: JSON.stringify({ attachments: [{ name: 'a.png' }] }),
    headers: { 'X-Refreshed-Token': ROTATED_TOKEN },
  };
  await uploadAttachmentFiles([file('a.png', 'image/png')]);
  assert.equal(localStorage.getItem('auth-token'), ROTATED_TOKEN);
});
