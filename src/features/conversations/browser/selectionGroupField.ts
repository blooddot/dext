import type { UiFieldAnswer, UiSelectionField } from "../../../shared/contracts/uiForm.js";
import { Button, Checkbox, Label, Radio } from "../../../shared/lib/ui/input/nativeControls.js";
import { interactionOptionDescription, interactionTextInput } from "./interactionControls.js";
import { domUiAdapter } from "../../../platform/browser/domUiAdapter.js";
import type { CreateReferenceField, InteractionReferenceField } from "./interactionForm.js";

export interface FieldControl {
  element: HTMLElement;
  read(): UiFieldAnswer;
  clearSecret(): void;
  /** Released when the form is terminal and its answers are already read. */
  disable?(): void;
}
let groupId = 0;

function customAnswer(field: UiSelectionField, draft: UiFieldAnswer | undefined, onChange: () => void, createReferenceField?: CreateReferenceField):
  Pick<InteractionReferenceField, "element" | "value" | "clear"> & { disable?(): void } {
  const ariaLabel = `${field.label} — Your answer`;
  const value = draft && "custom" in draft ? draft.custom ?? "" : "";
  const placeholder = field.custom_placeholder || "Your own answer";
  if (!field.secret && createReferenceField) {
    return createReferenceField({ value, placeholder, ariaLabel, required: false, multiline: false, onChange });
  }
  const element = interactionTextInput(ariaLabel, value, placeholder, { type: field.secret ? "password" : "text" });
  element.addEventListener("input", onChange);
  return { element, value: () => element.value, clear: () => { element.value = ""; } };
}

export function selectionGroupField(field: UiSelectionField, draft: UiFieldAnswer | undefined, change: () => void, createReferenceField?: CreateReferenceField): FieldControl {
  const adapter = domUiAdapter(document);
  const element = adapter.element("div", { class: "interaction-options" }, []);
  const name = `interaction-group-${++groupId}`;
  const selected = draft && draft.type !== "input" ? draft.selected : field.default ?? [];
  const inputs: HTMLInputElement[] = [];
  const custom = field.allow_custom ? customAnswer(field, draft, () => {
    if (field.type === "radio" && custom?.value().trim()) for (const input of inputs) input.checked = false;
    change();
  }, createReferenceField) : undefined;
  for (const option of field.options) {
    const attributes = { name, value: option.value };
    const input = (field.type === "checkbox" ? Checkbox(adapter, attributes) : Radio(adapter, attributes)) as HTMLInputElement;
    input.checked = selected.includes(option.value);
    const copy = adapter.element("span", {}, [option.label, ...interactionOptionDescription(option.description)]);
    if (option.detail) {
      if (option.description) copy.title = option.description;
      copy.append(adapter.element("small", { class: "interaction-option-detail" }, [option.detail]));
    }
    input.addEventListener("change", () => { if (field.type === "radio") custom?.clear(); change(); });
    inputs.push(input); element.append(Label(adapter, { class: "interaction-option" }, [input, copy]));
  }
  if (custom) element.append(custom.element);
  if (field.type === "radio" && !field.required) {
    const clear = Button(adapter, { "aria-label": `Clear ${field.label}` }, ["Clear"]);
    clear.addEventListener("click", () => { for (const input of inputs) input.checked = false; custom?.clear(); change(); });
    element.append(clear);
  }
  return { element, read: () => ({ type: field.type === "checkbox" ? "checkbox" : "radio",
    selected: inputs.filter((input) => input.checked).map((input) => input.value),
    ...(custom?.value().trim() ? { custom: custom.value() } : {}) }),
    disable: () => custom?.disable?.(),
    clearSecret: () => { if (field.secret) { custom?.clear(); for (const input of inputs) input.checked = false; } } };
}
