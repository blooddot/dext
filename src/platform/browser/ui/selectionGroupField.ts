import type { UiFieldAnswer, UiSelectionField } from "../../../shared/ui/contracts/uiForm.js";
import { Button, Checkbox, Label, Radio } from "../../../shared/ui/components/input/nativeControls.js";
import { interactionOptionDescription, interactionTextInput, type FieldControl, type CreateReferenceField, type InteractionReferenceField } from "./interactionControls.js";
import { domUiAdapter } from "./domUiAdapter.js";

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

/** Local lists (MCP tools and conversation turns) can exceed script option limits. */
export function localCheckboxGroup(field: Omit<UiSelectionField, "type">, change: (values: string[]) => void) {
  const group = selectionGroupField({ ...field, type: "checkbox" }, undefined, () => {
    const answer = group.read();
    if (answer.type === "checkbox") change(answer.selected);
  });
  return group;
}

export function filterSelectionRows(rows: Iterable<HTMLElement>, text: string): void {
  const query = text.trim().toLowerCase();
  for (const row of rows) row.hidden = !row.textContent.toLowerCase().includes(query);
}

export function selectionGroupField(field: UiSelectionField, draft: UiFieldAnswer | undefined, change: () => void, createReferenceField?: CreateReferenceField): FieldControl & { filter(text: string): void } {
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
  return { element,
    filter(text) {
      filterSelectionRows(element.querySelectorAll<HTMLElement>(".interaction-option"), text);
    },
    read: () => ({ type: field.type === "checkbox" ? "checkbox" : "radio",
      selected: inputs.filter((input) => input.checked).map((input) => input.value),
      ...(custom?.value().trim() ? { custom: custom.value() } : {}) }),
    disable: () => custom?.disable?.(),
    clearSecret: () => { if (field.secret) { custom?.clear(); for (const input of inputs) input.checked = false; } } };
}
