import { isMultiField, UI_LIMITS, uiChangeSchema, validateUiAnswers, type UiField, type UiFieldAnswer,
  type UiFieldUpdate, type UiFormDefinition } from "../../contracts/uiForm.js";
import { uiShowResult } from "../../contracts/uiComposition.js";
import { uiFieldPatches, type UiChangeEvent, type UiFieldPatch, type UiLiveControls } from "../../contracts/uiLive.js";

export function uiChangeEvent(form: UiFormDefinition, value: unknown): UiChangeEvent {
  const change = uiChangeSchema.parse(value, { jitless: true });
  const field = form.fields.find(item => item.id === change.name);
  if (!field || field.hidden || field.disabled || field.secret) throw new Error("Invalid change target.");
  const answers = validateUiAnswers(form, change.answers, undefined, true);
  const { values } = uiShowResult(form, { kind: "ui", type: "form", status: "submitted", answers });
  return { name: field.id, value: Object.hasOwn(values, field.id) ? values[field.id] : undefined, values };
}

function fieldAnswer(field: UiField, value: UiFieldPatch["value"]): UiFieldAnswer {
  if (field.type === "input") {
    if (value != null && typeof value !== "string") throw new Error(`Expected text for ${field.id}.`);
    return { type: "input", value: value === undefined ? field.default ?? "" : value ?? "" };
  }
  if (value != null && isMultiField(field) !== Array.isArray(value)) throw new Error(`Invalid selection type for ${field.id}.`);
  const selected = value === undefined ? field.default ?? [] : value === null ? [] : Array.isArray(value) ? value : [value];
  const options = new Set(field.options.map(option => option.value));
  if (new Set(selected).size !== selected.length || selected.some(item => !options.has(item))) {
    throw new Error(`Invalid selection for ${field.id}.`);
  }
  return { type: field.type, selected };
}

export interface UiFieldSnapshot {
  form: UiFormDefinition;
  fieldUpdates?: Record<string, UiFieldUpdate>;
}

/** Construct the whole next definition before publishing. Explicit values only
 * travel with the live request, never with the form saved in history. */
export function patchUiFields(current: UiFieldSnapshot, changes: Record<string, UiFieldPatch>, revision: number): UiFieldSnapshot {
  const patches = new Map(Object.entries(uiFieldPatches.parse(changes, { jitless: true })));
  if (!patches.size) throw new Error("Empty field update.");
  const fieldUpdates = { ...current.fieldUpdates };
  const fields = current.form.fields.map(field => {
    const patch = patches.get(field.id);
    if (!patch) return field;
    patches.delete(field.id);
    if (field.secret) throw new Error("Cannot update a secret field.");
    const { options, value, ...props } = patch;
    const next = { ...field };
    if (props.hidden !== undefined) next.hidden = props.hidden;
    if (props.disabled !== undefined) next.disabled = props.disabled;
    if (props.required !== undefined) next.required = props.required;
    if (options) {
      if (next.type === "input") throw new Error(`Field ${field.id} does not accept options.`);
      next.options = options.map(item => typeof item === "string" ? { value: item, label: item } : item);
      const valid = new Set(next.options.map(item => item.value));
      if (valid.size !== options.length) throw new Error(`Duplicate option value in ${field.id}`);
      delete next.default;
    }
    const previous = Object.hasOwn(fieldUpdates, field.id) ? fieldUpdates[field.id] : undefined;
    const update: UiFieldUpdate = { ...previous, revision };
    if (value !== undefined) update.value = { revision, answer: fieldAnswer(next, value) };
    fieldUpdates[field.id] = update;
    return next;
  });
  if (patches.size) throw new Error(`Unknown form field: ${patches.keys().next().value}`);
  const snapshot = { form: { ...current.form, fields }, fieldUpdates };
  if (new TextEncoder().encode(JSON.stringify(snapshot)).length > UI_LIMITS.bytes) throw new Error("UI interaction exceeds the size limit.");
  return snapshot;
}

export function resetUiFields(form: UiFormDefinition, revision: number): UiFieldSnapshot {
  return { form, fieldUpdates: Object.fromEntries(form.fields.map(field =>
    [field.id, { revision, value: { revision, answer: fieldAnswer(field, undefined) } }])) };
}

export function fieldControls(updateFields: UiLiveControls["updateFields"]): Pick<UiLiveControls, "updateFields" | "updateField" | "setValues"> {
  return {
    updateFields,
    updateField: (name, patch) => updateFields({ [name]: patch }),
    setValues: values => updateFields(Object.fromEntries(Object.entries(values).map(([name, value]) => [name, { value }])))
  };
}
