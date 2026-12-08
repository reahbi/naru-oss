// naru 기기 목록 · 허브 쪽 폐기 · 새 기기 코드(sec-devices, docs/specs/secretary.md §기기)
export { devices, deviceSockets, requireDevice, setDeviceExtras, setDeviceTokenIssuer } from './devices.instance.js';
export { createDevices, parseDeviceInfo, normalizeCode, DeviceError, ROLES, ROLE_LABEL, CODE_ALPHABET, CODE_LEN, CODE_TTL_MS, MAX_FAILS, LOCK_MS } from './devices.service.js';
export type { Devices, DeviceStore, DeviceInfo } from './devices.service.js';
export { createDeviceSockets, DEVICE_REVOKED_CLOSE } from './devices.sockets.js';
export { createDevicesRouter, createDevicePairRouter } from './devices.routes.js';
export { allTestDeviceNames, blocksSessionWrite, isRealPhoneDeviceId, isTestDeviceId, isTestDeviceName, isTestProject, isTestSession, noteSessionCreated, realPhoneNames, secretaryNameOfDevice, testDeviceNames, testProjectNames, TEST_DEVICE_CODE, TEST_DEVICE_MESSAGE, TEST_DEVICE_SETTINGS_CODE, TEST_DEVICE_SETTINGS_MESSAGE } from './test-device.js';
