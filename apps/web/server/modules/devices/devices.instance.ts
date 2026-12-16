import { appConfigDb, devicesDb } from '@/modules/database/index.js';

import { createDeviceSockets } from './devices.sockets.js';
import { createDevices, type DeviceStore } from './devices.service.js';

/** One device list per server (the hub's DB). */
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
    if (!issueToken) throw new Error('the token issuer is not set yet');
    return issueToken(deviceId);
  },
  extras: (row) => extras?.(row) ?? {},
  log: (line) => console.log(line),
});

/** The token an approved new device receives (index.ts plugs in the auth module's generateToken). */
export function setDeviceTokenIssuer(fn: (deviceId: string) => string): void {
  issueToken = fn;
}
/** What is added to the list (the secretary: app count and hands under the secretary device name). */
export function setDeviceExtras(fn: typeof extras): void {
  extras = fn;
}

/** With `NARU_REQUIRE_DEVICE=1`, an (old) token without a device is refused. Off by default. */
export const requireDevice = (): boolean => process.env.NARU_REQUIRE_DEVICE === '1';
