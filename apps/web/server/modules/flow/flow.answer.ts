/**
 * naru (2026-11-29, answering from the flow): what a session waits on, shaped for the flow's
 * [답하기], and the decision an answer turns into. The flow answers in place instead of
 * sending the person to the chat: a pick question by its options, a tool by allow / deny,
 * a plan by "go ahead". Everything else (several questions at once) stays in the chat.
 *
 * Pure functions: the routes give them the runtime's pending requests
 * (`getPendingApprovalsForSession`), so tests need no runtime.
 */

/** One request the runtime holds for a session. */
export type PendingEntry = { requestId?: unknown; toolName?: unknown; input?: unknown };

export type PendingOption = { label: string; description: string | null };

export type PendingView =
  | { kind: 'pick'; requestId: string; question: string; header: string | null; options: PendingOption[]; multi: boolean }
  | { kind: 'approval'; requestId: string; toolName: string; summary: string | null }
  | { kind: 'plan'; requestId: string; summary: string | null }
  /** Several questions in one request: answered in the chat. */
  | { kind: 'chat'; requestId: string; toolName: string };

export type Decision = { allow: boolean; updatedInput?: Record<string, unknown>; message?: string };

const PLAN_TOOLS = new Set(['ExitPlanMode', 'exit_plan_mode']);
const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

type Question = { question?: unknown; header?: unknown; multiSelect?: unknown; options?: Array<{ label?: unknown; description?: unknown }> };

function questionsOf(input: unknown): Question[] {
  const list = (input as { questions?: unknown } | null)?.questions;
  return Array.isArray(list) ? (list as Question[]) : [];
}

/** The one line that tells what a tool is about to do: the command, the file or the address. */
export function toolSummary(input: unknown): string | null {
  if (!input || typeof input !== 'object') return null;
  const record = input as Record<string, unknown>;
  for (const key of ['command', 'file_path', 'path', 'url', 'pattern', 'description', 'prompt']) {
    const value = text(record[key]);
    if (value) return clip(value.replace(/\s+/g, ' '), 160);
  }
  return null;
}

export function pendingView(entry: PendingEntry): PendingView | null {
  const requestId = text(entry.requestId);
  const toolName = text(entry.toolName);
  if (!requestId || !toolName) return null;
  if (toolName === 'AskUserQuestion') {
    const questions = questionsOf(entry.input);
    const first = questions[0];
    const question = text(first?.question);
    const options = (Array.isArray(first?.options) ? first.options : [])
      .map((option) => ({ label: text(option?.label), description: text(option?.description) || null }))
      .filter((option) => option.label);
    if (questions.length !== 1 || !question) return { kind: 'chat', requestId, toolName };
    return { kind: 'pick', requestId, question, header: text(first.header) || null, options, multi: first.multiSelect === true };
  }
  if (PLAN_TOOLS.has(toolName)) {
    const plan = text((entry.input as { plan?: unknown } | null)?.plan);
    return { kind: 'plan', requestId, summary: plan ? clip(plan.split('\n').find((line) => line.trim())?.replace(/^#+\s*/, '') ?? plan, 160) : null };
  }
  return { kind: 'approval', requestId, toolName, summary: toolSummary(entry.input) };
}

export function pendingViews(entries: unknown[]): PendingView[] {
  return (Array.isArray(entries) ? entries : []).map((entry) => pendingView((entry ?? {}) as PendingEntry)).filter((view): view is PendingView => view !== null);
}

/**
 * The decision for an answer from the flow, or an error the screen can show.
 * - pick: `choices` (option labels) and/or `text` (the person's own words), joined the
 *   way the chat's question panel does (`answers[question] = "a, b"`).
 * - approval / plan: `allow`.
 */
export function answerDecision(entry: PendingEntry, body: { choices?: unknown; text?: unknown; allow?: unknown }): { decision: Decision } | { error: string } {
  const view = pendingView(entry);
  if (!view) return { error: 'That request is no longer waiting.' };
  if (view.kind === 'chat') return { error: 'Answer this one in the chat.' };
  if (view.kind === 'pick') {
    const picked = (Array.isArray(body.choices) ? body.choices : []).map(text).filter((choice) => view.options.some((option) => option.label === choice));
    const own = clip(text(body.text), 2000);
    const answer = [...(view.multi ? picked : picked.slice(0, 1)), ...(own ? [own] : [])].join(', ');
    if (!answer) return { error: 'Pick an option or write an answer.' };
    const input = (entry.input && typeof entry.input === 'object' ? entry.input : {}) as Record<string, unknown>;
    return { decision: { allow: true, updatedInput: { ...input, answers: { [view.question]: answer } } } };
  }
  const allow = body.allow === true;
  return { decision: allow ? { allow: true } : { allow: false, message: 'The user declined this from the flow.' } };
}
