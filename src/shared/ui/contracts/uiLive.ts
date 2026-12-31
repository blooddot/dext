import { motionSchema } from "./uiMotion.js";
import { z } from "zod";
import type { UiDataQuery } from "./uiView.js";
import { UI_LIMITS, uiOptionsSchema, type UiFormDefinition } from "./uiForm.js";
import { uiButtonIcon, type UiControl, type UiShowResult } from "./uiComposition.js";

export const actionPatch = z.strictObject({
  motion: motionSchema("Button"), icon: uiButtonIcon.optional(),
  label: z.string().regex(/\S/).max(UI_LIMITS.label).optional(),
  disabled: z.boolean().optional(), loading: z.boolean().optional()
}).refine(value => Object.values(value).some(prop => prop !== undefined), "Empty action update.");

export const uiFieldPatch = z.strictObject({
  motion: z.unknown().optional(),
  value: z.union([z.boolean(), z.number(), z.string().max(UI_LIMITS.text), z.array(z.string().max(UI_LIMITS.label)).max(UI_LIMITS.options), z.null()]).optional(),
  options: uiOptionsSchema.optional(),
  hidden: z.boolean().optional(), disabled: z.boolean().optional(), required: z.boolean().optional()
}).refine(patch => Object.values(patch).some(value => value !== undefined), "Empty field update.");
export const uiFieldPatches = z.record(z.string().min(1).max(128), uiFieldPatch);
export type UiFieldPatch = z.infer<typeof uiFieldPatch>;
export interface UiChangeEvent {
  name: string;
  value: UiShowResult["values"][string] | undefined;
  values: UiShowResult["values"];
}

export type UiComponentEvent =
  | { type: "queryChange"; component: "Table" | "List"; id: string; value: UiDataQuery }
  | { type: "rowClick"; component: "Table"; id: string; value: string | number }
  | { type: "selectionChange"; component: "Table"; id: string; value: (string | number)[] }
  | { type: "sort"; component: "Table"; id: string; value: string; direction: "asc" | "desc" }
  | { type: "pageChange"; component: "Table"; id: string; value: number }
  | { type: "select"; component: "FileTree" | "Tree"; id: string; value: string }
  | { type: "expand"; component: "Tree"; id: string; value: boolean }
  | { type: "action"; component: "Menu"; id: string; action: string }
  | { type: "preview"; component: "Image"; id: string }
  | { type: "play" | "pause" | "ended"; component: "Video"; id: string }
  | { type: "click"; component: "Button"; id: string; action: string }
  | { type: "change"; component: "Tabs"; id: string; value: string }
  | { type: "change"; component: "Pagination"; id: string; value: number }
  | { type: "change"; component: Exclude<UiControl["type"], "PasswordInput">; id: string; name: string; value: UiChangeEvent["value"] };

export type UiActionPatch = z.infer<typeof actionPatch>;

/** Local updates bypass JSON transport. Copy only when a missing property would overwrite a value. */
export function definedUiProps<T>(props: Record<string, T>): Record<string, T> {
  if (!props || typeof props !== "object" || Array.isArray(props)) return props;
  let omitted: string[] | undefined;
  for (const key of Reflect.ownKeys(props)) {
    const property = Object.getOwnPropertyDescriptor(props, key);
    if (typeof key !== "string" || !property?.enumerable || !("value" in property)) {
      throw new Error("UI updates require plain JSON properties.");
    }
    if (property.value === undefined) (omitted ??= []).push(key);
  }
  if (!omitted) return props;
  const copy = { ...props };
  for (const key of omitted) delete copy[key];
  return copy;
}

export interface UiView {
  readonly id: string;
  updateComponent(id: string, patch: Record<string, unknown>): void;
}

export interface UiOpenControls extends UiView {
  getValues(): Promise<UiShowResult["values"]>;
  validate(): Promise<boolean>;
  validateField(name: string): Promise<boolean>;
  focus(name: string): Promise<void>;
  resetFields(names?: string[]): void;
  update(action: string, props: UiActionPatch): void;
  updateField(name: string, patch: UiFieldPatch): void;
  updateFields(fields: Record<string, UiFieldPatch>): void;
  setValues(values: Record<string, UiFieldPatch["value"]>): void;
  reset(): void;
  setStatus(text: string): void;
  setErrors(errors: Record<string, string>): void;
  close(): void;
}

/** Hosted and local callbacks receive the same validated result as a one-shot form. */
export type UiOpenResult = UiShowResult;

export interface UiOpenView extends UiOpenControls {
  readonly closed: Promise<UiOpenResult | undefined>;
}

export interface UiOpenHandlers {
  onOpen?(view: UiOpenControls): void | Promise<void>;
  onClose?(result: UiOpenResult | undefined): void | Promise<void>;
  onEvent?(event: UiComponentEvent, view: UiOpenControls): void | Promise<void>;
  /** Return "submit" to commit just this event. Other actions keep the view open. */
  onAction?(event: UiOpenResult, view: UiOpenControls): void | "submit" | Promise<void | "submit">;
  onChange?(event: UiChangeEvent, view: UiOpenControls): void | Promise<void>;
  onCancel?(): void | Promise<void>;
}

/** Mutable controls and callbacks stay local. A published definition is a snapshot. */
export function updateUiAction(form: UiFormDefinition, id: string, props: UiActionPatch): UiFormDefinition {
  const action = form.actions.find(item => item.id === id);
  if (!action) throw new Error(`Unknown form action: ${id}`);
  const patch = actionPatch.parse(props, { jitless: true });
  const updated = { ...action, ...(patch.motion !== undefined && { motion: patch.motion }), ...(patch.icon !== undefined && { icon: patch.icon }), ...(patch.loading !== undefined && { loading: patch.loading }), label: patch.label ?? action.label, disabled: patch.disabled ?? action.disabled ?? false };
  return {
    ...form, submit_label: action.primary ? updated.label : form.submit_label,
    actions: form.actions.map(item => item === action ? updated : item)
  };
}

/** Only validated field names and plain text may reach the shared error slots. */
export function uiFieldErrors(form: UiFormDefinition, errors: Record<string, string>): Record<string, string> {
  if (!errors || typeof errors !== "object" || Array.isArray(errors)) throw new Error("Expected an object of field errors.");
  const fields = new Set(form.fields.filter(field => !field.hidden && !field.disabled).map(field => field.id));
  for (const [name, message] of Object.entries(errors)) {
    if (!fields.has(name)) throw new Error(`Unknown form field: ${name}`);
    if (typeof message !== "string" || !message.trim() || message.length > UI_LIMITS.label) {
      throw new Error(`Invalid error message for field: ${name}`);
    }
  }
  return { ...errors };
}

export function uiStatusText(text: string): string {
  if (typeof text !== "string" || text.length > UI_LIMITS.text) throw new Error("Invalid UI status text.");
  return text;
}
