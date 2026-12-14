import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { appConfigDb } from '@/modules/database/index.js';

/**
 * naru (T6): unified Android physical device (USB / Wi-Fi adb) + AVD emulator
 * screen streaming and control service.
 *
 * - Uses a single fixed adb binary path (never kills Android Studio's adb server).
 * - Never enables `adb tcpip` automatically.
 * - Boots AVD emulators detached so naru server restarts never kill running emulators.
 * - No arbitrary `adb shell` tool is exposed; all commands use strict argument lists.
 */

export const PHONE_ENABLED_CONFIG_KEY = 'phone_screen_enabled';
const ADB_TIMEOUT_MS = 12_000;
const CAPTURE_TIMEOUT_MS = 8_000;
const SERIAL_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const AVD_NAME_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;
const PACKAGE_PATTERN = /^[A-Za-z0-9._]{2,128}$/;

export type AndroidDeviceInfo = {
  id: string;
  kind: 'physical_usb' | 'physical_wifi' | 'emulator' | 'avd_offline';
  name: string;
  model: string | null;
  status: 'online' | 'offline' | 'unauthorized';
  avdName?: string;
};

export function isPhoneScreenEnabled(): boolean {
  if (process.env.NARU_PHONE_SCREEN_ENABLED === '1') return true;
  if (process.env.NARU_PHONE_SCREEN_ENABLED === '0') return false;
  try {
    return appConfigDb.get(PHONE_ENABLED_CONFIG_KEY) === '1';
  } catch {
    return false;
  }
}

export function setPhoneScreenEnabled(enabled: boolean): boolean {
  appConfigDb.set(PHONE_ENABLED_CONFIG_KEY, enabled ? '1' : '0');
  return enabled;
}

function androidSdkRoots(): string[] {
  const candidates = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Android', 'sdk')
      : process.platform === 'win32'
        ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Android', 'Sdk')
        : path.join(os.homedir(), 'Android', 'Sdk'),
  ];
  return candidates.filter((p): p is string => Boolean(p && p.trim()));
}

export function resolveAdbBinary(): string {
  if (process.env.NARU_ADB_PATH?.trim()) return process.env.NARU_ADB_PATH.trim();
  const exe = process.platform === 'win32' ? 'adb.exe' : 'adb';
  for (const sdk of androidSdkRoots()) {
    const full = path.join(sdk, 'platform-tools', exe);
    if (fs.existsSync(full)) return full;
  }
  if (process.platform === 'darwin') {
    for (const candidate of ['/opt/homebrew/bin/adb', '/usr/local/bin/adb']) {
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return exe;
}

export function resolveEmulatorBinary(): string | null {
  if (process.env.NARU_EMULATOR_PATH?.trim()) return process.env.NARU_EMULATOR_PATH.trim();
  const exe = process.platform === 'win32' ? 'emulator.exe' : 'emulator';
  for (const sdk of androidSdkRoots()) {
    const full = path.join(sdk, 'emulator', exe);
    if (fs.existsSync(full)) return full;
  }
  return null;
}

function execText(bin: string, args: string[], timeoutMs = ADB_TIMEOUT_MS): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error((stderr || err.message || `${bin} failed`).trim()));
        return;
      }
      resolve(String(stdout || ''));
    });
  });
}

function execBuffer(bin: string, args: string[], timeoutMs = CAPTURE_TIMEOUT_MS): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      args,
      { timeout: timeoutMs, windowsHide: true, encoding: 'buffer', maxBuffer: 24 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          reject(new Error((stderr?.toString('utf8') || err.message || `${bin} failed`).trim()));
          return;
        }
        resolve(Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout));
      },
    );
  });
}

export function assertValidSerial(serial: string): string {
  const s = String(serial || '').trim();
  if (!SERIAL_PATTERN.test(s)) throw new Error(`Invalid Android device serial: "${serial}"`);
  return s;
}

/** Parses `adb devices -l` stdout into structured device rows. */
export function parseAdbDevicesOutput(raw: string): AndroidDeviceInfo[] {
  const devices: AndroidDeviceInfo[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('List of devices') || trimmed.startsWith('*')) continue;
    const parts = trimmed.split(/\s+/);
    const id = parts[0];
    const state = parts[1];
    if (!id || !state) continue;
    const modelMatch = trimmed.match(/\bmodel:([^\s]+)/);
    const model = modelMatch ? modelMatch[1].replace(/_/g, ' ') : null;
    const isEmu = id.startsWith('emulator-');
    const isWifi = !isEmu && (id.includes(':') || id.includes('._adb-tls-'));
    const kind: AndroidDeviceInfo['kind'] = isEmu ? 'emulator' : isWifi ? 'physical_wifi' : 'physical_usb';
    const status: AndroidDeviceInfo['status'] = state === 'device' ? 'online' : state === 'unauthorized' ? 'unauthorized' : 'offline';
    devices.push({
      id,
      kind,
      name: model || id,
      model,
      status,
    });
  }
  return devices;
}

export async function listAndroidDevices(): Promise<{ adbAvailable: boolean; emulatorAvailable: boolean; devices: AndroidDeviceInfo[] }> {
  const adb = resolveAdbBinary();
  let adbAvailable = true;
  let devices: AndroidDeviceInfo[] = [];
  try {
    const out = await execText(adb, ['devices', '-l'], 5_000);
    devices = parseAdbDevicesOutput(out);
  } catch {
    adbAvailable = false;
  }

  // Enrich running emulators with their AVD names so we don't duplicate offline AVDs.
  const runningAvds = new Set<string>();
  for (const dev of devices) {
    if (dev.kind === 'emulator' && dev.status === 'online') {
      try {
        const avd = (await execText(adb, ['-s', dev.id, 'emu', 'avd', 'name'], 2_000)).split('\n')[0]?.trim();
        if (avd && avd !== 'OK') {
          dev.avdName = avd;
          dev.name = `${avd} (${dev.id})`;
          runningAvds.add(avd);
        }
      } catch {
        // Optional enrichment.
      }
    }
  }

  const emulatorBin = resolveEmulatorBinary();
  let emulatorAvailable = Boolean(emulatorBin);
  if (emulatorBin) {
    try {
      const avdOut = await execText(emulatorBin, ['-list-avds'], 4_000);
      for (const line of avdOut.split('\n')) {
        const avdName = line.trim();
        if (!avdName || runningAvds.has(avdName)) continue;
        devices.push({
          id: `avd:${avdName}`,
          kind: 'avd_offline',
          name: avdName,
          model: 'Android Emulator',
          status: 'offline',
          avdName,
        });
      }
    } catch {
      emulatorAvailable = false;
    }
  }

  return { adbAvailable, emulatorAvailable, devices };
}

/** Launches an AVD emulator completely detached so naru restarts never kill it. */
export function bootAvdEmulator(avdName: string): { ok: boolean; error?: string } {
  const name = String(avdName || '').trim();
  if (!AVD_NAME_PATTERN.test(name)) {
    return { ok: false, error: 'Invalid AVD name.' };
  }
  const emulatorBin = resolveEmulatorBinary();
  if (!emulatorBin) {
    return { ok: false, error: 'Android emulator binary was not found on this computer.' };
  }
  const child = spawn(emulatorBin, ['-avd', name, '-no-snapshot-load', '-no-boot-anim'], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();
  return { ok: true };
}

export async function stopAvdEmulator(serial: string): Promise<void> {
  const id = assertValidSerial(serial);
  if (!id.startsWith('emulator-')) {
    throw new Error('Only emulator instances can be stopped from naru.');
  }
  await execText(resolveAdbBinary(), ['-s', id, 'emu', 'kill'], 5_000);
}

const sizeCache = new Map<string, { width: number; height: number; at: number }>();

export async function getPhoneScreenSize(serial: string): Promise<{ width: number; height: number }> {
  const id = assertValidSerial(serial);
  const cached = sizeCache.get(id);
  if (cached && Date.now() - cached.at < 30_000) return { width: cached.width, height: cached.height };
  try {
    const out = await execText(resolveAdbBinary(), ['-s', id, 'shell', 'wm', 'size'], 4_000);
    const override = out.match(/Override size:\s*(\d+)x(\d+)/);
    const physical = out.match(/Physical size:\s*(\d+)x(\d+)/);
    const m = override || physical;
    if (m) {
      const dims = { width: Number(m[1]), height: Number(m[2]) };
      sizeCache.set(id, { ...dims, at: Date.now() });
      return dims;
    }
  } catch {
    // fallback below
  }
  return { width: 1080, height: 2400 };
}

/** Captures current phone screen as PNG (or downscaled JPEG when sharp is available). */
export async function capturePhoneFrame(serial: string): Promise<{ buffer: Buffer; mimeType: string; width: number; height: number }> {
  const id = assertValidSerial(serial);
  const [png, dims] = await Promise.all([
    execBuffer(resolveAdbBinary(), ['-s', id, 'exec-out', 'screencap', '-p']),
    getPhoneScreenSize(id),
  ]);
  if (!png || png.length < 16) {
    throw new Error('Empty screenshot returned by adb.');
  }
  try {
    const sharpMod = await import('sharp').catch(() => null);
    if (sharpMod?.default) {
      const jpeg = await sharpMod.default(png)
        .resize({ width: 720, withoutEnlargement: true })
        .jpeg({ quality: 78 })
        .toBuffer();
      return { buffer: jpeg, mimeType: 'image/jpeg', width: dims.width, height: dims.height };
    }
  } catch {
    // Fall back to raw PNG when sharp isn't present.
  }
  return { buffer: png, mimeType: 'image/png', width: dims.width, height: dims.height };
}

export async function tapPhone(serial: string, normX: number, normY: number): Promise<{ x: number; y: number }> {
  const id = assertValidSerial(serial);
  const dims = await getPhoneScreenSize(id);
  const x = Math.max(0, Math.min(dims.width, Math.round(normX * dims.width)));
  const y = Math.max(0, Math.min(dims.height, Math.round(normY * dims.height)));
  await execText(resolveAdbBinary(), ['-s', id, 'shell', 'input', 'tap', String(x), String(y)], 5_000);
  return { x, y };
}

export async function swipePhone(
  serial: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  durationMs = 280,
): Promise<void> {
  const id = assertValidSerial(serial);
  const dims = await getPhoneScreenSize(id);
  const px1 = Math.max(0, Math.min(dims.width, Math.round(x1 * dims.width)));
  const py1 = Math.max(0, Math.min(dims.height, Math.round(y1 * dims.height)));
  const px2 = Math.max(0, Math.min(dims.width, Math.round(x2 * dims.width)));
  const py2 = Math.max(0, Math.min(dims.height, Math.round(y2 * dims.height)));
  const dur = Math.max(80, Math.min(3000, Math.round(durationMs)));
  await execText(
    resolveAdbBinary(),
    ['-s', id, 'shell', 'input', 'swipe', String(px1), String(py1), String(px2), String(py2), String(dur)],
    6_000,
  );
}

const KEYCODES: Record<string, string> = {
  back: 'KEYCODE_BACK',
  home: 'KEYCODE_HOME',
  recents: 'KEYCODE_APP_SWITCH',
  enter: 'KEYCODE_ENTER',
  power: 'KEYCODE_POWER',
  volume_up: 'KEYCODE_VOLUME_UP',
  volume_down: 'KEYCODE_VOLUME_DOWN',
};

export async function pressPhoneButton(serial: string, button: string): Promise<void> {
  const id = assertValidSerial(serial);
  const keycode = KEYCODES[button];
  if (!keycode) throw new Error(`Unknown button "${button}". Use: ${Object.keys(KEYCODES).join(', ')}`);
  await execText(resolveAdbBinary(), ['-s', id, 'shell', 'input', 'keyevent', keycode], 5_000);
}

export async function typePhoneText(serial: string, text: string): Promise<void> {
  const id = assertValidSerial(serial);
  const safe = String(text || '').slice(0, 500);
  if (!safe) return;
  // Escape spaces and shell meta characters for Android `input text`.
  const escaped = safe.replace(/([\\'"`$&|;<>()[\]{}*?!~#])/g, '\\$1').replace(/ /g, '%s');
  await execText(resolveAdbBinary(), ['-s', id, 'shell', 'input', 'text', escaped], 6_000);
}

export async function rotatePhone(serial: string, mode: 'portrait' | 'landscape'): Promise<void> {
  const id = assertValidSerial(serial);
  const adb = resolveAdbBinary();
  await execText(adb, ['-s', id, 'shell', 'settings', 'put', 'system', 'accelerometer_rotation', '0'], 4_000);
  await execText(adb, ['-s', id, 'shell', 'settings', 'put', 'system', 'user_rotation', mode === 'landscape' ? '1' : '0'], 4_000);
  sizeCache.delete(id);
}

/** Parses Android uiautomator XML into a compact readable accessibility tree (capped at 60 nodes). */
export function summarizeUiAutomatorXml(xml: string, limit = 60): string {
  const lines: string[] = [];
  const nodeRegex = /<node\b([^>]+?)\/?\s*>/g;
  let match: RegExpExecArray | null;
  while ((match = nodeRegex.exec(xml)) !== null && lines.length < limit) {
    const attrs = match[1];
    const pick = (name: string) => {
      const m = attrs.match(new RegExp(`\\b${name}="([^"]*)"`));
      return m ? m[1] : '';
    };
    const text = pick('text').trim();
    const desc = pick('content-desc').trim();
    const resId = pick('resource-id').replace(/^[^/]+\//, '').trim();
    const cls = pick('class').split('.').pop() || 'View';
    const clickable = pick('clickable') === 'true';
    const bounds = pick('bounds');
    if (!text && !desc && !clickable && !resId) continue;
    const label = text || desc || resId || cls;
    lines.push(`${cls}${clickable ? '[click]' : ''} "${label.slice(0, 60)}" ${bounds}${resId ? ` #${resId}` : ''}`);
  }
  return lines.join('\n') || '(no interactive nodes found)';
}

export async function dumpPhoneAccessibility(serial: string): Promise<string> {
  const id = assertValidSerial(serial);
  const adb = resolveAdbBinary();
  await execText(adb, ['-s', id, 'shell', 'uiautomator', 'dump', '/sdcard/naru_ui.xml'], 10_000);
  const xml = await execText(adb, ['-s', id, 'shell', 'cat', '/sdcard/naru_ui.xml'], 8_000);
  return summarizeUiAutomatorXml(xml);
}

export async function readPhoneLogcat(serial: string, lines = 80, tag?: string): Promise<string> {
  const id = assertValidSerial(serial);
  const clamped = Math.max(10, Math.min(300, Math.round(lines)));
  const args = ['-s', id, 'logcat', '-d', '-t', String(clamped)];
  if (tag && /^[A-Za-z0-9._:-]{1,64}$/.test(tag.trim())) {
    args.push(`${tag.trim()}:*`, '*:S');
  }
  const out = await execText(resolveAdbBinary(), args, 8_000);
  return out.slice(-12_000);
}

export async function launchPhoneApp(serial: string, packageName: string): Promise<void> {
  const id = assertValidSerial(serial);
  const pkg = String(packageName || '').trim();
  if (!PACKAGE_PATTERN.test(pkg)) throw new Error(`Invalid Android package name: "${packageName}"`);
  await execText(
    resolveAdbBinary(),
    ['-s', id, 'shell', 'monkey', '-p', pkg, '-c', 'android.intent.category.LAUNCHER', '1'],
    8_000,
  );
}

export async function installPhoneApk(serial: string, apkPath: string): Promise<string> {
  const id = assertValidSerial(serial);
  const resolved = path.resolve(apkPath);
  if (!resolved.toLowerCase().endsWith('.apk') || !fs.existsSync(resolved)) {
    throw new Error(`APK file not found: ${apkPath}`);
  }
  return execText(resolveAdbBinary(), ['-s', id, 'install', '-r', resolved], 60_000);
}
