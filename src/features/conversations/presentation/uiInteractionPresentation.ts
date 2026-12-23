import type { AgentInputAnswers, AgentInputRequest } from "../../../shared/contracts/types.js";
import type { UiField, UiFieldAnswer, UiFormDefinition, UiFormResult, UiInteractionState } from "../../../shared/contracts/uiForm.js";
import { Disclosure, DisclosureTrigger } from "../../../shared/lib/ui/content/disclosure.js";
import { TraceChevron } from "../../../shared/lib/ui/content/traceComponents.js";
import type { Children, UiRenderAdapter } from "../../../shared/lib/ui/renderAdapter.js";

/** Older turns also store approvals as inline confirmations. Network-only
 * requests share the title but have no command to show as a shell prompt. */
export function interactionCardClass(form: UiFormDefinition): string {
  return form.presentation === "inline" && form.title === "Codex · Approve command" && !form.fields.length
    && form.description?.split("\n\n", 2)[1] === "**Command**"
    ? "agent-input-card command-approval" : "agent-input-card";
}

export function renderInteractionHistory<E>(adapter: UiRenderAdapter<E>, cards: readonly E[]): { disclosure: E; body: E; count: E } {
  const count = adapter.element("span", {}, [String(cards.length)]);
  const summary = DisclosureTrigger(adapter, [
    TraceChevron(adapter), adapter.element("span", { class: "turn-section-meta" }, ["Interactions · ", count])
  ]);
  const body = adapter.element("div", { class: "turn-section-body" }, cards);
  const disclosure = Disclosure(adapter, summary, [body], { class: "turn-section agent-input-history" });
  return { disclosure, body, count };
}

export function renderInteractionSummary<E>(adapter: UiRenderAdapter<E>, title: string, fields: Children<E>): E {
  const summary = DisclosureTrigger(adapter, [TraceChevron(adapter), adapter.element("strong", {}, [title])]);
  const body = adapter.element("div", { class: "agent-input-disclosure-body" }, fields);
  return Disclosure(adapter, summary, [body], { class: "agent-input-disclosure" });
}

export function agentInputForm(request: AgentInputRequest): UiFormDefinition {
  return { title: "Question", description: request.blocking ? "Waiting for your answer" : "You can answer while the agent works",
    presentation: "inline", submit_label: "Submit answer", cancel_label: "Skip", show_cancel: true,
    actions: [{ id: "submit", label: "Submit answer", primary: true, requires: [] }],
    fields: request.questions.map((question) => question.options.length
      ? { id: question.id, type: question.multiSelect ? "checkbox" : "radio", label: question.question, required: true, allow_custom: true,
        secret: question.isSecret === true, custom_placeholder: "Or type your own answer…",
        ...(question.detail ? { description: question.detail } : {}),
        options: question.options.map((option) => ({ value: option.label, label: option.label, description: option.description })) }
      : { id: question.id, type: "input", label: question.question, required: true, secret: question.isSecret === true,
        ...(question.detail ? { description: question.detail } : {}), placeholder: "Type your answer…" }) };
}
/** Multi-select answers keep every selection; single-select answers stay one value
 * so existing Codex and API callers see the same shape they always did. */
export function agentFormAnswers(result: UiFormResult): AgentInputAnswers | null {
  if (result.status === "cancelled") return null;
  return Object.fromEntries(Object.entries(result.answers).map(([id, answer]) => [id, { answers: answer.type === "input"
    ? [answer.value.trim()]
    : [...answer.selected, ...("custom" in answer && answer.custom ? [answer.custom] : [])].map((value) => value.trim()) }]));
}
export function publicInteractionState(state: UiInteractionState): UiInteractionState {
  const answers = { ...state.answers };
  for (const field of state.form.fields) if (field.secret) delete answers[field.id];
  return { ...state, ...(state.answers ? { answers } : {}) };
}

/** One choice a submitted question offered, with whether the answer picked it. */
export interface AnswerChoice { label: string; description?: string | undefined; selected: boolean; custom?: boolean | undefined }

/** A submitted card shows the alternatives that were on the table, not only the
 * answer, so a reader can see what was chosen from what. An answer no option
 * covers — a typed reply — becomes its own selected row. */
export function answerChoices(options: readonly { label: string; value?: string | undefined; description?: string | undefined }[],
  answers: readonly (string | undefined)[]): AnswerChoice[] {
  // Form selections use exact values. Native Agent questions only have labels.
  const keys = new Set(options.map(option => option.value ?? option.label));
  const chosen = new Set<string>();
  for (const answer of answers) {
    if (answer === undefined) continue;
    const value = keys.has(answer) ? answer : answer.trim();
    if (value) chosen.add(value);
  }
  return [
    ...options.map((option) => ({ label: option.label, ...(option.description ? { description: option.description } : {}), selected: chosen.has(option.value ?? option.label) })),
    ...[...chosen].filter(value => !keys.has(value))
      .map((value) => ({ label: value, selected: true, custom: true }))
  ];
}

/** The choices one form field offered. Input fields have none: their answer is
 * the value itself, and a secret keeps it out of the card entirely. */
export function uiFieldChoices(field: UiField, answer: UiFieldAnswer | undefined): AnswerChoice[] {
  if (field.type === "input") return [];
  const selection = answer && answer.type !== "input" ? answer.selected : [];
  const custom = answer && answer.type !== "input" && "custom" in answer ? answer.custom : undefined;
  const choices = answerChoices(field.options, selection);
  if (custom?.trim()) choices.push({ label: custom.trim(), selected: true, custom: true });
  return choices;
}

/** A settled field: its answer text and the choices it offered, if any. The live
 * card and History both render this, so they cannot drift apart. */
export interface AnswerFieldPresentation { label: string; answer: string; choices: readonly AnswerChoice[] }

export function presentAnswerField(field: UiField, answer: UiFieldAnswer | undefined): AnswerFieldPresentation {
  return {
    label: field.label,
    answer: field.secret ? "Answer hidden" : answer ? uiResultText(answer) : "No answer submitted",
    choices: field.secret ? [] : uiFieldChoices(field, answer)
  };
}

/** One row of a settled answer: the mark, the optional "Other" source label and
 * the description. */
export interface AnswerChoicePresentation { icon: "check" | "blank"; source?: "Other"; label: string; description?: string }

export function presentAnswerChoice(choice: AnswerChoice): AnswerChoicePresentation {
  return {
    icon: choice.selected ? "check" : "blank",
    ...(choice.custom ? { source: "Other" as const } : {}),
    label: choice.label,
    ...(choice.description ? { description: choice.description } : {})
  };
}

/** Both views word a settled card the same way. */
export function answeredCardTitle(title: string, submitted: boolean, actionLabel?: string): string {
  return `${title} — ${submitted ? "Submitted" : "Closed"}${actionLabel ? ` (${actionLabel})` : ""}`;
}

/** Used by both live output and history, including results unknown to this version. */
export function uiResultText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value).slice(0, 20000);
  if (typeof value !== "object") return "Unavailable result";
  const result = value as Record<string, unknown>;
  if (["select", "radio", "checkbox"].includes(String(result.type)) && Array.isArray(result.selected)) {
    return [...result.selected.filter((item) => typeof item === "string"), ...(typeof result.custom === "string" ? [result.custom] : [])].join(", ").slice(0, 20000) || "No selection";
  }
  if (result.type === "confirm" && typeof result.confirmed === "boolean") return result.confirmed ? "Confirmed" : "Cancelled";
  if (result.type === "input") return typeof result.value === "string" ? result.value.slice(0, 20000) : "No input";
  if (result.type === "alert") return result.status === "acknowledged" ? "Acknowledged" : "Dismissed";
  if (result.type === "show" && result.values && typeof result.values === "object") {
    return [String(result.action), ...Object.entries(result.values).map(([name, value]) =>
      `${name}: ${Array.isArray(value) ? value.join(", ") : String(value)}`)].join("\n").slice(0, 20000);
  }
  if (result.type === "form" && result.answers && typeof result.answers === "object") {
    const status = typeof result.action === "string" && result.action ? `${String(result.status)} (${result.action})` : String(result.status);
    return [status, ...Object.entries(result.answers).map(([id, answer]) => `${id}: ${uiResultText(answer)}`)].join("\n").slice(0, 20000);
  }
  try { return (JSON.stringify(value, null, 2) ?? "").slice(0, 20000); } catch { return "Unavailable result"; }
}
