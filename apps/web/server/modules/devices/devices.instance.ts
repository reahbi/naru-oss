import { appConfigDb, devicesDb } from '@/modules/database/index.js';

import { createDeviceSockets } from './devices.sockets.js';
import { createDevices, type DeviceStore } from './devices.service.js';

/** 서버 하나에 기기 목록 하나(허브 DB). */
export const deviceSockets = createDeviceSockets();

const store: DeviceStore = {
  ...devicesDb,
  kvGet: (key) => appConfigDb.get(key),
  kvSet: (key, value) => appConfigDb.set(key, value),
};

let issueToken: ((deviceId: string) => string) | null = null;
let extras: ((row: import('@/modules/database/index.js').DeviceRow) => Record<string, unknown>) | null = null;

export const devices = createDevices({
  store,
  sockets: deviceSockets,
  hubOrigin: () => (process.env.NARU_TS_HOST ? `https://${process.env.NARU_TS_HOST}` : null),
  issueToken: (deviceId) => {
    if (!issueToken) throw new Error('토큰 발급기가 아직 없다');
    return issueToken(deviceId);
  },
  extras: (row) => extras?.(row) ?? {},
  log: (line) => console.log(line),
});

/** 승인된 새 기기가 받을 토큰(index.ts — auth 모듈의 generateToken을 끼운다). */
export function setDeviceTokenIssuer(fn: (deviceId: string) => string): void {
  issueToken = fn;
}
/** 목록에 덧붙일 것(비서: 비서 기기 이름의 앱 수 · 손발). */
export function setDeviceExtras(fn: typeof extras): void {
  extras = fn;
}

/** `NARU_REQUIRE_DEVICE=1`이면 기기 없는(옛) 토큰을 받지 않는다. 기본 꺼짐. */
export const requireDevice = (): boolean => process.env.NARU_REQUIRE_DEVICE === '1';
