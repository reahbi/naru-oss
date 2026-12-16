// naru (T1 SnapShots): captures the external foreground window via Electron
// desktopCapturer before bringing naru forward, with no blocking macOS TCC popups.
import { execFile } from 'node:child_process';

export const CAPTURE_TIMEOUT_MS = 3_000;
export const FOREGROUND_TIMEOUT_MS = 1_200;
export const FOREGROUND_TIMEOUT_WIN_MS = 4_000;
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_IMAGE_WIDTH = 1920;

export const SENSITIVE_APP_PATTERNS = [
  /1password/i,
  /keychain\s*access/i,
  /키체인\s*접근/i,
  /bitwarden/i,
  /keepass/i,
  /lastpass/i,
  /dashlane/i,
  /enpass/i,
  /authenticator/i,
];

export function isSensitiveApp(appName = '', windowTitle = '') {
  const combined = `${appName} ${windowTitle}`.trim();
  if (!combined) return false;
  return SENSITIVE_APP_PATTERNS.some((pattern) => pattern.test(combined));
}

function execFileAsync(file, args, timeoutMs) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: timeoutMs, windowsHide: true }, (error, stdout) => {
      if (error) {
        resolve({ ok: false, out: '' });
        return;
      }
      resolve({ ok: true, out: String(stdout || '').trim() });
    });
  });
}

/**
 * Best-effort lookup of the currently focused external app name and window title.
 * Never throws and always finishes within FOREGROUND_TIMEOUT_MS.
 */
export async function getForegroundWindowInfo(platform = process.platform) {
  if (platform === 'darwin') {
    const { ok, out } = await execFileAsync(
      'osascript',
      [
        '-e',
        'tell application "System Events" to set p to first application process whose frontmost is true',
        '-e',
        'tell application "System Events" to set appName to name of p',
        '-e',
        'set winTitle to ""',
        '-e',
        'try',
        '-e',
        'tell application "System Events" to set winTitle to name of front window of p',
        '-e',
        'end try',
        '-e',
        'return appName & tab & winTitle',
      ],
      FOREGROUND_TIMEOUT_MS,
    );
    const [appName = '', windowTitle = ''] = out.split('\t');
    return { appName: appName.trim(), windowTitle: windowTitle.trim(), ok };
  }

  if (platform === 'win32') {
    const script = [
      'Add-Type -TypeDefinition \'using System; using System.Runtime.InteropServices; using System.Text; public class NaruFg { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid); }\'',
      '$h = [NaruFg]::GetForegroundWindow()',
      '$sb = New-Object System.Text.StringBuilder 512',
      '[void][NaruFg]::GetWindowText($h, $sb, 512)',
      '$pidOut = 0; [void][NaruFg]::GetWindowThreadProcessId($h, [ref]$pidOut)',
      '$pname = (Get-Process -Id $pidOut -ErrorAction SilentlyContinue).ProcessName',
      'Write-Output "$pname`t$($sb.ToString())"',
    ].join('; ');
    const { ok, out } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      FOREGROUND_TIMEOUT_WIN_MS,
    );
    const [appName = '', windowTitle = ''] = out.split('\t');
    return { appName: appName.trim(), windowTitle: windowTitle.trim(), ok };
  }

  return { appName: '', windowTitle: '', ok: true };
}

/**
 * Picks the best desktopCapturer source matching the foreground external window.
 * Excludes naru's own window and empty thumbnails.
 */
export function pickBestWindowSource(sources, fgInfo = {}) {
  const valid = (Array.isArray(sources) ? sources : []).filter((src) => {
    if (!src || !src.thumbnail) return false;
    if (typeof src.thumbnail.isEmpty === 'function' && src.thumbnail.isEmpty()) return false;
    return true;
  });
  if (valid.length === 0) return null;

  const isNaru = (name = '') => /^naru(\s|$|[-–—])/i.test(String(name).trim());
  const windowSources = valid.filter((s) => String(s.id || '').startsWith('window:') && !isNaru(s.name));
  const titleLower = String(fgInfo.windowTitle || '').trim().toLowerCase();
  const appLower = String(fgInfo.appName || '').trim().toLowerCase();

  if (titleLower) {
    const exactTitle = windowSources.find((s) => String(s.name || '').toLowerCase() === titleLower);
    if (exactTitle) return exactTitle;
    const partialTitle = windowSources.find((s) => String(s.name || '').toLowerCase().includes(titleLower));
    if (partialTitle) return partialTitle;
  }
  if (appLower) {
    const byApp = windowSources.find((s) => String(s.name || '').toLowerCase().includes(appLower));
    if (byApp) return byApp;
  }
  if (windowSources.length > 0) return windowSources[0];
  return valid.find((s) => String(s.id || '').startsWith('screen:')) || valid[0];
}

/**
 * Encodes a nativeImage thumbnail to a compact dataUrl (≤ 1920px wide, ≤ 4MB).
 */
export function encodeThumbnail(thumbnail) {
  let img = thumbnail;
  if (typeof img.getSize === 'function' && typeof img.resize === 'function') {
    const { width } = img.getSize();
    if (width > MAX_IMAGE_WIDTH) {
      img = img.resize({ width: MAX_IMAGE_WIDTH, quality: 'good' });
    }
  }
  const png = typeof img.toPNG === 'function' ? img.toPNG() : null;
  if (png && png.length <= 1_500_000) {
    return {
      mimeType: 'image/png',
      dataUrl: `data:image/png;base64,${png.toString('base64')}`,
      bytes: png.length,
    };
  }
  const jpeg = typeof img.toJPEG === 'function' ? img.toJPEG(85) : png;
  if (!jpeg || jpeg.length > MAX_IMAGE_BYTES) {
    const smallJpeg = typeof img.toJPEG === 'function' ? img.toJPEG(68) : jpeg;
    if (!smallJpeg) return null;
    return {
      mimeType: 'image/jpeg',
      dataUrl: `data:image/jpeg;base64,${smallJpeg.toString('base64')}`,
      bytes: smallJpeg.length,
    };
  }
  return {
    mimeType: 'image/jpeg',
    dataUrl: `data:image/jpeg;base64,${jpeg.toString('base64')}`,
    bytes: jpeg.length,
  };
}

/**
 * Captures the external foreground window asynchronously with a 3s hard timeout.
 */
export async function captureForegroundWindow({
  desktopCapturer,
  systemPreferences,
  platform = process.platform,
  foregroundResolver = getForegroundWindowInfo,
  timeoutMs = CAPTURE_TIMEOUT_MS,
}) {
  if (platform === 'darwin' && typeof systemPreferences?.getMediaAccessStatus === 'function') {
    const status = systemPreferences.getMediaAccessStatus('screen');
    if (status === 'denied' || status === 'restricted') {
      return { ok: false, reason: 'permission_denied' };
    }
  }

  const fgInfo = await foregroundResolver(platform).catch(() => ({ appName: '', windowTitle: '', ok: false }));
  if (fgInfo.ok === false) {
    return { ok: false, reason: 'foreground_unknown' };
  }
  if (isSensitiveApp(fgInfo.appName, fgInfo.windowTitle)) {
    return { ok: false, reason: 'sensitive_app', appName: fgInfo.appName };
  }

  let timer = null;
  const sources = await Promise.race([
    desktopCapturer.getSources({
      types: ['window', 'screen'],
      thumbnailSize: { width: MAX_IMAGE_WIDTH, height: 1080 },
      fetchWindowIcons: false,
    }).catch(() => null),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });

  if (!sources) {
    return { ok: false, reason: 'timeout' };
  }

  const chosen = pickBestWindowSource(sources, fgInfo);
  if (!chosen) {
    return { ok: false, reason: 'no_source' };
  }
  if (isSensitiveApp(chosen.name, '')) {
    return { ok: false, reason: 'sensitive_app', appName: chosen.name || '' };
  }

  const encoded = encodeThumbnail(chosen.thumbnail);
  if (!encoded) {
    return { ok: false, reason: 'encode_failed' };
  }

  return {
    ok: true,
    dataUrl: encoded.dataUrl,
    mimeType: encoded.mimeType,
    bytes: encoded.bytes,
    appName: fgInfo.appName || chosen.name || '',
    windowTitle: fgInfo.windowTitle || chosen.name || '',
    capturedAt: Date.now(),
  };
}
