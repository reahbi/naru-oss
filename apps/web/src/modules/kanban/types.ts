/** naru (M4): a work card as GET /api/board/cards returns it. */
export type BoardState = 'approval_wait' | 'review' | 'limit_wait' | 'running' | 'idle' | 'done';

export const BOARD_COLUMNS: BoardState[] = ['approval_wait', 'review', 'limit_wait', 'running', 'idle', 'done'];
export const MINE_STATES = new Set<BoardState>(['approval_wait', 'review']);

export type BoardCard = {
  sessionId: string;
  projectPath: string | null;
  projectId: string | null;
  projectName: string | null;
  sessionTitle: string | null;
  provider: string;
  purpose: string | null;
  purposeSource: 'user' | 'claude' | 'auto' | null;
  doneCriteria: string | null;
  criteriaSource: 'user' | 'claude' | 'auto' | null;
  closer: 'claude' | 'user' | null;
  checklist: Array<{ t: string; done: boolean }>;
  newTask: string | null;
  locks: { purpose?: boolean; doneCriteria?: boolean; closer?: boolean };
  state: BoardState;
  stateSince: string;
  waitingFor: { kind: string; detail: string; until?: string | null } | null;
  summary: string | null;
  nextStep: string | null;
  evidence: string[];
  decisions: Array<{ at: string; text: string }>;
  prUrl: string | null;
  pinned: boolean;
  failureStreak: number;
  lastActivityAt: string;
  /** naru (M7): another computer's card, through the Mac hub. */
  computerId?: string;
  computerName?: string;
};

export type PendingRequest = {
  requestId: string;
  toolName: string;
  input?: Record<string, unknown>;
};

export const cardTitle = (card: Pick<BoardCard, 'purpose' | 'sessionTitle' | 'sessionId'>): string =>
  (card.purpose || card.sessionTitle || card.sessionId).replace(/\s+/g, ' ').trim();
