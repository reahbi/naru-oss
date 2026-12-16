import express from 'express';
import type { IncomingMessage } from 'node:http';

import type { WorkLogRow } from '@/modules/database/repositories/work-log.db.js';
import {
  effectivePublicAuxProvider,
  ensurePublicReadyProviders,
  runPublicFlowSummaryWithGemini,
  type AuxProviderMode,
  type EffectiveAuxProvider,
} from '@/modules/providers/services/aux-ai.service.js';

/**
 * Open-source no-op stub for the optional proprietary secretary/hands module.
 * Shared multi-AI auxiliary fallback (Gemini flow summary) remains active via
 * `aux-ai.service.ts`.
 */
export const SECRETARY_ENABLED = false;

const noop = () => {};

export function attachSecretaryRelays(
  _sessionId: string,
  turns: WorkLogRow[],
): Array<{ row: WorkLogRow; relay: null }> {
  return turns.map((row) => ({ row, relay: null }));
}

export function isSecretaryRoom(_cwd: string | null | undefined): boolean {
  return false;
}

export function resetResidentAgyBrains(): void {}

export function effectiveAuxProvider(): EffectiveAuxProvider {
  return effectivePublicAuxProvider();
}

export function secretaryAuxMode(): AuxProviderMode {
  return 'auto';
}

export function runFlowSummaryWithGemini(input: {
  system: string;
  prompt: string;
  model: string;
  timeoutMs: number;
}) {
  return runPublicFlowSummaryWithGemini(input);
}

export function closeSecretaryAuxBrains(): void {}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function createSecretaryRouter(
  _secretary?: unknown,
  _deps?: {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    due?: { offer?: (m: any, o: any) => any; [k: string]: any };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    [k: string]: any;
  },
): express.Router {
  const router = express.Router();
  router.use((_req, res) => {
    res.status(404).json({ error: 'Secretary module is not enabled in this edition.' });
  });
  return router;
}

export function handleSecretaryConnection(
  ws: { close?: (code?: number, reason?: string) => void },
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  _deps?: any,
  _req?: IncomingMessage,
): void {
  try {
    ws.close?.(1008, 'Secretary module is not enabled in this edition.');
  } catch {
    // Ignore close errors on already-closed sockets.
  }
}

export function createLoopbackPort(_deps?: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  connect?: (socket: any, request: any) => any;
  userId?: () => number | null;
  isLocalSession?: (sessionId: string) => boolean;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  queue?: (input: { userId: number; sessionId: string; content: string; options: any }) => boolean;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  createLocal?: (input: { projectPath: string; title: string; provider?: any }) => Promise<any>;
  remoteForPath?: (projectPath: string) => { id: string; name: string } | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  createRemote?: (ref: { id: string; name: string }, input: { projectPath: string; title: string; provider?: any }) => Promise<any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  sendOptions?: () => any;
  newSessionModel?: (provider: string) => Promise<string | null>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  findModel?: (provider: string, token: string, ref?: { id: string; name: string } | null) => Promise<any>;
  log?: (line: string) => void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
}): any {
  return null;
}

export async function ensureReadyProviders(): Promise<void> {
  await ensurePublicReadyProviders();
}
export function listSecretaryTurns(_limit?: number): unknown[] { return []; }
export function listSecretaryDispatches(_limit?: number): unknown[] { return []; }
export function listSecretaryItems(_limit?: number): unknown[] { return []; }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function noteFlowSummarized(..._args: any[]): void {}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function noteVoiceReplySpoken(..._args: any[]): void {}
export function secretaryReportLength(): 'current' | 'short' { return 'current'; }
export function secretaryTtsPreference(): { voice?: string; tone?: string } { return {}; }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function secretaryVoiceSample(..._args: any[]): Promise<null> { return null; }
export function setSecretaryVoiceReply(_v: {
  wasPlayed: (id: string) => unknown;
  markReported: (id: string) => unknown;
  whenDone: (id: string) => unknown;
} | null): void {}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function setSecretaryDispatchPort(_v: any): void {}
export function setSecretaryRuntime(_v: {
  pendingApprovals?: (sessionId: string) => unknown[];
  awaitingIds?: () => string[];
  runningIds?: () => string[];
}): void {}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function setSecretaryStatus(_v: any): void {}
export function setSecretaryRepoRemotes(_v: {
  list?: () => Array<{ id: string; name: string }>;
  answering?: () => string[];
  fetch?: (id: string, timeoutMs?: number) => Promise<unknown>;
}): void {}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function secretaryOnCardChanged(..._args: any[]): void {}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function secretaryOnTurnSettled(..._args: any[]): void {}
export function secretarySendOptions(): Record<string, unknown> { return {}; }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function secretaryLaneFor(_device?: any): any { return null; }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function offerSecretaryDue(..._args: any[]): null { return null; }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function secretaryItemFor(_id?: any): null { return null; }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function setSecretaryItemDue(..._args: any[]): null { return null; }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function parseSecretaryWhen(_text?: any): null { return null; }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function secretaryDeviceOf(_req?: any): string | null { return null; }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function secretaryIsTestRequest(_req?: any): boolean { return false; }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function secretaryLaneOf(_req?: any): 'real' | 'test' { return 'real'; }

export const secretary = { start: noop, close: noop };
export const secretaryDue = { start: noop, close: noop };
export const secretaryLanes = { close: noop };
export const secretaryLearner = { start: noop, close: noop };
export const secretaryBriefer = {};
export const secretaryRelays = {};
export const secretaryClips = {};
export const secretaryDispatcher = {};
export const secretaryHistory = {};
export const secretaryPhone = {};
export const secretaryHome = {};
export const secretaryProjects = {};
export const secretaryRepos = {};
export const secretaryApps = {};
export const secretaryHandsHub = {};
export const secretaryHands = {};
export const secretaryStreamDeps = {};
