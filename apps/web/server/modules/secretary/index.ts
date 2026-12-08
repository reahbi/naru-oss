import express from 'express';
import type { IncomingMessage } from 'node:http';

import type { WorkLogRow } from '@/modules/database/repositories/work-log.db.js';
import {
  effectivePublicAuxProvider,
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

export type AttachedRelayInfo = {
  by: 'secretary';
  tid: string;
  at: string;
  mode: string | null;
  applied: string | null;
  utterance: string | null;
  changes: unknown[];
};

const noop = () => {};

export function attachSecretaryRelays(
  _sessionId: string,
  turns: WorkLogRow[],
): Array<{ row: WorkLogRow; relay: AttachedRelayInfo | null }> {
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

export function createSecretaryRouter(..._args: unknown[]): express.Router {
  const router = express.Router();
  router.use((_req, res) => {
    res.status(404).json({ error: 'Secretary module is not enabled in this edition.' });
  });
  return router;
}

export function handleSecretaryConnection(
  ws: { close?: (code?: number, reason?: string) => void },
  _deps?: unknown,
  _req?: IncomingMessage,
): void {
  try {
    ws.close?.(1008, 'Secretary module is not enabled in this edition.');
  } catch {
    // Ignore close errors on already-closed sockets.
  }
}

export function createLoopbackPort(_deps?: unknown): unknown {
  return null;
}

export async function ensureReadyProviders(): Promise<void> {}
export function listSecretaryTurns(_limit?: number): unknown[] { return []; }
export function listSecretaryDispatches(_limit?: number): unknown[] { return []; }
export function listSecretaryItems(_limit?: number): unknown[] { return []; }
export function noteFlowSummarized(..._args: unknown[]): void {}
export function noteVoiceReplySpoken(..._args: unknown[]): void {}
export function secretaryReportLength(): number { return 0; }
export function secretaryTtsPreference(): { voice?: string; tone?: string } { return {}; }
export async function secretaryVoiceSample(..._args: unknown[]): Promise<null> { return null; }
export function setSecretaryVoiceReply(_v: unknown): void {}
export function setSecretaryDispatchPort(_v: unknown): void {}
export function setSecretaryRuntime(_v: unknown): void {}
export function setSecretaryStatus(_v: unknown): void {}
export function setSecretaryLearnClock(_v: unknown): void {}
export function setSecretaryRepoRemotes(_v: unknown): void {}
export function secretaryOnCardChanged(..._args: unknown[]): void {}
export function secretaryOnTurnSettled(..._args: unknown[]): void {}
export function secretarySendOptions(): Record<string, unknown> { return {}; }
export function secretaryLaneFor(_device?: unknown): unknown { return null; }
export function offerSecretaryDue(..._args: unknown[]): null { return null; }
export function secretaryItemFor(_id?: unknown): null { return null; }
export function setSecretaryItemDue(..._args: unknown[]): null { return null; }
export function parseSecretaryWhen(_text?: unknown): null { return null; }
export function secretaryDeviceOf(_req?: unknown): string | null { return null; }
export function secretaryIsTestRequest(_req?: unknown): boolean { return false; }
export function secretaryLaneOf(_req?: unknown): 'real' | 'test' { return 'real'; }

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
