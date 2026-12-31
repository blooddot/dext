import type { Motion, MotionValue } from "./motionSpec.js";
import type { UiButton, UiControl, UiEditor, UiSlot } from "./uiComposition.js";
import { z } from "zod";
import { dataQuery } from "./uiView.js";
import type { UiResult } from "../../contracts/types.js";

export const REVIEW_FILTER_THRESHOLD = 10;
export const UI_LIMITS = { fields: 32, actions: 8, options: 200, text: 20000, label: 2000, bytes: 200000 } as const;
export type UiPresentation = "inline" | "dialog";
export interface UiOption {
  value: string;
  label: string;
  description?: string | undefined;
  /** Additional plain text for a host-generated review, kept visible below the description. */
  detail?: string;
}
/** One submit button. The pressed button's id comes back as the result's `action`. */
export interface UiFormAction { motion?: UiButton["motion"]; componentId?: string; inline?: boolean; icon?: string; iconOnly?: boolean; loading?: boolean; disabled?: boolean; variant?: UiButton["variant"]; id: string; label: string; description?: string | undefined; primary: boolean; requires: string[] }
export const uiRuleSchema = z.strictObject({
  required: z.literal(true).optional(),
  minLength: z.int().min(0).max(UI_LIMITS.text).optional(),
  maxLength: z.int().min(0).max(UI_LIMITS.text).optional(),
  message: z.string().regex(/\S/).max(UI_LIMITS.label)
}).refine(rule => (rule.required || rule.minLength !== undefined || rule.maxLength !== undefined) &&
  (rule.minLength ?? 0) <= (rule.maxLength ?? UI_LIMITS.text), "Invalid field rule.");
interface UiFieldBase { motion?: MotionValue; rules?: z.infer<typeof uiRuleSchema>[]; componentId?: string; componentType?: UiControl["type"]; hidden?: boolean; disabled?: boolean; id: string; label: string; description?: string | undefined; required: boolean }
export interface UiSelectionField extends UiFieldBase {
  menu?: boolean;
  type: "select" | "radio" | "checkbox";
  options: UiOption[];
  default?: string[] | undefined;
  multiple?: boolean | undefined;
  searchable?: boolean;
  allow_custom?: boolean | undefined;
  custom_placeholder?: string | undefined;
  placeholder?: string | undefined;
  /** Internal Agent adapter only. Never accepted by the public field schema. */
  secret?: boolean | undefined;
}
export type UiScalar = { type: "Switch" } | { type: "Slider"; min: number; max: number; step: number }
  | { type: "NumberInput"; min: number | undefined; max: number | undefined; step: number | undefined };

/** Range and toggle controls use text on the form wire, typed values at the script boundary. */
export function scalarValue(control: UiScalar, text: string): number | boolean {
  if (control.type === "Switch") {
    if (text !== "true" && text !== "false") throw new Error("Expected a boolean switch value.");
    return text === "true";
  }
  const value = Number(text);
  if (control.type === "NumberInput") {
    const { min, max, step } = control;
    if (!/^-?(?:\d+|\d*\.\d+)(?:[Ee][+-]?\d+)?$/.test(text) || !Number.isFinite(value) ||
      (min !== undefined && value < min) || (max !== undefined && value > max)) {
      throw new Error("Enter a number within the allowed range.");
    }
    if (step !== undefined) {
      const ticks = (value - (min ?? 0)) / step;
      if (!Number.isFinite(ticks) || Math.abs(ticks - Math.round(ticks)) > 1e-7) throw new Error("Number must match the step.");
    }
    return value;
  }
  const { min, max, step } = control;
  const ticks = (value - min) / step;
  if (!text.trim() || !Number.isFinite(value) || value < min || value > max ||
    !Number.isFinite(ticks) || Math.abs(ticks - Math.round(ticks)) > 1e-7) {
    throw new Error("Slider value must be in range and match the step.");
  }
  return value;
}

export interface UiInputField extends UiFieldBase {
  scalar?: UiScalar;
  search?: boolean;
  editor?: Pick<UiEditor, "mode" | "language" | "readOnly" | "lineNumbers" | "wordWrap" | "tabSize" | "height">;
  type: "input"; default?: string | undefined; placeholder?: string | undefined; multiline?: boolean | undefined;
  secret?: boolean | undefined;
  /** The standalone input API accepts and preserves empty strings. */
  preserveEmpty?: boolean | undefined;
}
export type UiField = UiSelectionField | UiInputField;
export interface UiFormDefinition {
  componentId?: string;
  cancelButton?: UiButton;
  /** Composed surfaces default to false. Shortcut forms keep their usual reminder. */
  notify?: boolean;
  motion?: Motion<"Dialog"> | undefined;
  collapsible?: boolean;
  metaId?: string;
  summaryId?: string;
  help?: string;
  title: string; fields: UiField[]; description: string; submit_label: string;
  cancel_label: string; show_cancel: boolean; presentation: UiPresentation;
  /** Event-only live views can omit all submit actions with an explicit empty footer. */
  actions: UiFormAction[];
  /** Component order for composed forms. Field slots reference the normalized controls. */
  layout?: UiSlot[];
  /** Host-only checkbox review. All groups form one selection, with skipped sources shown separately. */
  selectionReview?: { skipped: string[] };
}
export type UiFieldAnswer =
  | { type: "select"; selected: string[] }
  | { type: "radio" | "checkbox"; selected: string[]; custom?: string | undefined }
  | { type: "input"; value: string };
export type UiFormAnswers = Record<string, UiFieldAnswer>;

/** Optional fields can have names inherited from Object.prototype. */
export function uiFieldAnswer(answers: UiFormAnswers | undefined, id: string): UiFieldAnswer | undefined {
  return answers && Object.hasOwn(answers, id) ? answers[id] : undefined;
}

export interface UiFormResult { kind: "ui"; type: "form"; status: "submitted" | "cancelled"; answers: UiFormAnswers; action?: string | undefined }
export interface UiFieldUpdate {
  reset?: boolean;
  revision: number;
  value?: { revision: number; answer: UiFieldAnswer };
}
export interface UiInteractionState {
  query?: { id: number; op: "values" | "validate" | "focus"; name?: string };
  watchChanges?: boolean;
  watchEvents?: boolean;
  layoutRevision?: number;
  /** Last explicit patch per component, including open intent when snapshots are coalesced. */
  componentUpdates?: Record<string, { revision: number; openRevision?: number }>;
  resetRevision?: number;
  fieldUpdates?: Record<string, UiFieldUpdate>;
  sessionId: string; turnId: string; requestId: string; form: UiFormDefinition;
  revision?: number;
  /** Both phases serialize callbacks. Only true locks actions while the host works. */
  busy?: boolean | "change";
  feedback?: string;
  /** A new validation replaces the previous messages. Unrelated updates keep its revision. */
  fieldErrors?: { revision: number; messages: Record<string, string> } | undefined;
  status: "waiting" | "submitted" | "cancelled" | "closed";
  answers?: UiFormAnswers;
  action?: string | undefined;
}

const label = z.string().min(1).max(UI_LIMITS.label);
const text = z.string().max(UI_LIMITS.text);
const selected = z.array(z.string().max(UI_LIMITS.label)).max(UI_LIMITS.options);
export const uiOptionSchema = z.strictObject({ value: label, label, description: text.optional() });
const optionSchema = z.union([label, uiOptionSchema]);
const base = { id: z.string().min(1).max(128), label, description: text.optional(), required: z.boolean().default(true) };
export const uiOptionsSchema = z.array(optionSchema).min(1).max(UI_LIMITS.options);
const selection = { ...base, options: uiOptionsSchema, default: selected.optional() };
const custom = { allow_custom: z.boolean().default(false), custom_placeholder: text.optional() };
export const uiFieldSchema = z.discriminatedUnion("type", [
  z.object({ ...selection, type: z.literal("select"), multiple: z.boolean().default(false), placeholder: text.optional() }).strict(),
  z.object({ ...selection, ...custom, type: z.literal("radio") }).strict(),
  z.object({ ...selection, ...custom, type: z.literal("checkbox") }).strict(),
  z.object({ ...base, type: z.literal("input"), default: text.optional(), placeholder: text.optional(), multiline: z.boolean().default(false) }).strict()
]);
const identifier = z.string().min(1).max(128);
const actionSchema = z.object({
  id: identifier, label, description: text.optional(), primary: z.boolean().default(false),
  requires: z.array(identifier).max(UI_LIMITS.fields).default([])
}).strict();
export const uiFormDefinitionSchema = z.object({
  title: label, fields: z.array(uiFieldSchema).max(UI_LIMITS.fields), description: text.default(""),
  submit_label: label.default("Submit"), cancel_label: label.default("Cancel"),
  actions: z.array(actionSchema).max(UI_LIMITS.actions).default([]),
  show_cancel: z.boolean().default(true), presentation: z.enum(["inline", "dialog"]).default("inline")
}).strict();
export const uiFieldAnswerSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("select"), selected }).strict(),
  z.object({ type: z.literal("radio"), selected: selected.max(1), custom: text.optional() }).strict(),
  z.object({ type: z.literal("checkbox"), selected, custom: text.optional() }).strict(),
  z.object({ type: z.literal("input"), value: text }).strict()
]);
export const uiFormAnswersSchema = z.record(z.string().max(128), uiFieldAnswerSchema).refine(
  (answers) => Object.keys(answers).length <= UI_LIMITS.fields, "Too many field answers"
);
export const uiQueryResponseSchema = z.strictObject({
  kind: z.literal("ui"), type: z.literal("form"), status: z.literal("query"), id: z.int().positive(),
  answers: uiFormAnswersSchema.optional(), valid: z.boolean().optional()
});
export type UiQueryResponse = z.infer<typeof uiQueryResponseSchema>;
export const uiComponentResponseSchema = z.strictObject({
  kind: z.literal("ui"), type: z.literal("form"), status: z.literal("event"), id: identifier,
  event: z.enum(["rowClick", "selectionChange", "queryChange", "sort", "pageChange", "select", "expand", "action", "preview", "play", "pause", "ended"]).optional(),
  direction: z.enum(["asc", "desc"]).optional(),
  value: z.union([z.string().max(2000), z.number(), z.boolean(), dataQuery, z.array(z.union([z.string().max(2000), z.number()])).max(500)]).optional()
});
export type UiComponentResponse = z.infer<typeof uiComponentResponseSchema>;
export const uiChangeSchema = z.strictObject({
  kind: z.literal("ui"), type: z.literal("form"), status: z.literal("changed"),
  name: identifier, answers: uiFormAnswersSchema
});
export type UiFormChange = z.infer<typeof uiChangeSchema>;
export const uiFormResultSchema = z.object({
  kind: z.literal("ui"), type: z.literal("form"), status: z.enum(["submitted", "cancelled"]), answers: uiFormAnswersSchema,
  action: z.string().max(128).optional()
}).strict().refine((result) => result.status === "cancelled"
  ? Object.keys(result.answers).length === 0 && (result.action === undefined || result.action === "")
  : result.action !== "", "Cancelled forms must have no answers or action; submitted actions must be nonempty");

export function validateUiFormResult(form: UiFormDefinition, value: unknown): UiFormResult {
  checkSize(value);
  const result = uiFormResultSchema.parse(value, { jitless: true });
  if (result.status === "submitted") {
    const action = result.action ?? (form.actions.length === 1 ? form.actions[0]!.id : undefined);
    if (action === undefined) throw new Error("Choose a form action.");
    result.answers = validateUiAnswers(form, result.answers, action);
  }
  return result;
}

function checkSize(value: unknown): void {
  if (new TextEncoder().encode(JSON.stringify(value)).byteLength > UI_LIMITS.bytes) throw new Error("UI interaction exceeds the size limit.");
}
export function parseUiForm(value: unknown): UiFormDefinition {
  checkSize(value);
  const parsed = uiFormDefinitionSchema.parse(value, { jitless: true });
  const ids = new Set<string>();
  const fields: UiField[] = parsed.fields.map((field) => {
    if (ids.has(field.id) || ["__proto__", "constructor", "prototype"].includes(field.id)) throw new Error(`Invalid or duplicate field id: ${field.id}`);
    ids.add(field.id);
    if (field.type === "input") {
      if (field.required && field.default !== undefined && !field.default.trim()) throw new Error(`Invalid empty default in ${field.id}`);
      return field;
    }
    const normalized = { ...field, options: field.options.map((option) => typeof option === "string" ? { value: option, label: option } : option) };
    const values = new Set(normalized.options.map((option) => option.value));
    if (values.size !== normalized.options.length) throw new Error(`Duplicate option value in ${field.id}`);
    const defaults = normalized.default ?? [];
    if (new Set(defaults).size !== defaults.length || defaults.some((item) => !values.has(item))) throw new Error(`Invalid default in ${field.id}`);
    if (!isMultiField(normalized) && defaults.length > 1) throw new Error(`Only one default is allowed in ${field.id}`);
    if (field.required && field.default !== undefined && !defaults.length) throw new Error(`Invalid empty default in ${field.id}`);
    return normalized;
  });
  return { ...parsed, fields, actions: parseUiActions(parsed, ids) };
}
/** A declared action replaces the implicit submit button and may demand fields the field list leaves optional. */
function parseUiActions(parsed: z.output<typeof uiFormDefinitionSchema>, fieldIds: Set<string>): UiFormAction[] {
  const ids = new Set<string>();
  const actions = parsed.actions.map((action) => {
    if (ids.has(action.id) || ["__proto__", "constructor", "prototype"].includes(action.id)) throw new Error(`Invalid or duplicate action id: ${action.id}`);
    ids.add(action.id);
    const required = new Set(action.requires);
    if (required.size !== action.requires.length) throw new Error(`Duplicate required field in action ${action.id}`);
    for (const field of action.requires) if (!fieldIds.has(field)) throw new Error(`Unknown required field in action ${action.id}: ${field}`);
    return action;
  });
  if (!actions.length) return [{ id: "submit", label: parsed.submit_label, primary: true, requires: [] }];
  if (!actions.some((action) => action.primary)) actions[0]!.primary = true;
  return actions;
}
export function isMultiField(field: UiSelectionField): boolean {
  return field.type === "checkbox" || (field.type === "select" && field.multiple === true);
}
/** Length counts text characters or selected options. Empty optional values skip length checks. */
export function uiRuleIssue(field: UiField, answer?: UiFieldAnswer): string | undefined {
  if (!field.rules) return;
  const length = !answer ? 0 : answer.type === "input"
    ? (answer.value.trim() ? Array.from(answer.value).length : 0) : answer.selected.length;
  for (const rule of field.rules) {
    if (!length ? rule.required && field.required :
      length < (rule.minLength ?? 0) || length > (rule.maxLength ?? UI_LIMITS.text)) return rule.message;
  }
}

export function validateUiAnswers(form: UiFormDefinition, value: unknown, actionId?: string, draft = false): UiFormAnswers {
  checkSize(value);
  // The first parse can run inside a Webview input event under a strict script CSP.
  const answers = uiFormAnswersSchema.parse(value, { jitless: true });
  const action = actionId === undefined ? undefined : form.actions.find((candidate) => candidate.id === actionId);
  if (actionId !== undefined && !action) throw new Error(`Unknown form action: ${actionId}`);
  if (action?.disabled || action?.loading) throw new Error(`Disabled form action: ${action.id}`);
  const ids = new Set(form.fields.map((field) => field.id));
  if (Object.keys(answers).some((id) => !ids.has(id))) throw new Error("Unknown form field in answer.");
  const normalized: UiFormAnswers = {};
  for (const field of form.fields) {
    if (field.disabled || field.hidden) continue;
    const required = !draft && (field.required || action?.requires.includes(field.id) === true);
    const answer = uiFieldAnswer(answers, field.id);
    const issue = !draft && uiRuleIssue(field, answer);
    if (issue) throw new Error(issue);
    if (!answer) { if (required) throw new Error(`${field.label}: an answer is required.`); continue; }
    if (answer.type !== field.type) throw new Error(`${field.label}: wrong answer type.`);
    if (field.type === "input" && answer.type === "input") {
      if (field.scalar && (field.scalar.type !== "NumberInput" || answer.value !== "")) scalarValue(field.scalar, answer.value);
      if (!answer.value.trim() && !field.preserveEmpty) {
        if (required) throw new Error(`${field.label}: enter a value.`);
        continue;
      }
      normalized[field.id] = answer;
      continue;
    }
    if (field.type === "input" || answer.type === "input") throw new Error("Invalid input answer.");
    const customValue = "custom" in answer && answer.custom?.trim() ? answer.custom : undefined;
    if (new Set(answer.selected).size !== answer.selected.length) throw new Error(`${field.label}: duplicate selections.`);
    if (answer.selected.some((item) => !field.options.some((option) => option.value === item))) throw new Error(`${field.label}: unknown option.`);
    if (!isMultiField(field) && answer.selected.length > 1) throw new Error(`${field.label}: select only one option.`);
    if ("custom" in answer && answer.custom !== undefined && !field.allow_custom) throw new Error(`${field.label}: custom answers are not allowed.`);
    if (field.type === "radio" && customValue && answer.selected.length) throw new Error(`${field.label}: custom answers and options are exclusive.`);
    if (!answer.selected.length && !customValue) {
      if (required) throw new Error(`${field.label}: select an option.`);
      continue;
    }
    normalized[field.id] = field.type === "select"
      ? { type: "select", selected: answer.selected }
      : { type: field.type, selected: answer.selected, ...(customValue ? { custom: customValue } : {}) };
  }
  if (!draft && form.selectionReview && !Object.keys(normalized).length) throw new Error("Select at least one option.");
  return normalized;
}

export type UiAction = "select" | "radio" | "checkbox" | "input" | "confirm" | "alert" | "form";
/** The serialized form and old turns retain their original wire names. */
export const UI_OPTION_NAMES = new Map([
  ["allow_custom", "allowCustom"], ["custom_placeholder", "customPlaceholder"],
  ["confirm_label", "confirmLabel"], ["cancel_label", "cancelLabel"], ["on_cancel", "onCancel"],
  ["acknowledge_label", "acknowledgeLabel"], ["submit_label", "submitLabel"], ["show_cancel", "showCancel"]
]);

function wireOptions(options: object): Record<string, unknown> {
  const result: Record<string, unknown> = { ...options };
  for (const [wire, name] of UI_OPTION_NAMES) {
    if (!Object.hasOwn(options, name)) continue;
    result[wire] = result[name];
    delete result[name];
  }
  return result;
}

export function uiCallForm(action: UiAction, options: Record<string, unknown>): UiFormDefinition {
  const args = wireOptions(options);
  if (action === "form") {
    if (Array.isArray(args.fields)) args.fields = args.fields.map((field: unknown) =>
      typeof field === "object" && field !== null && !Array.isArray(field) ? wireOptions(field) : field);
    return parseUiForm(args);
  }
  const { presentation = "dialog" } = args;
  const fields: Record<string, unknown>[] = [];
  if (action === "select" || action === "radio" || action === "checkbox") {
    const rawOptions = z.array(label).min(1).max(UI_LIMITS.options).parse(args.options);
    fields.push({ id: "answer", type: action, label: args.label, options: rawOptions,
      required: action !== "checkbox",
      ...(action === "select" ? { multiple: args.multiple ?? false, placeholder: args.placeholder ?? "Select…" }
        : { allow_custom: args.allow_custom ?? false, custom_placeholder: args.custom_placeholder ?? "" }),
      ...(action === "radio" ? { default: [rawOptions[0]] } : {}) });
  } else if (action === "input") {
    fields.push({ id: "answer", type: "input", label: args.label, required: false,
      placeholder: args.placeholder ?? "", multiline: args.multiline ?? false });
  }
  const form = parseUiForm({ title: args.label ?? (action === "alert" ? "Notice" : "Confirm"), fields,
    description: args.message ?? "", presentation,
    submit_label: action === "confirm" ? args.confirm_label ?? "Continue" : action === "alert" ? args.acknowledge_label ?? "OK" : "Submit",
    cancel_label: args.cancel_label ?? "Cancel", show_cancel: action !== "alert" });
  if (action === "input") (form.fields[0] as UiInputField).preserveEmpty = true;
  return form;
}
export function uiCallResult(action: UiAction, result: UiFormResult): UiResult {
  if (action === "form") return { ...result, action: result.action ?? "" };
  if (action === "confirm") return { kind: "ui", type: "confirm", confirmed: result.status === "submitted" };
  if (action === "alert") return { kind: "ui", type: "alert", status: result.status === "submitted" ? "acknowledged" : "dismissed" };
  const answer = result.answers.answer;
  if (action === "input") return { kind: "ui", type: "input", ...(result.status === "submitted" && answer?.type === "input" ? { value: answer.value } : {}) };
  const values = answer && answer.type !== "input" ? answer.selected : [];
  if (action === "select") return { kind: "ui", type: "select", selected: values };
  return { kind: "ui", type: action, selected: values,
    ...(answer && "custom" in answer && answer.custom ? { custom: answer.custom } : {}) };
}
