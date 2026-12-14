/**
 * 시험 폰 가르기(phone-isolation, 2026-12-08 사용자: “시험 폰에서 한 일이 실사용 폰에 아무 영향도 주면 안 된다”).
 *
 * - **시험 폰**: 기기 목록(`naru_devices`)의 비서 기기 이름 또는 이름이 비서 설정 `testDevices`에 있거나, 자리(role)가 `test`인 기기.
 *   기기를 모르는 요청(옛 토큰 · 웹)은 실사용으로 본다(예전 그대로).
 * - **시험 세션**: 시험 폰이 만든 세션(`naru_test_sessions` — 새 세션 · 갈래 · 일정 새 대화) 또는 시험 프로젝트의 세션.
 *   시험 프로젝트는 경로의 폴더 이름 하나가 목록(`naru_test_projects`, 기본 `naru-scratch`)에 있거나 `naru-scratch…`로 시작하는 것
 *   (흐름이 빼는 시험 프로젝트와 같은 규칙 — work-log.db.ts `isTestProjectPath`, 그 안의 워크트리도).
 * - 시험 폰은 시험 세션에만 쓴다. 2026-12-03 Note20의 운전 화면이 시험 문장을 방금 S24로 쓰던 실사용 세션에 보내 76초 돌았고,
 *   12-05에는 실사용 세션의 모델을 바꿨다.
 *
 * 비서 설정은 비서 모듈을 거치지 않고 저장된 JSON에서 읽는다 — 비서 모듈은 공개본에 없다(oss-secretary-split).
 */
import { appConfigDb, devicesDb, isTestProjectPath, projectsDb, sessionsDb, testSessionsDb } from '@/modules/database/index.js';

/** 시험 폰이 실사용 세션을 바꾸려 할 때의 거절(웹소켓 `protocol_error`의 code · HTTP 403의 code). */
export const TEST_DEVICE_CODE = 'TEST_DEVICE_REAL_SESSION';
export const TEST_DEVICE_MESSAGE = '시험 폰은 실사용 세션을 바꾸지 않아요 — 시험 세션에서 해 주세요';
/** 시험 폰이 모두가 쓰는 설정(기본 모델 · 알림 · 비서 설정 …)을 바꾸려 할 때. */
export const TEST_DEVICE_SETTINGS_CODE = 'TEST_DEVICE_GLOBAL_SETTING';
export const TEST_DEVICE_SETTINGS_MESSAGE = '시험 폰은 실사용 설정을 바꾸지 않아요';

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

/** 비서 설정 `testDevices`(비서 기기 이름 — 폰 모델명, 예 TEST-PHONE-01). */
export function testDeviceNames(): Set<string> {
  return new Set(strings((readJson(SECRETARY_SETTINGS_KEY) as { testDevices?: unknown } | null)?.testDevices));
}

/** 시험 폰들의 비서 기기 이름: 설정 `testDevices` ∪ 기기 목록의 role=test 기기(비서 기기 이름 · 이름). 비서의 레인 · 늘 연습이 이것 하나로 가른다. */
export function allTestDeviceNames(settingNames: Iterable<string> = testDeviceNames()): Set<string> {
  const out = new Set(settingNames);
  try {
    for (const d of devicesDb.listDevices()) {
      if (d.role !== 'test' || d.revoked_at) continue;
      if (d.secretary_name) out.add(d.secretary_name);
      out.add(d.name);
    }
  } catch { /* 설정 것만 */ }
  return out;
}

/** 비서 기기 이름(소리 줄기 · `?device=`)이 시험 폰인가. 기기 목록의 role=test인 기기의 이름도 시험 폰이다. */
export function isTestDeviceName(name: string | null | undefined): boolean {
  if (!name) return false;
  if (testDeviceNames().has(name)) return true;
  try {
    return devicesDb.listDevices().some((d) => d.role === 'test' && !d.revoked_at && (d.secretary_name === name || d.name === name));
  } catch {
    return false;
  }
}

/** 기기 토큰의 기기 id(`req.deviceId` · 웹소켓 `user.deviceId`)가 시험 폰인가. 모르면 false(실사용). */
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
 * 기기 목록에 있는 실사용 폰인가(폐기 안 됨 · 시험 폰 아님). 시험 세션의 소리 · 알림 · 보고는 **이 기기들에만 안 간다** — 데스크톱 끝점
 * (`naru-desktop-*`) · 웹 · 기기를 모르는 연결은 예전처럼 받는다(naru-scratch 세션은 데스크톱에서도 쓴다).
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

/** 실사용 폰들의 비서 기기 이름(시험 세션 보고를 이 폰들의 소리 줄기에서 뺀다). */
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
 * 기기 id → 비서 기기 이름(비서가 쓰는 이름 — 없으면 기기 이름). 모르면 null. 시험 폰이면 시험 폰 목록(testDevices ∪ role=test)에 든
 * 이름을 고른다 — 그 이름으로 비서가 시험 레인을 고른다.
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

/** 시험 프로젝트 이름들(설정 `naru_test_projects`가 있으면 그것, 없으면 naru-scratch). */
export function testProjectNames(): string[] {
  const set = readJson(TEST_PROJECTS_KEY);
  return Array.isArray(set) ? strings(set) : [...DEFAULT_TEST_PROJECTS];
}

/** 시험 프로젝트의 경로인가 — 폴더 이름 하나가 목록에 있거나(그 안의 워크트리 포함) naru-scratch…, 또는 그 프로젝트의 보이는 이름이 목록에 있다. */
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

/** 시험 세션인가: 시험 폰이 만든 세션이거나 시험 프로젝트의 세션. 이 컴퓨터가 모르는 세션(다른 컴퓨터)은 만든 기록으로만 본다. */
export function isTestSession(sessionId: string | null | undefined): boolean {
  if (!sessionId) return false;
  try {
    if (testSessionsDb.has(sessionId)) return true;
    const row = sessionsDb.getSessionById(sessionId);
    // naru (cross-model-subagents): 맡긴 일(run_agent)의 숨은 하위 대화는 서버가 만든다 — 맡긴 대화를 따른다.
    // 안 그러면 시험 폰이 시험 대화에서 맡긴 일의 허락을 눌러도 "실사용 세션"으로 거절됐다(2026-12-13 실기).
    const parent = row?.subagent_parent_session_id;
    if (parent && parent !== sessionId && testSessionsDb.has(parent)) return true;
    return isTestProject(row?.project_path ?? null);
  } catch {
    return false;
  }
}

/** 시험 폰이 세션을 만들었다 — 시험 세션으로 적는다(시험 폰이 아니면 아무것도 안 한다). */
export function noteSessionCreated(sessionId: string | null | undefined, deviceId: string | null | undefined): void {
  if (!sessionId || !deviceId || !isTestDeviceId(deviceId)) return;
  try {
    testSessionsDb.add(sessionId, deviceId);
  } catch (error) {
    console.warn('[test-device] 시험 세션을 적지 못했다:', error instanceof Error ? error.message : error);
  }
}

/** 이 기기가 이 세션을 바꾸면 안 되나: 시험 폰이고 시험 세션이 아니면 true. */
export function blocksSessionWrite(deviceId: string | null | undefined, sessionId: string | null | undefined): boolean {
  return isTestDeviceId(deviceId) && !isTestSession(sessionId);
}
