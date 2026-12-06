export { WS_OPEN_STATE, connectedClients } from './services/websocket-state.service.js';
export { createWebSocketServer } from './services/websocket-server.service.js';
export { chatRunRegistry, onRunSettled } from './services/chat-run-registry.service.js';
// Consumed by the providers module's sessions watcher, which announces the
// sessions it (re)indexed from disk through the same builder the chat gateway
// uses, so both paths put the identical delta on the wire.
// broadcastProjectsRefresh: the hub, when a computer its last sidebar list lacked answers again.
export { broadcastSessionUpserted, broadcastSessionUpsertedBatch, broadcastSessionsArchived, broadcastProjectsRefresh } from './services/session-upsert-broadcast.service.js';
// runDetachedChatTurn: used by the scheduled-messages module to run a turn
// from a timer, with no socket to stream to or report errors on.
export { runDetachedChatTurn } from './services/chat-websocket.service.js';
// handleChatConnection: the voice secretary (sec-dispatch) opens an in-process chat guest on it, so its
// sends take the phone's own chat.send / chat.steer path (hub relay, running-turn rules included).
export { handleChatConnection } from './services/chat-websocket.service.js';
export type { ProviderRuntimeGateway } from './services/chat-websocket.service.js';
