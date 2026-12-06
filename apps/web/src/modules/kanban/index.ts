// naru (M4): the shared board store — session states pushed by the server's
// board events (sidebar marks, the first screen). The kanban tab was removed on
// 2026-11-02; the flow view (specs/flow.md) replaces it.
export { COLUMN_ICONS, COLUMN_LABELS, LIVE_STATES } from './cardStates';
export { default as SessionCardMark } from './SessionCardMark';
export { useBoardSync, useBoardCard, useBoardCards, boardApi } from './boardStore';
export { cardTitle, MINE_STATES } from './types';
export type { BoardCard, BoardState } from './types';
