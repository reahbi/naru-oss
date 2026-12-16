import type { RealtimeClientConnection } from '@/shared/types.js';

/**
 * Numeric readyState for an open WebSocket connection.
 *
 * We keep this in module state so services that broadcast updates do not need
 * to import `ws` directly just to compare open/closed state.
 */
export const WS_OPEN_STATE = 1;

/**
 * Shared registry of active chat WebSocket connections.
 *
 * Project/session services publish realtime updates by iterating this set.
 */
export const connectedClients = new Set<RealtimeClientConnection>();

/**
 * naru phone-isolation: per chat connection, the device id of its device token (none for old tokens and the web). A test session's audio notice
 * (`speech_ready`) is sent only to a sandbox phone's connections (modules/devices/test-device.ts).
 */
export const clientDevices = new WeakMap<object, string | null>();
