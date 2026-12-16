// naru device list, revocation on the hub and new-device codes (sec-devices, docs/specs/secretary.md §기기, "devices")
export { devices, deviceSockets, requireDevice, setDeviceExtras, setDeviceTokenIssuer } from './devices.instance.js';
export { createDevices, parseDeviceInfo, normalizeCode, DeviceError, ROLES, roleLabel, CODE_ALPHABET, CODE_LEN, CODE_TTL_MS, MAX_FAILS, LOCK_MS } from './devices.service.js';
export type { Devices, DeviceStore, DeviceInfo } from './devices.service.js';
export { createDeviceSockets, DEVICE_REVOKED_CLOSE } from './devices.sockets.js';
export { createDevicesRouter, createDevicePairRouter } from './devices.routes.js';
export { allTestDeviceNames, blocksSessionWrite, isRealPhoneDeviceId, isTestDeviceId, isTestDeviceName, isTestProject, isTestSession, noteSessionCreated, realPhoneNames, secretaryNameOfDevice, testDeviceNames, testProjectNames, TEST_DEVICE_CODE, testDeviceMessage, TEST_DEVICE_SETTINGS_CODE, testDeviceSettingsMessage } from './test-device.js';
