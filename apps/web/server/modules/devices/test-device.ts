/**
 * Keeping sandbox phones apart (phone-isolation, 2026-12-08). Requirement: nothing done on a sandbox phone may affect a phone in real use.
 *
 * - **Sandbox phone** (test device): a device in the device list (`naru_devices`) whose secretary device name or name is in the secretary
 *   setting `testDevices`, or whose seat (role) is `test`.
 *   A request with no known device (old tokens, the web) counts as real use (as before).
 * - **Test session**: a session a sandbox phone made (`naru_test_sessions`: a new session, a fork, a schedule's new conversation) or a session of a
 *   test project.
 *   A test project is one where a folder name in its path is in the list (`naru_test_projects`, default `naru-scratch`) or starts with `naru-scratch…`
 *   (the same rule as the test projects the flow leaves out — work-log.db.ts `isTestProjectPath`, worktrees inside it too).
 * - A sandbox phone writes only to test sessions. On 2026-12-03 the driving screen of one phone sent a test sentence to a real session that had
 *   just been used from another phone, and it ran for 76 seconds; on 12-05 one changed a real session's model.
 *
 * The secretary settings are read from the stored JSON rather than through the secretary module, which is not in the public repo (oss-secretary-split).
 */
import { appConfigDb, devicesDb, isTestProjectPath, projectsDb, sessionsDb, testSessionsDb } from '@/modules/database/index.js';
import { resolveOwnerLanguage } from '@/modules/user/user-language.js';
import { tr } from '@/shared/i18n/index.js';

/** The refusal when a sandbox phone tries to change a real session (the code of a websocket `protocol_error` and of an HTTP 403). */
export const TEST_DEVICE_CODE = 'TEST_DEVICE_REAL_SESSION';
export const testDeviceMessage = (lang: unknown = resolveOwnerLanguage()): string => tr(lang, 'testDevice.realSession');
/** When a sandbox phone tries to change settings everyone shares (default model, notifications, secretary settings …). */
export const TEST_DEVICE_SETTINGS_CODE = 'TEST_DEVICE_GLOBAL_SETTING';
export const testDeviceSettingsMessage = (lang: unknown = resolveOwnerLanguage()): string => tr(lang, 'testDevice.sharedSetting');

const SECRETARY_SETTINGS_KEY = 'naru_secretary';
const TEST_PROJECTS_KEY = 'naru_test_projects';
export const DEFAULT_TEST_PROJECTS: readonly string[] = ['naru-scratch'];

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim()) : []);

function readJson(key: string): unknown {
  try {
    const raw = appConfigDb.get(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/** The secretary setting `testDevices` (secretary device names: the phone's model name, e.g. TEST-PHONE-01). */
export function testDeviceNames(): Set<string> {
  return new Set(strings((readJson(SECRETARY_SETTINGS_KEY) as { testDevices?: unknown } | null)?.testDevices));
}

/**
 * The secretary device names of the sandbox phones: the setting `testDevices` ∪ the role=test devices of the device list (secretary device name and
 * name). The secretary's lanes and its always-practice rule both go by this one set.
 */
export function allTestDeviceNames(settingNames: Iterable<string> = testDeviceNames()): Set<string> {
  const out = new Set(settingNames);
  try {
    for (const d of devicesDb.listDevices()) {
      if (d.role !== 'test' || d.revoked_at) continue;
      if (d.secretary_name) out.add(d.secretary_name);
      out.add(d.name);
    }
  } catch { /* the setting's names only */ }
  return out;
}

/** Whether a secretary device name (audio stream, `?device=`) is a sandbox phone. The name of a role=test device in the device list is one too. */
export function isTestDeviceName(name: string | null | undefined): boolean {
  if (!name) return false;
  if (testDeviceNames().has(name)) return true;
  try {
    return devicesDb.listDevices().some((d) => d.role === 'test' && !d.revoked_at && (d.secretary_name === name || d.name === name));
  } catch {
    return false;
  }
}

/** Whether the device id of a device token (`req.deviceId`, the websocket's `user.deviceId`) is a sandbox phone. Unknown → false (real use). */
export function isTestDeviceId(deviceId: string | null | undefined): boolean {
  if (!deviceId) return false;
  try {
    const row = devicesDb.getDevice(deviceId);
    if (!row) return false;
    if (row.role === 'test') return true;
    const names = testDeviceNames();
    return (!!row.secretary_name && names.has(row.secretary_name)) || names.has(row.name);
  } catch {
    return false;
  }
}

/**
 * Whether it is a real phone in the device list (not revoked, not a sandbox phone). A test session's audio, notifications and reports are withheld
 * **from these devices only**: desktop endpoints (`naru-desktop-*`), the web and connections with no known device get them as before (naru-scratch
 * sessions are used from the desktop too).
 */
export function isRealPhoneDeviceId(deviceId: string | null | undefined): boolean {
  if (!deviceId) return false;
  try {
    const row = devicesDb.getDevice(deviceId);
    return !!row && !row.revoked_at && !isTestDeviceId(deviceId);
  } catch {
    return false;
  }
}

/** The secretary device names of the real phones (test-session reports are left out of these phones' audio streams). */
export function realPhoneNames(): string[] {
  try {
    const out = new Set<string>();
    for (const d of devicesDb.listDevices()) {
      if (d.revoked_at || isTestDeviceId(d.id)) continue;
      if (d.secretary_name) out.add(d.secretary_name);
      out.add(d.name);
    }
    return [...out];
  } catch {
    return [];
  }
}

/**
 * Device id → secretary device name (the name the secretary uses; the device name when there is none). null when unknown. For a sandbox phone the
 * name that is in the sandbox list (testDevices ∪ role=test) is chosen, because the secretary picks the test lane by that name.
 */
export function secretaryNameOfDevice(deviceId: string | null | undefined): string | null {
  if (!deviceId) return null;
  try {
    const row = devicesDb.getDevice(deviceId);
    if (!row) return null;
    if (isTestDeviceId(deviceId)) {
      const tests = allTestDeviceNames();
      const named = [row.secretary_name, row.name].find((n) => !!n && tests.has(n));
      if (named) return named;
    }
    return row.secretary_name || row.name || null;
  } catch {
    return null;
  }
}

/** The test project names (the setting `naru_test_projects` when present, else naru-scratch). */
export function testProjectNames(): string[] {
  const set = readJson(TEST_PROJECTS_KEY);
  return Array.isArray(set) ? strings(set) : [...DEFAULT_TEST_PROJECTS];
}

/**
 * Whether a path is a test project's: a folder name in it is in the list (worktrees inside included) or is naru-scratch…, or the project's display
 * name is in the list.
 */
export function isTestProject(projectPath: string | null | undefined, names: readonly string[] = testProjectNames()): boolean {
  if (!projectPath) return false;
  const wanted = new Set(names.map((n) => n.toLowerCase()));
  const parts = projectPath.replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean);
  if (parts.some((p) => wanted.has(p.toLowerCase()) || isTestProjectPath(p))) return true;
  try {
    const custom = projectsDb.getProjectPath(projectPath)?.custom_project_name;
    return !!custom && wanted.has(custom.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Whether a session is a test session: one a sandbox phone made, or one of a test project. A session this computer does not know (another computer's)
 * is judged by the creation record alone.
 */
export function isTestSession(sessionId: string | null | undefined): boolean {
  if (!sessionId) return false;
  try {
    if (testSessionsDb.has(sessionId)) return true;
    const row = sessionsDb.getSessionById(sessionId);
    // naru (cross-model-subagents): the hidden child conversation of handed-off work (run_agent) is made by the server, so it follows the
    // conversation that handed it off.
    // Otherwise a sandbox phone approving handed-off work from a test conversation was refused as a "real session" (seen on a real device, 2026-12-13).
    const parent = row?.subagent_parent_session_id;
    if (parent && parent !== sessionId && testSessionsDb.has(parent)) return true;
    return isTestProject(row?.project_path ?? null);
  } catch {
    return false;
  }
}

/** A sandbox phone made a session: it is recorded as a test session (nothing happens for any other device). */
export function noteSessionCreated(sessionId: string | null | undefined, deviceId: string | null | undefined): void {
  if (!sessionId || !deviceId || !isTestDeviceId(deviceId)) return;
  try {
    testSessionsDb.add(sessionId, deviceId);
  } catch (error) {
    console.warn('[test-device] could not record the test session:', error instanceof Error ? error.message : error);
  }
}

/** Whether this device must not change this session: true for a sandbox phone when it is not a test session. */
export function blocksSessionWrite(deviceId: string | null | undefined, sessionId: string | null | undefined): boolean {
  return isTestDeviceId(deviceId) && !isTestSession(sessionId);
}
