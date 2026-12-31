import { motionSchema } from "./uiMotion.js";
import { z } from "zod";
import { isMultiField, scalarValue, parseUiForm, UI_LIMITS, uiRuleSchema, uiFieldAnswer, uiOptionsSchema, type UiFormAnswers, type UiFormDefinition, type UiFormResult } from "./uiForm.js";
import { dataList, layoutChild, uiId, groupSchemas, type UiGroup, tabSchema, tabsSchema, type UiTab, type UiTabs, uiContent, UI_VIEW_MAX_DEPTH, UI_VIEW_MAX_NODES, type UiLayoutChild } from "./uiView.js";

const name = z.string().min(1).max(128).refine(value => value.trim() === value, "Names must not start or end with whitespace.");
const label = z.string().regex(/\S/).max(UI_LIMITS.label);
const text = z.string().max(UI_LIMITS.text);
const field = { id: uiId, name, label, rules: z.array(uiRuleSchema).min(1).max(16).optional(), description: text.optional(), required: z.boolean().optional(),
  hidden: z.boolean().optional(), disabled: z.boolean().optional() };
const choice = { ...field, options: uiOptionsSchema };
const input = { ...field, placeholder: text.optional(), defaultValue: text.optional() };
const single = { ...choice, defaultValue: label.optional() };
const multi = { ...choice, defaultValue: z.array(label).max(UI_LIMITS.options).optional() };
const search = { searchable: z.boolean().optional(), placeholder: text.optional() };

export const uiControls = [
  z.strictObject({ type: z.literal("SearchInput"), motion: motionSchema("SearchInput"), ...input }),
  z.strictObject({ type: z.literal("PasswordInput"), motion: motionSchema("PasswordInput"), ...field, placeholder: text.optional() }),
  z.strictObject({ type: z.literal("NumberInput"), motion: motionSchema("NumberInput"), ...field, placeholder: text.optional(), defaultValue: z.number().optional(),
    min: z.number().optional(), max: z.number().optional(), step: z.number().positive().optional() }),
  z.strictObject({ type: z.literal("Input"), motion: motionSchema("Input"), ...input }),
  z.strictObject({ type: z.literal("Editor"), ...input, mode: z.enum(["text", "code"]),
    language: z.string().regex(/^[\w.+-]{1,48}$/).optional(),
    readOnly: z.boolean().optional(), lineNumbers: z.boolean().optional(), wordWrap: z.boolean().optional(),
    tabSize: z.int().min(1).max(16).optional(), height: z.int().min(80).max(1200).optional() }),
  z.strictObject({ type: z.literal("Textarea"), motion: motionSchema("Textarea"), ...input }),
  z.strictObject({ type: z.literal("Menu"), motion: motionSchema("Menu"), ...single, placeholder: text.optional() }),
  z.strictObject({ type: z.literal("Switch"), motion: motionSchema("Switch"), ...field, defaultValue: z.boolean().optional() }),
  z.strictObject({ type: z.literal("Slider"), motion: motionSchema("Slider"), ...field, min: z.number().optional(), max: z.number().optional(),
    step: z.number().positive().optional(), defaultValue: z.number().optional() }),
  z.strictObject({ type: z.literal("Select"), motion: motionSchema("Select"), ...single, ...search }),
  z.strictObject({ type: z.literal("MultiSelect"), motion: motionSchema("MultiSelect"), ...multi, ...search }),
  z.strictObject({ type: z.literal("RadioGroup"), motion: motionSchema("RadioGroup"), ...single }),
  z.strictObject({ type: z.literal("CheckboxGroup"), motion: motionSchema("CheckboxGroup"), ...multi })
] as const;
export const uiButtonIcon = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
export const menuItem = z.strictObject({
  icon: uiButtonIcon.optional(), description: text.optional(), checked: z.union([z.boolean(), z.literal("mixed")]).optional(),
  label, action: name, group: label.optional(), submenu: label.optional(), disabled: z.boolean().optional()
});
export const uiActionMenu = z.strictObject({
  type: z.literal("Menu"), motion: motionSchema("Menu"), id: name, label, items: z.array(menuItem).min(1).max(UI_LIMITS.options)
}).refine(menu => new Set(menu.items.map(item => item.action)).size === menu.items.length, "Menu actions must be unique.");
export type UiActionMenu = z.infer<typeof uiActionMenu>;
export const uiButton = z.strictObject({
  type: z.literal("Button"), id: uiId, motion: motionSchema("Button"), label, action: name, description: text.optional(),
  intent: z.enum(["action", "submit"]).optional(), disabled: z.boolean().optional(), loading: z.boolean().optional(),
  iconOnly: z.boolean().optional(), icon: uiButtonIcon.optional(),
  variant: z.enum(["primary", "secondary", "ghost", "outline", "danger"]).optional(),
  requires: z.array(name).max(UI_LIMITS.fields).optional()
}).refine(button => !button.iconOnly || button.icon, "An icon-only button requires an icon.");

export type TabPanel<F> = Omit<UiTab, "children"> & { children: Content<F>[] };
type WithChildren<T, F> = T extends UiGroup ? Omit<T, "children"> & { children: Content<F>[] } : never;
type Content<F> = UiActionMenu | UiButton | Exclude<UiLayoutChild, UiGroup | UiTabs> | WithChildren<UiGroup, F> | F
  | (Omit<UiTabs, "children"> & { children: TabPanel<F>[] });
export type UiButton = z.infer<typeof uiButton>;
export type UiControl = z.infer<typeof uiControls[number]>;
export type UiEditor = Extract<UiControl, { type: "Editor" }>;
export type UiBody = Content<UiControl>;
export type UiSlot = Content<{ type: "Field"; name: string; id?: string }>;
const children: z.ZodType<UiBody[]> = z.lazy(() => z.array(z.union([child, dataList, uiActionMenu])));
const child = z.discriminatedUnion("type", [
  ...groupSchemas(children, true), tabsSchema(tabSchema(children)), ...uiContent, ...uiControls, uiButton
]);
export const uiSurfaceSchema = z.strictObject({
  type: z.enum(["Dialog", "Form"]), id: uiId, title: label, description: text.optional(), children,
  notify: z.boolean().optional(), motion: motionSchema("Dialog"),
  collapsible: z.boolean().optional(), help: label.optional(), metaId: uiId, summaryId: uiId,
  footer: z.array(uiButton).max(UI_LIMITS.actions + 1).optional()
}).superRefine(({ children, metaId, summaryId, type, motion }, context) => {
  if (type === "Form" && typeof motion === "object" && motion?.exit) {
    context.addIssue({ code: "custom", path: ["motion", "exit"], message: "Inline forms have no exit stage." });
  }
  if (metaId && !children.some(node => node.type === "Text" && node.id === metaId)) {
    context.addIssue({ code: "custom", path: ["metaId"], message: "metaId must reference a direct Text child." });
  }
  if (summaryId) {
    const summary = children.find(node => "id" in node && node.id === summaryId);
    if (summary?.type !== "Inline" || !summary.children.length ||
        !summary.children.every(node => node.type === "Text" || node.type === "Badge")) {
      context.addIssue({ code: "custom", path: ["summaryId"], message: "summaryId must reference a direct Inline child containing Text or Badge." });
    }
  }
});
export type UiSurface = z.infer<typeof uiSurfaceSchema>;

/** Bound the tree before entering the recursive schema, including nested traces. */
export const uiTreeLimits = z.unknown().superRefine((value, context) => {
  let count = 0;
  const ids = new Set<string>();
  function visit(node: unknown, depth: number): boolean {
    if (++count > UI_VIEW_MAX_NODES || depth > UI_VIEW_MAX_DEPTH) return false;
    if (!node || typeof node !== "object") return true;
    const id: unknown = Object.getOwnPropertyDescriptor(node, "id")?.value;
    if (typeof id === "string") {
      if (ids.has(id)) context.addIssue({ code: "custom", message: "Duplicate UI component id: " + id });
      ids.add(id);
    }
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
});
export const uiShowSchema = uiTreeLimits.pipe(uiSurfaceSchema);

/** Compile once per request. The layout stores references, never a second copy of field data. */
export function composeUiForm(value: unknown, watchEvents = false): UiFormDefinition {
  const root = uiShowSchema.parse(value, { jitless: true });
  const fields: Record<string, unknown>[] = [];
  const controls = new Map<string, UiControl>();
  const inline: UiButton[] = [];
  const clickTargets = new Set<string>();
  function slot(node: UiBody): UiSlot {
    if (node.type === "Menu" && "items" in node) {
      if (!watchEvents) throw new Error("Action menus require onEvent.");
      return node;
    }
    if (node.type === "Button") {
      if (node.action === "cancel") {
        if (node.requires || node.intent) throw new Error("Cancel cannot submit or require fields.");
        return node;
      }
      const intent = node.intent ?? (watchEvents ? "action" : "submit");
      if (intent === "submit") inline.push(node);
      else {
        if (!watchEvents || node.requires) throw new Error("Action buttons require onEvent and cannot require fields.");
        const key = node.id ?? node.action;
        if (clickTargets.has(key)) throw new Error("Duplicate button event target: " + key);
        clickTargets.add(key);
      }
      return { ...node, intent };
    }
    if ((node.type === "Table" || node.type === "List") && node.pagination?.total !== undefined && !watchEvents) {
      throw new Error("On-demand data requires ui.open with onEvent.");
    }
    if (node.type === "Pagination" && node.total !== undefined) {
      if (!watchEvents) throw new Error("On-demand pagination requires ui.open with onEvent.");
      return { ...node, children: z.array(layoutChild).parse(node.children, { jitless: true }) };
    }
    if (watchEvents && (node.type === "Tabs" || node.type === "Pagination") && node.value !== undefined && !node.id) {
      throw new Error("Controlled navigation requires a component id.");
    }
    if (node.type === "List" && "children" in node && (node.searchable || node.pagination) &&
        !node.children.every(child => layoutChild.safeParse(child, { jitless: true }).success)) {
      throw new Error("Searchable or paginated List children must be display components.");
    }
    if (node.type === "Tabs") {
      return { ...node, children: node.children.map(panel => ({ ...panel, children: panel.children.map(slot) })) };
    }
    if ("children" in node && node.type !== "Trace") {
      return { ...node, children: node.children.map(slot) };
    }
    if (!("name" in node)) return node;
    const { name: id, label, description, required = true } = node;
    controls.set(id, node);
    const common = { id, label, description, required: required || !!node.rules?.some(rule => rule.required) };
    if ("options" in node) {
      const { defaultValue } = node;
      const type = node.type === "CheckboxGroup" ? "checkbox" : node.type === "RadioGroup" ? "radio" : "select";
      fields.push({ ...common, type, options: node.options,
        default: typeof defaultValue === "string" ? [defaultValue] : defaultValue,
        ...(type === "select" ? { multiple: node.type === "MultiSelect", placeholder: "placeholder" in node ? node.placeholder : undefined } : {}) });
    } else if (node.type === "NumberInput" || node.type === "PasswordInput" || node.type === "SearchInput") {
      fields.push({ ...common, type: "input", placeholder: node.placeholder, default: node.type === "PasswordInput" ? undefined : node.defaultValue?.toString() });
    } else if (node.type === "Switch" || node.type === "Slider") {
      fields.push({ ...common, type: "input", default: String(node.defaultValue ?? (node.type === "Switch" ? false : node.min ?? 0)) });
    } else {
      fields.push({ ...common, type: "input", default: node.defaultValue, multiline: node.type !== "Input", placeholder: node.placeholder });
    }
    return { type: "Field", name: id, ...(node.id && { id: node.id }) };
  }
  const layout = root.children.map(slot);
  const cancel = root.footer?.filter(button => button.action === "cancel") ?? [];
  const footer = root.footer?.filter(button => button.action !== "cancel") ?? [];
  if (root.footer?.some(button => button.intent === "action" || (button.action === "cancel" && button.intent))) {
    throw new Error("Footer buttons submit or cancel.");
  }
  const submit = root.footer || inline.length ? [...footer, ...inline] : undefined;
  if (cancel.length > 1 || cancel[0]?.requires?.length || (cancel[0]?.variant && !["ghost", "danger"].includes(cancel[0].variant))) {
    throw new Error("Use at most one ghost cancel button or danger cancel button without requirements.");
  }
  const eventOnly = watchEvents && root.footer?.length === 0 && inline.length === 0;
  if (submit && !eventOnly && (!submit.length || submit.filter(button => button.variant === "primary").length > 1)) {
    throw new Error("Provide a submit action and at most one primary button.");
  }
  const form = parseUiForm({
    title: root.title, description: root.description, presentation: root.type === "Dialog" ? "dialog" : "inline", fields,
    submit_label: (submit?.find(button => button.variant === "primary") ?? submit?.[0])?.label,
    show_cancel: !root.footer || cancel.length === 1, cancel_label: cancel[0]?.label,
    actions: submit?.map(button => ({ id: button.action, label: button.label, description: button.description,
      primary: button.variant === "primary", requires: button.requires }))
  });
  // An event-only view stays open until the script closes it or the user dismisses it.
  if (eventOnly) form.actions = [];
  form.notify = root.notify ?? false;
  if (root.motion !== undefined) form.motion = root.motion;
  if (root.collapsible) form.collapsible = true;
  if (root.help) form.help = root.help;
  if (root.metaId) form.metaId = root.metaId;
  if (root.summaryId) form.summaryId = root.summaryId;
  if (root.id) form.componentId = root.id;
  if (cancel[0]) form.cancelButton = cancel[0];
  for (const field of form.fields) {
    const control = controls.get(field.id)!;
    if ("motion" in control && control.motion) field.motion = control.motion;
    if (control.rules) {
      if (["Switch", "Slider", "NumberInput"].includes(control.type) &&
        control.rules.some(rule => rule.minLength !== undefined || rule.maxLength !== undefined)) {
        throw new Error("Length rules require text or choice fields.");
      }
      field.rules = control.rules;
    }
    if (control.id) field.componentId = control.id;
    field.componentType = control.type;
    if (field.type === "input" && control.type === "Editor") {
      const { mode, lineNumbers, wordWrap, height, tabSize } = control;
      field.editor = { mode, language: control.language, readOnly: control.readOnly ?? false,
        ...(lineNumbers !== undefined && { lineNumbers }), ...(wordWrap !== undefined && { wordWrap }),
        ...(height && { height }), ...(tabSize && { tabSize }) };
    }
    if (field.type === "input" && control.type === "PasswordInput") field.secret = true;
    if (field.type === "input" && control.type === "SearchInput") field.search = true;
    if (field.type === "input" && control.type === "NumberInput") {
      const { min, max, step } = control;
      if (min !== undefined && max !== undefined && min > max) throw new Error("Invalid NumberInput bounds.");
      field.scalar = { type: "NumberInput", min, max, step };
      if (field.default !== undefined) scalarValue(field.scalar, field.default);
    }
    if (field.type === "input" && control.type === "Switch") field.scalar = { type: "Switch" };
    if (field.type === "input" && control.type === "Slider") {
      const { min = 0, max = 100, step = 1 } = control;
      if (!(min < max) || !Number.isFinite((max - min) / step) || step > max - min) throw new Error("Invalid slider bounds.");
      field.scalar = { type: "Slider", min, max, step };
      scalarValue(field.scalar, field.default ?? String(min));
    }
    if (field.type === "select" && control.type === "Menu") {
      field.menu = true;
      field.searchable = false;
    }
    if (control.hidden) field.hidden = true;
    if (control.disabled) field.disabled = true;
    if (field.type === "select" && "searchable" in control && control.searchable !== undefined) field.searchable = control.searchable;
  }
  for (const [index, action] of form.actions.entries()) {
    const button = submit?.[index];
    if (!button) continue;
    if (button.motion) action.motion = button.motion;
    if (button.variant) action.variant = button.variant;
    if (button.id) action.componentId = button.id;
    if (button.disabled) action.disabled = true;
    if (button.loading) action.loading = true;
    if (button.icon) action.icon = button.icon;
    if (button.iconOnly) action.iconOnly = true;
    if (index >= footer.length) action.inline = true;
  }
  return layout.length ? { ...form, layout } : form;
}

export interface UiShowResult {
  kind: "ui"; type: "show"; status: "submitted" | "cancelled"; action: string;
  values: Record<string, string | string[] | boolean | number>;
}

/** Convert validated answers to component values for both drafts and submissions. */
export function uiFormValues(fields: UiFormDefinition["fields"], answers: UiFormAnswers): UiShowResult["values"] {
  const values: UiShowResult["values"] = {};
  for (const field of fields) {
    const answer = uiFieldAnswer(answers, field.id);
    if (!answer) continue;
    if (answer.type === "input") {
      values[field.id] = field.type === "input" && field.scalar ? scalarValue(field.scalar, answer.value) : answer.value;
    }
    else if (field.type !== "input" && isMultiField(field)) values[field.id] = answer.selected;
    else if (answer.selected[0] !== undefined) values[field.id] = answer.selected[0];
  }
  return values;
}

/** Only validated results reach this projection. Cancel never exports drafts. */
export function uiShowResult(form: UiFormDefinition, result: UiFormResult): UiShowResult {
  if (result.status === "cancelled") return { kind: "ui", type: "show", status: result.status, action: "cancel", values: {} };
  return { kind: "ui", type: "show", status: result.status, action: result.action ?? form.actions[0]!.id,
    values: uiFormValues(form.fields, result.answers) };
}
