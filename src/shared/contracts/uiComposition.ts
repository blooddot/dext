import { z } from "zod";
import { isMultiField, parseUiForm, UI_LIMITS, uiFieldAnswer, uiOptionsSchema, type UiFormDefinition, type UiFormResult } from "./uiForm.js";
import { uiLayouts, uiContent, UI_VIEW_MAX_DEPTH, UI_VIEW_MAX_NODES, type UiLayoutChild } from "./uiView.js";

const name = z.string().min(1).max(128).refine(value => value.trim() === value, "Names must not start or end with whitespace.");
const label = z.string().regex(/\S/).max(UI_LIMITS.label);
const text = z.string().max(UI_LIMITS.text);
const field = { name, label, description: text.optional(), required: z.boolean().optional(),
  hidden: z.boolean().optional(), disabled: z.boolean().optional() };
const choice = { ...field, options: uiOptionsSchema };
const input = { ...field, placeholder: text.optional(), defaultValue: text.optional() };
const single = { ...choice, defaultValue: label.optional() };
const multi = { ...choice, defaultValue: z.array(label).max(UI_LIMITS.options).optional() };
const search = { searchable: z.boolean().optional(), placeholder: text.optional() };

export const uiControls = [
  z.strictObject({ type: z.literal("Input"), ...input }),
  z.strictObject({ type: z.literal("CodeEditor"), ...input, language: z.string().regex(/^[\w.+-]{1,48}$/).optional(),
    readOnly: z.boolean().optional() }),
  z.strictObject({ type: z.literal("Textarea"), ...input }),
  z.strictObject({ type: z.literal("Select"), ...single, ...search }),
  z.strictObject({ type: z.literal("MultiSelect"), ...multi, ...search }),
  z.strictObject({ type: z.literal("RadioGroup"), ...single }),
  z.strictObject({ type: z.literal("CheckboxGroup"), ...multi })
] as const;
export const uiButton = z.strictObject({
  type: z.literal("Button"), label, action: name, description: text.optional(),
  variant: z.enum(["primary", "secondary", "ghost", "outline"]).optional(),
  requires: z.array(name).max(UI_LIMITS.fields).optional()
});

type Container = Extract<UiLayoutChild, { type: "Stack" | "Inline" | "Section" }>;
type WithChildren<T, F> = T extends Container ? Omit<T, "children"> & { children: Content<F>[] } : never;
type Content<F> = Exclude<UiLayoutChild, Container> | WithChildren<Container, F> | F;
export type UiButton = z.infer<typeof uiButton>;
export type UiControl = z.infer<typeof uiControls[number]>;
export type UiBody = Content<UiControl>;
export type UiSlot = Content<{ type: "Field"; name: string }>;
const children: z.ZodType<UiBody[]> = z.lazy(() => z.array(child));
const { stack, inline, section } = uiLayouts;
const child = z.discriminatedUnion("type", [
  stack.extend({ children }), inline.extend({ children }), section.extend({ children }),
  ...uiContent, ...uiControls
]);
const surface = z.strictObject({
  type: z.enum(["Dialog", "Form"]), title: label, description: text.optional(), children,
  footer: z.array(uiButton).min(1).max(UI_LIMITS.actions + 1).optional()
});
export type UiSurface = z.infer<typeof surface>;

/** Bound the tree before entering the recursive schema, including nested traces. */
export const uiShowSchema = z.unknown().superRefine((value, context) => {
  let count = 0;
  function visit(node: unknown, depth: number): boolean {
    if (++count > UI_VIEW_MAX_NODES || depth > UI_VIEW_MAX_DEPTH) return false;
    if (!node || typeof node !== "object") return true;
    for (const key of ["children", "footer"] as const) {
      const items: unknown = Object.getOwnPropertyDescriptor(node, key)?.value;
      if (Array.isArray(items) && (items.length > UI_VIEW_MAX_NODES || !items.every(item => visit(item, depth + 1)))) return false;
    }
    return true;
  }
  if (!visit(value, 1)) context.addIssue({ code: "custom", message: "UI component count or depth exceeds the limit." });
  else if (new TextEncoder().encode(JSON.stringify(value)).length > UI_LIMITS.bytes) {
    context.addIssue({ code: "custom", message: "UI interaction exceeds the size limit." });
  }
}).pipe(surface);

/** Compile once per request. The layout stores references, never a second copy of field data. */
export function composeUiForm(value: unknown): UiFormDefinition {
  const root = uiShowSchema.parse(value, { jitless: true });
  const fields: Record<string, unknown>[] = [];
  const controls = new Map<string, UiControl>();
  function slot(node: UiBody): UiSlot {
    if (node.type === "Stack" || node.type === "Inline" || node.type === "Section") {
      return { ...node, children: node.children.map(slot) };
    }
    if (!("name" in node)) return node;
    const { name: id, label, description, required = true, defaultValue } = node;
    controls.set(id, node);
    const common = { id, label, description, required };
    if ("options" in node) {
      const type = node.type === "CheckboxGroup" ? "checkbox" : node.type === "RadioGroup" ? "radio" : "select";
      fields.push({ ...common, type, options: node.options,
        default: typeof defaultValue === "string" ? [defaultValue] : defaultValue,
        ...(type === "select" ? { multiple: node.type === "MultiSelect", placeholder: "placeholder" in node ? node.placeholder : undefined } : {}) });
    } else {
      fields.push({ ...common, type: "input", default: defaultValue, multiline: node.type !== "Input", placeholder: node.placeholder });
    }
    return { type: "Field", name: id };
  }
  const layout = root.children.map(slot);
  const cancel = root.footer?.filter(button => button.action === "cancel") ?? [];
  const submit = root.footer?.filter(button => button.action !== "cancel");
  if (cancel.length > 1 || cancel[0]?.requires?.length || (cancel[0]?.variant && cancel[0].variant !== "ghost")) {
    throw new Error("Use at most one ghost cancel button without requirements.");
  }
  if (submit && (!submit.length || submit.filter(button => button.variant === "primary").length > 1)) {
    throw new Error("Provide a submit action and at most one primary button.");
  }
  const form = parseUiForm({
    title: root.title, description: root.description, presentation: root.type === "Dialog" ? "dialog" : "inline", fields,
    submit_label: (submit?.find(button => button.variant === "primary") ?? submit?.[0])?.label,
    show_cancel: !root.footer || cancel.length === 1, cancel_label: cancel[0]?.label,
    actions: submit?.map(button => ({ id: button.action, label: button.label, description: button.description,
      primary: button.variant === "primary", requires: button.requires }))
  });
  for (const field of form.fields) {
    const control = controls.get(field.id)!;
    if (field.type === "input" && control.type === "CodeEditor") {
      field.editor = { language: control.language ?? "plaintext", readOnly: control.readOnly ?? false };
    }
    if (control.hidden) field.hidden = true;
    if (control.disabled) field.disabled = true;
    if (field.type === "select" && "searchable" in control && control.searchable !== undefined) field.searchable = control.searchable;
  }
  for (const [index, action] of form.actions.entries()) {
    const variant = submit?.[index]?.variant;
    if (variant) action.variant = variant;
  }
  return layout.length ? { ...form, layout } : form;
}

export interface UiShowResult {
  kind: "ui"; type: "show"; status: "submitted" | "cancelled"; action: string;
  values: Record<string, string | string[]>;
}

/** Only validated answers reach this projection. Cancel never exports drafts. */
export function uiShowResult(form: UiFormDefinition, result: UiFormResult): UiShowResult {
  const values: UiShowResult["values"] = {};
  if (result.status === "submitted") {
    for (const field of form.fields) {
      const answer = uiFieldAnswer(result.answers, field.id);
      if (!answer) continue;
      if (answer.type === "input") values[field.id] = answer.value;
      else if (field.type !== "input" && isMultiField(field)) values[field.id] = answer.selected;
      else if (answer.selected[0] !== undefined) values[field.id] = answer.selected[0];
    }
  }
  return { kind: "ui", type: "show", status: result.status, action: result.status === "cancelled" ? "cancel" : result.action ?? form.actions[0]!.id, values };
}
