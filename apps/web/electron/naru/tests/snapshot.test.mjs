import assert from 'node:assert/strict';
import test from 'node:test';

import {
  captureForegroundWindow,
  encodeThumbnail,
  isSensitiveApp,
  pickBestWindowSource,
} from '../snapshot.js';

function fakeThumb(bytes = 128, width = 1200) {
  const buf = Buffer.alloc(bytes, 1);
  return {
    isEmpty: () => bytes === 0,
    getSize: () => ({ width, height: 800 }),
    resize: ({ width: w }) => fakeThumb(Math.min(bytes, 500_000), w),
    toPNG: () => buf,
    toJPEG: () => buf.subarray(0, Math.min(buf.length, 400_000)),
  };
}

test('isSensitiveApp blocks password managers and allows normal apps', () => {
  assert.equal(isSensitiveApp('1Password', 'Vault'), true);
  assert.equal(isSensitiveApp('Keychain Access', ''), true);
  assert.equal(isSensitiveApp('Bitwarden', 'Login'), true);
  assert.equal(isSensitiveApp('Google Chrome', 'GitHub'), false);
  assert.equal(isSensitiveApp('Code', 'main.ts'), false);
});

test('pickBestWindowSource excludes naru window and matches foreground title/app', () => {
  const sources = [
    { id: 'window:1:0', name: 'naru', thumbnail: fakeThumb() },
    { id: 'window:2:0', name: 'VS Code - README.md', thumbnail: fakeThumb() },
    { id: 'window:3:0', name: 'Safari - Billing Error', thumbnail: fakeThumb() },
    { id: 'screen:0:0', name: 'Entire Screen', thumbnail: fakeThumb() },
  ];
  const matched = pickBestWindowSource(sources, { appName: 'Safari', windowTitle: 'Billing Error' });
  assert.equal(matched?.id, 'window:3:0');

  const fallback = pickBestWindowSource(sources, { appName: 'Unknown', windowTitle: '' });
  assert.equal(fallback?.id, 'window:2:0');
});

test('captureForegroundWindow checks macOS screen permission before calling desktopCapturer', async () => {
  let called = false;
  const res = await captureForegroundWindow({
    platform: 'darwin',
    systemPreferences: { getMediaAccessStatus: () => 'denied' },
    desktopCapturer: {
      getSources: async () => {
        called = true;
        return [];
      },
    },
  });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'permission_denied');
  assert.equal(called, false);
});

test('captureForegroundWindow blocks sensitive foreground apps and encodes normal captures', async () => {
  const blocked = await captureForegroundWindow({
    platform: 'win32',
    foregroundResolver: async () => ({ appName: '1Password', windowTitle: 'Vault' }),
    desktopCapturer: { getSources: async () => [] },
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, 'sensitive_app');

  const ok = await captureForegroundWindow({
    platform: 'win32',
    foregroundResolver: async () => ({ appName: 'Chrome', windowTitle: 'Dashboard' }),
    desktopCapturer: {
      getSources: async () => [
        { id: 'window:9:0', name: 'Chrome - Dashboard', thumbnail: fakeThumb(2048, 2560) },
      ],
    },
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.appName, 'Chrome');
  assert.ok(ok.dataUrl.startsWith('data:image/png;base64,'));
});

test('captureForegroundWindow fails closed when foreground lookup fails or chosen window is sensitive', async () => {
  let called = false;
  const failed = await captureForegroundWindow({
    platform: 'win32',
    foregroundResolver: async () => ({ appName: '', windowTitle: '', ok: false }),
    desktopCapturer: {
      getSources: async () => {
        called = true;
        return [];
      },
    },
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.reason, 'foreground_unknown');
  assert.equal(called, false);

  const sensitiveSource = await captureForegroundWindow({
    platform: 'win32',
    foregroundResolver: async () => ({ appName: '', windowTitle: '', ok: true }),
    desktopCapturer: {
      getSources: async () => [
        { id: 'window:7:0', name: '1Password — Vault', thumbnail: fakeThumb() },
      ],
    },
  });
  assert.equal(sensitiveSource.ok, false);
  assert.equal(sensitiveSource.reason, 'sensitive_app');
});

test('encodeThumbnail switches to JPEG for large PNGs', () => {
  const big = encodeThumbnail(fakeThumb(2_000_000, 1800));
  assert.equal(big?.mimeType, 'image/jpeg');
});
