/**
 * Open-source no-op stub for secretary database tables.
 * Keeping `NARU_SECRETARY_TABLES_SCHEMA_SQL` empty ensures OSS databases do not
 * create unused proprietary secretary tables.
 */
export const NARU_SECRETARY_TABLES_SCHEMA_SQL = '';

export type SecretaryTurnRow = Record<string, unknown>;
export type SecretaryDispatchRow = {
  tid: string;
  at: string;
  text?: string | null;
  relay?: string | null;
  utterance?: string | null;
  [key: string]: unknown;
};
export type SecretaryReportRow = Record<string, unknown>;
export type SecretaryItemRow = Record<string, unknown>;
export type SecretaryOrchRunRow = Record<string, unknown>;

export const ITEM_KINDS = new Set(['new', 'send']);

export const secretaryDb = {
  insert: () => {},
  list: (): SecretaryTurnRow[] => [],
  lastPracticeSent: (): SecretaryTurnRow | null => null,
};

export const secretaryDispatchDb = {
  upsert: () => {},
  list: (): SecretaryDispatchRow[] => [],
  listSentTo: (_sessionId: string, _limit?: number): SecretaryDispatchRow[] => [],
  lastSent: (): SecretaryDispatchRow | null => null,
};

export const secretaryReportDb = {
  insert: () => {},
  list: (): SecretaryReportRow[] => [],
};

export const secretaryItemDb = {
  list: (_limit?: number): SecretaryItemRow[] => [],
};

export const secretaryOrchDb = {
  list: (): SecretaryOrchRunRow[] => [],
};
