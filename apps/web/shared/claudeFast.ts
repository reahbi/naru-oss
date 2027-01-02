/** Claude Fast mode options for a model: CLI default plus optional Settings override. */
export type ClaudeFastOptions = { default: boolean; chosen?: boolean };

/** Effective default Fast mode for a Claude model: Settings choice if picked, else CLI default. */
export function defaultClaudeFast(available?: ClaudeFastOptions): boolean {
  if (typeof available?.chosen === 'boolean') return available.chosen;
  return available?.default ?? false;
}

/** Validates an explicit boolean Fast mode request against whether the model supports it. */
export function resolveClaudeFast(value: unknown, available?: ClaudeFastOptions): boolean | undefined {
  if (typeof value !== 'boolean' || !available) return undefined;
  return value;
}
