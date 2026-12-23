import { z } from "zod";
import { UI_LIMITS, type UiFormDefinition } from "./uiForm.js";
import type { UiShowResult } from "./uiComposition.js";

const actionPatch = z.strictObject({
  label: z.string().regex(/\S/).max(UI_LIMITS.label).optional(),
  disabled: z.boolean().optional()
}).refine(value => value.label !== undefined || value.disabled !== undefined, "Empty action update.");

export type UiActionPatch = z.infer<typeof actionPatch>;
export interface UiLiveControls {
  update(action: string, props: UiActionPatch): void;
  setStatus(text: string): void;
  close(): void;
}

export interface UiLiveHandle extends UiLiveControls {
  readonly closed: Promise<UiShowResult | undefined>;
}

export interface UiLiveHandlers {
  /** Return "submit" to commit just this event. Other actions keep the view open. */
  onAction(event: UiShowResult, view: UiLiveControls): void | "submit" | Promise<void | "submit">;
  onCancel?(): void;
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

export function uiStatusText(text: string): string {
  if (typeof text !== "string" || text.length > UI_LIMITS.text) throw new Error("Invalid UI status text.");
  return text;
}
