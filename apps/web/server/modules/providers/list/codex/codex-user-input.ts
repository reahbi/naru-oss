/**
 * naru (codex-parity G5 · G7): what Codex asks the user — its own question
 * tool (`item/tool/requestUserInput`) and an MCP server's form
 * (`mcpServer/elicitation/request`) — on naru's choice card
 * (`AskUserQuestion`), the same card Claude's questions and Gemini's ACP
 * elicitations use.
 */
import {
  buildAcpElicitationResponse,
  parseAcpElicitation,
  type ParsedAcpElicitation,
} from '@/modules/providers/list/gemini/gemini-acp-elicitation.js';
import type { ProviderPermissionDecision } from '@/shared/types.js';

type AnyRecord = Record<string, any>;

export type CardQuestion = {
  question: string;
  header?: string;
  options: Array<{ label: string; description?: string }>;
  /** Typed into a hidden field; the answer is not shown back on the card. */
  secret?: boolean;
};

export type ParsedCodexUserInput = {
  toolInput: { questions: CardQuestion[] };
  /** Codex's question id for each card question, in order. */
  ids: string[];
  secret: boolean[];
};

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** Codex's `item/tool/requestUserInput` as the card's questions; null when it asks nothing. */
export function parseCodexUserInput(params: AnyRecord | null | undefined): ParsedCodexUserInput | null {
  const raw = Array.isArray(params?.questions) ? params!.questions : [];
  const questions: CardQuestion[] = [];
  const ids: string[] = [];
  const secret: boolean[] = [];
  for (const entry of raw) {
    const id = text(entry?.id);
    const question = text(entry?.question) || text(entry?.header);
    if (!id || !question) continue;
    const options = (Array.isArray(entry?.options) ? entry.options : [])
      .map((option: AnyRecord) => ({ label: text(option?.label), description: text(option?.description) }))
      .filter((option: { label: string }) => option.label)
      .map((option: { label: string; description: string }) => (option.description ? option : { label: option.label }));
    const isSecret = entry?.isSecret === true;
    questions.push({
      question,
      ...(text(entry?.header) && text(entry?.header) !== question ? { header: text(entry.header) } : {}),
      options,
      ...(isSecret ? { secret: true } : {}),
    });
    ids.push(id);
    secret.push(isSecret);
  }
  return questions.length ? { toolInput: { questions }, ids, secret } : null;
}

/**
 * The card's answer as Codex's `ToolRequestUserInputResponse`. Skipped or
 * refused: no answers, which Codex reads as "the user did not answer".
 * `shown` is what the card may show back (secret answers left out).
 */
export function buildCodexUserInputResponse(
  parsed: ParsedCodexUserInput,
  decision: ProviderPermissionDecision | null | undefined,
): { response: { answers: Record<string, { answers: string[] }> }; shown: Record<string, string> } {
  const answers: Record<string, { answers: string[] }> = {};
  const shown: Record<string, string> = {};
  if (!decision?.allow) return { response: { answers }, shown };
  const given = (decision.updatedInput as AnyRecord | undefined)?.answers;
  if (!given || typeof given !== 'object') return { response: { answers }, shown };
  parsed.toolInput.questions.forEach((question, index) => {
    const value = text(given[question.question]);
    if (!value) return;
    answers[parsed.ids[index]] = { answers: [value] };
    if (!parsed.secret[index]) shown[question.question] = value;
  });
  return { response: { answers }, shown };
}

export type ParsedCodexMcpElicitation =
  | { kind: 'form'; form: ParsedAcpElicitation }
  | { kind: 'url'; url: string; message: string; serverName: string };

/**
 * An MCP server's request as something the card can ask: a form (`form`), or a
 * page to open in a browser (`url`, e.g. a sign-in). Other kinds (OpenAI's own
 * forms, device verification) are not handled: null, declined as before.
 */
export function parseCodexMcpElicitation(params: AnyRecord | null | undefined): ParsedCodexMcpElicitation | null {
  if (!params) return null;
  if (params.mode === 'form') {
    const form = parseAcpElicitation({ mode: 'form', message: params.message, requestedSchema: params.requestedSchema } as never);
    return form ? { kind: 'form', form } : null;
  }
  if (params.mode === 'url' && /^https?:\/\//i.test(text(params.url))) {
    return { kind: 'url', url: text(params.url), message: text(params.message), serverName: text(params.serverName) };
  }
  return null;
}

/** A form's card answer as the MCP response (`accept` with content, `decline`, `cancel`). */
export function buildCodexMcpFormResponse(
  form: ParsedAcpElicitation,
  decision: ProviderPermissionDecision | null | undefined,
): { response: { action: string; content: unknown }; shown: Record<string, string> } {
  const { response, answers } = buildAcpElicitationResponse(form, decision);
  return { response: { action: response.action, content: (response as AnyRecord).content ?? null }, shown: answers };
}
