// sessionLock: used by the Claude runtime to lock a session for the length of a turn (naru, PLAN D8).
export { sessionLock, createSessionLock, describeHolder } from './session-lock.service.js';
export type { SessionLock, SessionLockState, AcquireResult } from './session-lock.service.js';
// createSessionLockRouter: used by the server entrypoint to mount GET /api/session-locks/:sessionId.
export { createSessionLockRouter } from './session-lock.routes.js';
