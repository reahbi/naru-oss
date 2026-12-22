// naru (naru-kit §6.5 ⑧): "다른 기기 연결" — mounted at /api/device-connect by the server entrypoint.
export { createDeviceConnectRouter, restartThroughSupervisor } from './device-connect.routes.js';
export { detectSupervisor, discoverNaruPeers, openThisComputer, readDeviceConnectStatus } from './device-connect.service.js';
export { createTailscaleCli, windowsNaruTaskRunning } from './tailscale-cli.js';
export { readEnvFile } from './env-file.js';
export {
  createDeviceTools,
  DEVICE_INSTRUCTIONS,
  DEVICE_INSTRUCTIONS_CLAUDE,
  DEVICE_INSTRUCTIONS_OTHER,
  DEVICE_PLUGIN_DIR,
  DEVICE_READ_TOOL_NAMES,
  DEVICE_SKILL_FILE,
  DEVICE_TOOL_NAMES,
  setDeviceToolDependencies,
} from './device-connect.tool.js';
