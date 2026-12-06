import type { AcpElicitationRequest, AcpElicitationResponse } from '@/modules/providers/list/gemini/gemini-acp.run.js';
import type { ProviderPermissionDecision } from '@/shared/types.js';

type AnyRecord = Record<string, any>;

export type AcpElicitationOption = {
  /** Schema value to send back in `content` (e.g. "1"). */
  value: string;
  /** Human-readable label shown on the card (e.g. "Red"). */
  label: string;
  description?: string;
};

export type AcpElicitationField = {
  /** Primary schema property key (e.g. "q1"). */
  key: string;
  /** Sibling free-form property key when present (e.g. "q1_other"). */
  otherKey: string | null;
  question: string;
  multiSelect: boolean;
  options: AcpElicitationOption[];
};

export type ParsedAcpElicitation = {
  toolInput: {
    questions: Array<{
      question: string;
      options: Array<{ label: string; description?: string }>;
      multiSelect?: boolean;
    }>;
  };
  fields: AcpElicitationField[];
};

function readObject(value: unknown): AnyRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as AnyRecord) : null;
}

function readChoiceEntries(schema: AnyRecord | null): AcpElicitationOption[] {
  if (!schema) return [];
  const rawList = Array.isArray(schema.oneOf)
    ? schema.oneOf
    : Array.isArray(schema.anyOf)
      ? schema.anyOf
      : null;
  if (rawList) {
    const out: AcpElicitationOption[] = [];
    for (const entry of rawList) {
      const rec = readObject(entry);
      if (!rec) continue;
      const rawValue = rec.const ?? rec.enum?.[0];
      if (rawValue === undefined || rawValue === null) continue;
      const value = String(rawValue);
      const label = typeof rec.title === 'string' && rec.title.trim() ? rec.title.trim() : value;
      const description = typeof rec.description === 'string' && rec.description.trim() ? rec.description.trim() : undefined;
      out.push({ value, label, ...(description ? { description } : {}) });
    }
    return out;
  }
  if (Array.isArray(schema.enum)) {
    return schema.enum
      .filter((entry: unknown) => entry !== undefined && entry !== null)
      .map((entry: unknown) => {
        const str = String(entry);
        return { value: str, label: str };
      });
  }
  return [];
}

/** Sort `q1`, `q2`, ..., `q10` numerically while preserving relative order for other keys. */
function sortPropertyKeys(keys: string[]): string[] {
  return keys
    .map((key, index) => {
      const match = /^q(\d+)$/.exec(key);
      return { key, index, num: match ? Number(match[1]) : null };
    })
    .sort((a, b) => {
      if (a.num !== null && b.num !== null) return a.num - b.num;
      if (a.num !== null) return -1;
      if (b.num !== null) return 1;
      return a.index - b.index;
    })
    .map((entry) => entry.key);
}

/**
 * Translates an ACP `elicitation/create` form request (agy's `ask_question` wire
 * format: `q1`/`q1_other`, `q2`/`q2_other`, …) into naru's canonical
 * `AskUserQuestion` card input and field mapping.
 *
 * Returns null when the request is not a form elicitation or carries no fields.
 */
export function parseAcpElicitation(request: AcpElicitationRequest | null | undefined): ParsedAcpElicitation | null {
  if (!request) return null;
  if (request.mode && request.mode !== 'form') return null;

  const schema = readObject(request.requestedSchema);
  const props = readObject(schema?.properties);
  if (!props) return null;

  const allKeys = Object.keys(props);
  const keySet = new Set(allKeys);
  const otherKeys = new Set<string>();
  for (const key of allKeys) {
    if (key.endsWith('_other') && keySet.has(key.slice(0, -'_other'.length))) {
      otherKeys.add(key);
    }
  }

  const primaryKeys = sortPropertyKeys(allKeys.filter((key) => !otherKeys.has(key)));
  const fields: AcpElicitationField[] = [];

  for (const key of primaryKeys) {
    const prop = readObject(props[key]);
    if (!prop) continue;

    const multiSelect = prop.type === 'array';
    const options = multiSelect
      ? readChoiceEntries(readObject(prop.items))
      : readChoiceEntries(prop);
    const question = (typeof prop.title === 'string' && prop.title.trim())
      || (typeof prop.description === 'string' && prop.description.trim())
      || (primaryKeys.length === 1 && typeof request.message === 'string' && request.message.trim())
      || key;
    const siblingOther = `${key}_other`;

    fields.push({
      key,
      otherKey: otherKeys.has(siblingOther) ? siblingOther : null,
      question,
      multiSelect,
      options,
    });
  }

  if (fields.length === 0) return null;

  return {
    toolInput: {
      questions: fields.map((field) => ({
        question: field.question,
        options: field.options.map((opt) => ({
          label: opt.label,
          ...(opt.description ? { description: opt.description } : {}),
        })),
        ...(field.multiSelect ? { multiSelect: true } : {}),
      })),
    },
    fields,
  };
}

/**
 * Splits a comma-joined multi-select answer back into matched option values and
 * any trailing free-form "Other" text, even when an option label itself contains
 * `, `.
 */
function splitMultiAnswer(answer: string, options: AcpElicitationOption[]): { values: string[]; other: string } {
  const exact = options.find((opt) => opt.label === answer);
  if (exact) return { values: [exact.value], other: '' };

  const values: string[] = [];
  let remaining = answer;
  // Options are rendered in order; match longest labels first at the front of the remaining string.
  const ordered = [...options].sort((a, b) => b.label.length - a.label.length);
  while (remaining.length > 0) {
    const match = ordered.find((opt) => remaining === opt.label || remaining.startsWith(`${opt.label}, `));
    if (!match) break;
    if (!values.includes(match.value)) values.push(match.value);
    remaining = remaining === match.label ? '' : remaining.slice(match.label.length + 2);
  }
  return { values, other: remaining.trim() };
}

/**
 * Converts a user's `AskUserQuestion` panel decision back into an ACP
 * `elicitation/create` response and the human-readable answers map for live cards.
 */
export function buildAcpElicitationResponse(
  parsed: ParsedAcpElicitation,
  decision: ProviderPermissionDecision | null | undefined,
): { response: AcpElicitationResponse; answers: Record<string, string> } {
  if (!decision) {
    return { response: { action: 'cancel' }, answers: {} };
  }
  if (!decision.allow) {
    return { response: { action: 'decline' }, answers: {} };
  }

  const updated = readObject(decision.updatedInput);
  const rawAnswers = readObject(updated?.answers) ?? {};
  const answers: Record<string, string> = {};
  const content: Record<string, unknown> = {};

  for (const field of parsed.fields) {
    const raw = rawAnswers[field.question];
    const answer = typeof raw === 'string' ? raw.trim() : '';
    if (!answer) continue;

    answers[field.question] = answer;

    if (field.multiSelect) {
      const { values, other } = splitMultiAnswer(answer, field.options);
      if (values.length > 0) {
        content[field.key] = values;
      }
      if (other) {
        if (field.otherKey) {
          content[field.otherKey] = other;
        } else if (field.options.length === 0) {
          content[field.key] = [other];
        }
      }
      continue;
    }

    const matched = field.options.find((opt) => opt.label === answer);
    if (matched) {
      content[field.key] = matched.value;
    } else if (field.otherKey) {
      content[field.otherKey] = answer;
    } else if (field.options.length === 0) {
      content[field.key] = answer;
    }
  }

  return { response: { action: 'accept', content }, answers };
}
