/** Codex app-server ids. 'default' explicitly selects Standard, even if the CLI uses Fast. */
export const CODEX_SPEEDS = ['default', 'priority', 'ultrafast'] as const;
export type CodexSpeed = typeof CODEX_SPEEDS[number];
export type CodexSpeedOptions = { values: CodexSpeed[]; default: CodexSpeed; chosen?: CodexSpeed };

export function isCodexSpeed(value: unknown): value is CodexSpeed {
  return CODEX_SPEEDS.some((speed) => speed === value);
}

/** Effective default speed for a model: the Settings choice while still supported, else the CLI/model default. */
export function defaultCodexSpeed(available?: CodexSpeedOptions): CodexSpeed {
  if (available?.chosen && available.values.includes(available.chosen)) return available.chosen;
  return available?.default ?? 'default';
}

/** A revoked selection must not request paid acceleration or silently switch to another paid tier. */
export function resolveCodexSpeed(value: unknown, available?: CodexSpeedOptions): CodexSpeed | undefined {
  if (value == null) return undefined;
  return isCodexSpeed(value) && available?.values.includes(value) ? value : 'default';
}
