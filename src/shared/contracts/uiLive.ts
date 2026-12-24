import { z } from "zod";
import { UI_LIMITS, uiOptionsSchema, type UiFormDefinition } from "./uiForm.js";
import type { UiShowResult } from "./uiComposition.js";

export const actionPatch = z.strictObject({
  label: z.string().regex(/\S/).max(UI_LIMITS.label).optional(),
  disabled: z.boolean().optional()
}).refine(value => value.label !== undefined || value.disabled !== undefined, "Empty action update.");

export const uiFieldPatch = z.strictObject({
  value: z.union([z.string().max(UI_LIMITS.text), z.array(z.string().max(UI_LIMITS.label)).max(UI_LIMITS.options), z.null()]).optional(),
  options: uiOptionsSchema.optional(),
  hidden: z.boolean().optional(), disabled: z.boolean().optional(), required: z.boolean().optional()
}).refine(patch => Object.values(patch).some(value => value !== undefined), "Empty field update.");
export const uiFieldPatches = z.record(z.string().min(1).max(128), uiFieldPatch);
export type UiFieldPatch = z.infer<typeof uiFieldPatch>;
export interface UiChangeEvent {
  name: string;
  value: string | string[] | undefined;
  values: UiShowResult["values"];
}

export type UiActionPatch = z.infer<typeof actionPatch>;
export interface UiLiveControls {
  update(action: string, props: UiActionPatch): void;
  updateField(name: string, patch: UiFieldPatch): void;
  updateFields(fields: Record<string, UiFieldPatch>): void;
  setValues(values: Record<string, string | string[] | null>): void;
  reset(): void;
  setStatus(text: string): void;
  setErrors(errors: Record<string, string>): void;
  close(): void;
}

export interface UiLiveHandle extends UiLiveControls {
  readonly closed: Promise<UiShowResult | undefined>;
}

export interface UiLiveHandlers {
  /** Return "submit" to commit just this event. Other actions keep the view open. */
  onAction?(event: UiShowResult, view: UiLiveControls): void | "submit" | Promise<void | "submit">;
  onChange?(event: UiChangeEvent, view: UiLiveControls): void | Promise<void>;
  onCancel?(): void | Promise<void>;
}

/** Mutable controls and callbacks stay local. A published definition is a snapshot. */
export function updateUiAction(form: UiFormDefinition, id: string, props: UiActionPatch): UiFormDefinition {
  const action = form.actions.find(item => item.id === id);
  if (!action) throw new Error(`Unknown form action: ${id}`);
  const patch = actionPatch.parse(props, { jitless: true });
  const updated = { ...action, label: patch.label ?? action.label, disabled: patch.disabled ?? action.disabled ?? false };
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
