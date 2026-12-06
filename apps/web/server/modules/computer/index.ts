// createComputerRouter: used by the server entrypoint to mount /api/computer (naru M3).
export { createComputerRouter, readComputerStatus } from './computer.routes.js';
export type { ComputerStatusDependencies } from './computer.routes.js';
export { readComputerInfo, updateComputerInfo } from './computer.service.js';
