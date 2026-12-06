// naru (M4, docs/specs/kanban.md): work cards and the kanban board.
// board: used by the Claude runtime (session events, update_card) and the routes.
export { board, boardChangeListeners, isRegisteredProjectPath, notifyTurnSettled, turnSettledListeners } from './board.instance.js';
export type { TurnSettled } from './board.instance.js';
export {
  BOARD_STATES,
  checklistFromTodoWrite,
  compactTitle,
  createBoardService,
  renderCardContext,
} from './board.service.js';
export type { BoardService, BoardState, Card, CardUpdate, ChecklistItem } from './board.service.js';
// createBoardRouter: used by the server entrypoint to mount /api/board.
export { createBoardRouter } from './board.routes.js';
