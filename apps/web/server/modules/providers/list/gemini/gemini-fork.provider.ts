import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { forkAcpSession, type AcpForkOptions } from '@/modules/providers/list/gemini/gemini-acp.run.js';
import { resolveGeminiCliPath, withCliDirOnPath } from '@/shared/gemini-cli-path.js';
import type { IProviderFork } from '@/shared/interfaces.js';
import { AppError } from '@/shared/utils.js';

type ForkRunner = (options: AcpForkOptions) => Promise<{ sessionId: string }>;
let forkRunner: ForkRunner = forkAcpSession;

/** Tests replace the ACP fork subprocess with a fake; returns the undo handle. */
export function setGeminiForkRunnerForTests(runner: ForkRunner): () => void {
  forkRunner = runner;
  return () => {
    forkRunner = forkAcpSession;
  };
}

/**
 * Extracts the numeric `step_index` from either naru's transcript anchor
 * (`agy_step_<N>` / `agy_step_<N>_dup_<K>`) or agy's ACP messageId (`step-<N>`).
 */
export function parseAgyStepFromAnchor(anchorId: string | null | undefined): number | null {
  const raw = String(anchorId ?? '').trim();
  if (!raw) return null;
  const match = /^(?:agy_step_|step-)(\d+)(?:_dup_\d+)?$/.exec(raw);
  if (!match) return null;
  const step = Number.parseInt(match[1], 10);
  return Number.isInteger(step) && step >= 0 ? step : null;
}

type AgyTurnSummary = {
  userStep: number;
  lastPlannerStep: number | null;
  lastStepInTurn: number;
};

function resolveReadableTranscriptPath(jsonlPath: string): string {
  if (path.basename(jsonlPath) === 'transcript.jsonl') {
    const fullPath = path.join(path.dirname(jsonlPath), 'transcript_full.jsonl');
    if (fsSync.existsSync(fullPath)) return fullPath;
  }
  return jsonlPath;
}

/**
 * Reads an agy transcript and groups steps into user turns.
 * Each turn starts at a `USER_EXPLICIT` `USER_INPUT` step and runs through the
 * step right before the next `USER_EXPLICIT` `USER_INPUT`.
 */
export async function readAgyTurnSummaries(jsonlPath: string): Promise<AgyTurnSummary[]> {
  let content: string;
  try {
    content = await fs.readFile(resolveReadableTranscriptPath(jsonlPath), 'utf8');
  } catch {
    return [];
  }

  const turns: AgyTurnSummary[] = [];
  let current: AgyTurnSummary | null = null;

  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    const stepIndex = typeof entry.step_index === 'number' && Number.isInteger(entry.step_index)
      ? entry.step_index
      : null;
    if (stepIndex === null) continue;

    if (entry.type === 'USER_INPUT' && (!entry.source || entry.source === 'USER_EXPLICIT')) {
      current = {
        userStep: stepIndex,
        lastPlannerStep: null,
        lastStepInTurn: stepIndex,
      };
      turns.push(current);
      continue;
    }

    if (current) {
      if (stepIndex > current.lastStepInTurn) current.lastStepInTurn = stepIndex;
      if (entry.type === 'PLANNER_RESPONSE') {
        current.lastPlannerStep = stepIndex;
      }
    }
  }

  return turns;
}

/**
 * Resolves the agy ACP `messageId` (`step-<N>`) and transcript copy ceiling
 * when forking a conversation up through `upToAnchorId` (inclusive of that turn).
 *
 * Returns `null` when forking the full conversation (or when `upToAnchorId`
 * already names the final turn), so `session/fork` runs without truncation.
 */
export async function resolveAgyForkCut(
  jsonlPath: string,
  upToAnchorId?: string,
): Promise<{ messageId: string; maxStepIndex: number } | null> {
  if (!upToAnchorId) return null;
  const targetStep = parseAgyStepFromAnchor(upToAnchorId);
  if (targetStep === null) return null;

  // If the caller already passed an agy `step-<N>` reply id directly, honor it.
  if (/^step-\d+$/.test(upToAnchorId.trim())) {
    return { messageId: upToAnchorId.trim(), maxStepIndex: targetStep };
  }

  const turns = await readAgyTurnSummaries(jsonlPath);
  const turnIdx = turns.findIndex((turn) => turn.userStep === targetStep);
  if (turnIdx < 0) return null;
  // Forking at the last turn keeps the entire conversation.
  if (turnIdx === turns.length - 1) return null;

  const turn = turns[turnIdx];
  const cutStep = turn.lastPlannerStep ?? turn.lastStepInTurn;
  return {
    messageId: `step-${cutStep}`,
    maxStepIndex: turn.lastStepInTurn,
  };
}

/**
 * Resolves what to keep when the user edits the prompt identified by `anchorId`:
 * returns `null` for the first user message (start fresh), or the previous turn's
 * reply `step-<N>` for any subsequent message.
 */
export async function resolveAgyEditAnchor(
  jsonlPath: string,
  anchorId: string,
): Promise<{ found: boolean; resumeThroughId: string | null }> {
  const targetStep = parseAgyStepFromAnchor(anchorId);
  if (targetStep === null) {
    return { found: false, resumeThroughId: null };
  }

  const turns = await readAgyTurnSummaries(jsonlPath);
  const turnIdx = turns.findIndex((turn) => turn.userStep === targetStep);
  if (turnIdx < 0) {
    return { found: false, resumeThroughId: null };
  }

  if (turnIdx === 0) {
    return { found: true, resumeThroughId: null };
  }

  const previousTurn = turns[turnIdx - 1];
  const keepStep = previousTurn.lastPlannerStep ?? previousTurn.lastStepInTurn;
  return {
    found: true,
    resumeThroughId: `step-${keepStep}`,
  };
}

/**
 * agy's `session/fork` (measured on 1.6.7) copies history inside its internal
 * SQLite database (`conversations/<newId>.db`) but does NOT create
 * `brain/<newId>/.system_generated/logs/transcript.jsonl` until the first new
 * turn runs, at which point it appends starting from the next `step_index`.
 *
 * Copying the kept prefix of `transcript.jsonl` (and `transcript_full.jsonl` +
 * referenced media files) right after `session/fork` lets naru render the full
 * branched history immediately and seamlessly merges with agy's subsequent appends.
 */
export async function copyAgyForkTranscript(options: {
  sourceJsonlPath: string;
  sourceConversationId: string;
  targetConversationId: string;
  maxStepIndex: number | null;
  homedir?: string;
}): Promise<string> {
  const baseHome = options.homedir ?? os.homedir();
  const sourceLogsDir = path.dirname(options.sourceJsonlPath);
  const targetLogsDir = path.join(
    baseHome,
    '.gemini',
    'antigravity-cli',
    'brain',
    options.targetConversationId,
    '.system_generated',
    'logs',
  );
  const targetTranscriptPath = path.join(targetLogsDir, 'transcript.jsonl');

  await fs.mkdir(targetLogsDir, { recursive: true });

  const filterLines = (raw: string): string => {
    const kept: string[] = [];
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      if (options.maxStepIndex !== null) {
        try {
          const parsed = JSON.parse(trimmed) as { step_index?: unknown };
          if (typeof parsed.step_index === 'number' && parsed.step_index > options.maxStepIndex) {
            continue;
          }
        } catch {
          // Keep unparseable metadata lines as-is.
        }
      }
      // Rewrite any embedded file:// media URI from the source brain folder to the forked brain folder.
      kept.push(
        options.sourceConversationId
          ? trimmed.split(options.sourceConversationId).join(options.targetConversationId)
          : trimmed,
      );
    }
    return kept.length > 0 ? `${kept.join('\n')}\n` : '';
  };

  for (const filename of ['transcript.jsonl', 'transcript_full.jsonl']) {
    const src = path.join(sourceLogsDir, filename);
    if (!fsSync.existsSync(src)) continue;
    try {
      const raw = await fs.readFile(src, 'utf8');
      const filtered = filterLines(raw);
      await fs.writeFile(path.join(targetLogsDir, filename), filtered, 'utf8');
    } catch {
      // Best-effort copy; do not fail a completed ACP fork over optional transcript_full.
    }
  }

  // Copy logs/media assets if the source conversation had any saved images.
  const sourceMediaDir = path.join(sourceLogsDir, 'media');
  if (fsSync.existsSync(sourceMediaDir)) {
    const targetMediaDir = path.join(targetLogsDir, 'media');
    try {
      await fs.mkdir(targetMediaDir, { recursive: true });
      const entries = await fs.readdir(sourceMediaDir);
      for (const name of entries) {
        if (options.maxStepIndex !== null) {
          const stepMatch = /^step_(\d+)_/.exec(name);
          if (stepMatch && Number.parseInt(stepMatch[1], 10) > options.maxStepIndex) {
            continue;
          }
        }
        await fs.copyFile(path.join(sourceMediaDir, name), path.join(targetMediaDir, name)).catch(() => {});
      }
    } catch {
      // Optional media copy.
    }
  }

  return targetTranscriptPath;
}

/**
 * Forks a Gemini (`agy`) conversation via ACP `session/fork` and copies the
 * preserved transcript prefix into the new conversation's brain directory.
 */
export async function forkAgySessionWithTranscript(input: {
  providerSessionId: string;
  jsonlPath: string;
  projectPath: string;
  upToAnchorId?: string;
  homedir?: string;
}): Promise<{ providerSessionId: string; jsonlPath: string }> {
  const cliPath = resolveGeminiCliPath(process.env.AGY_PATH);
  if (!cliPath) {
    throw new AppError('Antigravity CLI (agy) is not available, so Gemini conversations cannot be branched.', {
      code: 'GEMINI_ACP_UNAVAILABLE',
      statusCode: 501,
    });
  }

  const cut = await resolveAgyForkCut(input.jsonlPath, input.upToAnchorId);
  const cwd = input.projectPath || os.tmpdir();
  const env = withCliDirOnPath(process.env, cliPath);

  const forked = await forkRunner({
    cliPath,
    env,
    cwd,
    sessionId: input.providerSessionId,
    ...(cut ? { messageId: cut.messageId } : {}),
  });

  const targetTranscriptPath = await copyAgyForkTranscript({
    sourceJsonlPath: input.jsonlPath,
    sourceConversationId: input.providerSessionId,
    targetConversationId: forked.sessionId,
    maxStepIndex: cut ? cut.maxStepIndex : null,
    homedir: input.homedir,
  });

  return {
    providerSessionId: forked.sessionId,
    jsonlPath: targetTranscriptPath,
  };
}

/**
 * Branches a Gemini (`agy`) conversation into an independent session using
 * Antigravity CLI's ACP `session/fork` (added in agy 1.5.28).
 */
export class GeminiForkProvider implements IProviderFork {
  async forkSession(input: {
    providerSessionId: string;
    jsonlPath: string;
    projectPath: string;
    upToAnchorId?: string;
    title?: string;
  }): Promise<{ providerSessionId: string; jsonlPath: string }> {
    return forkAgySessionWithTranscript({
      providerSessionId: input.providerSessionId,
      jsonlPath: input.jsonlPath,
      projectPath: input.projectPath,
      upToAnchorId: input.upToAnchorId,
    });
  }
}
