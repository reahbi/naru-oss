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
 * naru phone-isolation: 채팅 연결마다 기기 토큰의 기기 id(옛 토큰 · 웹은 없음). 시험 세션의 소리 알림(`speech_ready`)은
 * 시험 폰의 연결에만 보낸다(modules/devices/test-device.ts).
 */
export const clientDevices = new WeakMap<object, string | null>();
