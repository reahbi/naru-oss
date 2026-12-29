/**
 * Model families, in the spelling they are shown in. The provider reports a
 * full id (`claude-opus-5`, `claude-haiku-4-5-20251001`); the footer has room
 * for the family, and the exact id stays in the tooltip.
 */
const MODEL_FAMILY_LABELS: ReadonlyArray<readonly [token: string, label: string]> = [
  ['opus', 'Opus'],
  ['sonnet', 'Sonnet'],
  ['haiku', 'Haiku'],
  ['fable', 'Fable'],
  ['mythos', 'Mythos'],
];

/**
 * Shortens a reported model id to the label shown under a reply, or `null`
 * when there is nothing to show. Used by chat's MessageModelLabel.
 *
 * An id from no known family is shown verbatim rather than dropped, so an
 * unrecognized model still reports itself honestly. A `[1m]` suffix is kept as
 * "1M" instead of being folded into the base family: Claude Code writes the
 * base id on assistant rows today, but if a provider ever reports the 1M
 * variant it must not read as the 200K one.
 */
export const formatAnsweringModelLabel = (model: string | undefined): string | null => {
  const reportedModel = model?.trim();
  if (!reportedModel) {
    return null;
  }

  const normalized = reportedModel.toLowerCase();
  const family = MODEL_FAMILY_LABELS.find(([token]) => normalized.includes(token));
  if (!family) {
    return reportedModel;
  }

  return normalized.endsWith('[1m]') ? `${family[1]} 1M` : family[1];
};

/**
 * The composer's model button has little room, so a trailing "(…)" is dropped — except a
 * context size, which is a different model: "Opus (1M context)" reads "Opus 1M"
 * instead of looking exactly like plain "Opus".
 */
export const compactModelLabel = (label: string): string => (
  label
    .replace(/\s*\((\d+[KM])\s+context\)\s*$/i, ' $1')
    .replace(/\s*\([^)]*\)\s*$/, '')
);

const EFFORT_LABELS: Record<string, string> = {
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max',
  ultra: 'Ultra',
  ultracode: 'Ultracode',
};

const EFFORT_TAIL_HYPHEN = /^(.+)-(minimal|low|medium|high|xhigh|max|ultra|ultracode)$/i;
const EFFORT_TAIL_PARENS = /^(.+?)\s*\((minimal|low|medium|high|xhigh|max|ultra|ultracode)\)\s*$/i;
const IGNORED_MODELS = new Set(['auto', 'default', 'inherit']);

const RAIL_MODEL_FAMILIES: ReadonlyArray<readonly [pattern: RegExp, label: string]> = [
  [/\bopus\b|opus/i, 'Opus'],
  [/\bsonnet\b|sonnet/i, 'Sonnet'],
  [/\bhaiku\b|haiku/i, 'Haiku'],
  [/\bfable\b|fable/i, 'Fable'],
  [/\bmythos\b|mythos/i, 'Mythos'],
  [/^best$/i, 'Best'],
  [/flash[-_\s]?lite/i, 'Flash Lite'],
  [/\bneon\b|neon/i, 'Neon'],
  [/\bhydrogen\b|hydrogen/i, 'Hydrogen'],
  [/\bcarbon\b|carbon/i, 'Carbon'],
  [/\bhelium\b|helium/i, 'Helium'],
  [/\bflash\b/i, 'Flash'],
  [/^pro$/i, 'Pro'],
  [/\bastra\b|astra/i, 'Astra'],
  [/\bsol\b|-sol\b/i, 'Sol'],
  [/\bluna\b|-luna\b/i, 'Luna'],
  [/\bterra\b|-terra\b/i, 'Terra'],
];

export type FormattedAgentSpec = {
  /** Short chip label for the model (e.g. "Opus", "Neon", "Luna"), or null when none applies. */
  modelLabel: string | null;
  /** Short chip label for the reasoning effort (e.g. "High"), or null when absent/default. */
  effortLabel: string | null;
  /** Full raw model/effort text for tooltips. */
  title: string;
};

/**
 * Formats an agent's model and optional reasoning effort into compact chip
 * labels for the 320px right-hand agent rail (and its narrow-screen strip).
 *
 * Handles CLI-style combined names such as `gemini-4-neon-high` or
 * `Gemini Neon (High)` so the model and effort still render as separate chips.
 * Missing or default efforts return `null` so no chip is shown.
 */
export const formatAgentSpec = (
  model?: string | null,
  effort?: string | null,
): FormattedAgentSpec => {
  const rawModel = typeof model === 'string' ? model.trim() : '';
  const rawEffort = typeof effort === 'string' ? effort.trim() : '';

  let baseModel = rawModel;
  let extractedEffort = '';

  const parensMatch = EFFORT_TAIL_PARENS.exec(baseModel);
  if (parensMatch) {
    baseModel = parensMatch[1].trim();
    extractedEffort = parensMatch[2].toLowerCase();
  } else {
    const hyphenMatch = EFFORT_TAIL_HYPHEN.exec(baseModel);
    if (hyphenMatch) {
      baseModel = hyphenMatch[1].trim();
      extractedEffort = hyphenMatch[2].toLowerCase();
    }
  }

  const normalizedEffort = (rawEffort && rawEffort.toLowerCase() !== 'default' && rawEffort.toLowerCase() !== 'none'
    ? rawEffort.toLowerCase()
    : extractedEffort);
  const effortLabel = normalizedEffort
    ? (EFFORT_LABELS[normalizedEffort] ?? normalizedEffort.charAt(0).toUpperCase() + normalizedEffort.slice(1))
    : null;

  let modelLabel: string | null = null;
  if (baseModel && !IGNORED_MODELS.has(baseModel.toLowerCase())) {
    const compact = compactModelLabel(baseModel);
    const has1M = /\[1m\]|\b1m\b/i.test(baseModel);
    const matched = RAIL_MODEL_FAMILIES.find(([pattern]) => pattern.test(compact));
    if (matched) {
      modelLabel = has1M && !matched[1].includes('1M') ? `${matched[1]} 1M` : matched[1];
    } else {
      modelLabel = compact;
    }
  }

  const title = [rawModel, rawEffort && rawEffort.toLowerCase() !== 'default' ? rawEffort : '']
    .filter(Boolean)
    .join(' · ');

  return { modelLabel, effortLabel, title };
};
