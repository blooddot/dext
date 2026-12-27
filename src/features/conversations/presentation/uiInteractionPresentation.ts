import type { AgentInputAnswers, AgentInputRequest, AgentInputState } from "../../../shared/contracts/types.js";
import {
  uiFieldAnswer, type UiField, type UiFieldAnswer, type UiFormDefinition, type UiFormResult, type UiInteractionState
} from "../../../shared/ui/contracts/uiForm.js";
import { Disclosure, DisclosureTrigger } from "../../../shared/ui/components/content/disclosure.js";
import { renderInteractionSummary } from "../../../shared/ui/components/content/interactionSummary.js";
import { renderUiFields } from "../../../shared/ui/rendering/uiViewPresentation.js";
import { Trace, TraceChevron, TraceIcon, TraceLine } from "../../../shared/ui/components/content/traceComponents.js";
import type { MarkupAdapter, UiRenderAdapter } from "../../../shared/ui/rendering/renderAdapter.js";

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

export interface InteractionCard extends Pick<UiInteractionState, "status" | "answers" | "form" | "action"> {
  agentQuestion?: boolean;
}

/** Native answers carry option labels and free text together. Keep each reply
 * separate so the same choices are marked on replay, including older turns. */
export function agentInputCard(state: AgentInputState): InteractionCard {
  const form = agentInputForm(state);
  const status = state.status === "answered" ? "submitted" : state.status === "dismissed" ? "cancelled" : "waiting";
  const answers: [string, UiFieldAnswer][] = [];
  if (state.status === "answered") {
    for (const field of form.fields) {
      if (field.secret) continue;
      const values = state.answers?.[field.id]?.answers;
      if (!values?.length) continue;
      answers.push([field.id, field.type === "input"
        ? { type: "input", value: values.join(", ") }
        : { type: field.type, selected: values }]);
    }
  }
  return { form, status, answers: Object.fromEntries(answers), agentQuestion: true };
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

function renderAnswerChoice<E>(adapter: UiRenderAdapter<E>, choice: AnswerChoice): E {
  const { element } = adapter;
  const row = presentAnswerChoice(choice);
  const text = element("span", {}, [
    ...(row.source ? [element("small", { class: "agent-input-choice-source" }, [row.source])] : []),
    row.label,
    ...(row.description ? [element("small", {}, [row.description])] : [])
  ]);
  return TraceLine(adapter, [TraceIcon(adapter, row.icon), text], {
    class: `agent-input-choice${choice.selected ? " selected" : ""}${choice.custom ? " custom" : ""}`
  });
}

function renderAnswerField<E>(adapter: UiRenderAdapter<E>, field: AnswerFieldPresentation): E {
  const label = adapter.element("strong", {}, [field.label]);
  const value = field.choices.length
    ? Trace(adapter, field.choices.map(choice => renderAnswerChoice(adapter, choice)), { class: "agent-input-choices" })
    : adapter.element("p", { class: "agent-input-answer" }, [field.answer]);
  return adapter.element("div", { class: "agent-input-field" }, [label, value]);
}

/** 按原底栏顺序展示只读单选项，正文中的按钮由布局渲染。 */
function renderFooterActions<E>(adapter: UiRenderAdapter<E>, card: InteractionCard): E | undefined {
  const { form, status } = card;
  const choices: E[] = [];
  const option = (label: string, selected: boolean, description?: string) => {
    const text = description ? adapter.element("span", {}, [label, adapter.element("small", {}, [description])]) : label;
    return adapter.element("span", { class: "interaction-button", role: "radio", "aria-checked": String(selected) }, [text]);
  };
  if (form.show_cancel) {
    choices.push(option(form.cancel_label, status === "cancelled", form.cancelButton?.description));
  }
  const actions = (form.actions ?? []).filter(action => !action.inline);
  actions.sort((left, right) => Number(left.primary) - Number(right.primary));
  for (const action of actions) {
    choices.push(option(action.label, status === "submitted" && action.id === card.action, action.description));
  }
  if (!choices.length) return undefined;
  return adapter.element("div", {
    class: "interaction-actions agent-input-actions", role: "radiogroup", "aria-label": "Actions", "aria-readonly": "true"
  }, choices);
}

/** 当前会话和历史回放共用只读答案，原生 Agent 问题只展示问题本身的选项。 */
export function renderInteractionAnswer<E>(
  adapter: MarkupAdapter<E>, card: InteractionCard, markdown: (source: string) => E
): E {
  const { form, answers, agentQuestion } = card;
  const action = !agentQuestion && card.status === "submitted"
    ? form.actions?.find(item => item.id === card.action) : undefined;
  const title = answeredCardTitle(form.title, card.status === "submitted", action?.label);
  const fields = renderUiFields(adapter, form, form.fields.map(field => field.hidden
    ? adapter.element("span", { hidden: true }, [])
    : renderAnswerField(adapter, presentAnswerField(field, uiFieldAnswer(answers, field.id)))));
  if (!agentQuestion) {
    if (form.description) fields.unshift(markdown(form.description));
    const footer = renderFooterActions(adapter, card);
    if (footer) fields.push(footer);
  }
  return renderInteractionSummary(adapter, title, fields);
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
