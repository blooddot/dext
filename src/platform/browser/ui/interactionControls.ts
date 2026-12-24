import { Checkbox } from "../../../shared/ui/components/input/nativeControls.js";
import type { UiFieldAnswer, UiScalar } from "../../../shared/ui/contracts/uiForm.js";
import type { UiEditor } from "../../../shared/ui/contracts/uiComposition.js";
import type { ComponentAttributes } from "../../../shared/ui/rendering/renderAdapter.js";
import { domUiAdapter } from "./domUiAdapter.js";
import { renderSlider, renderTextControl } from "../../../shared/ui/components/pageControls.js";
import { Field } from "../../../shared/ui/components/input/formComponents.js";

export type CreateReferenceField = (options: InteractionReferenceFieldOptions) => InteractionReferenceField;

export interface InteractionReferenceFieldOptions {
  value: string;
  placeholder?: string;
  ariaLabel: string;
  required: boolean;
  multiline: boolean;
  onChange(): void;
}

export interface InteractionReferenceField {
  element: HTMLElement;
  value(): string;
  clear(): void;
  disable(): void;
}

/** The sidebar and UI Kit supply Monaco. Static history keeps its lightweight renderer. */
export type EditorFactory = (node: UiEditor, initial: string, change: () => void) => FieldControl;
export let createEditor: EditorFactory | undefined;
export function registerEditor(create: EditorFactory): void { createEditor = create; }

export interface FieldControl {
  focus?(): void;
  setText?(text: string): void;
  element: HTMLElement;
  read(): UiFieldAnswer;
  clearSecret(): void;
  /** Released when the form is terminal and its answers are already read. */
  disable?(): void;
}

export function interactionField(label: string, required: boolean, description?: string): HTMLFieldSetElement {
  return Field(domUiAdapter(document), `${label}${required ? " *" : ""}`, [], {
    description, attributes: { class: "interaction-field" }
  }) as HTMLFieldSetElement;
}

export function interactionTextInput(
  label: string, value: string, placeholder: string, attributes: ComponentAttributes = {}, multiline = false
): HTMLInputElement | HTMLTextAreaElement {
  const adapter = domUiAdapter(document);
  const control = renderTextControl(adapter, {
    type: multiline ? "Textarea" : attributes.type === "search" ? "SearchInput" : "Input", label, placeholder
  }, { autocomplete: "off", maxlength: "20000", ...attributes }) as HTMLInputElement | HTMLTextAreaElement;
  control.value = value;
  return control;
}

export function interactionOptionDescription(description?: string): HTMLElement[] {
  const { element } = domUiAdapter(document);
  return description ? [element("small", {}, [description])] : [];
}

export function scalarControl(label: string, spec: Exclude<UiScalar, { type: "NumberInput" }>, initial: string, change: () => void): FieldControl {
  const adapter = domUiAdapter(document);
  const input = (spec.type === "Switch" ? Checkbox(adapter, { role: "switch", "aria-label": label })
    : renderSlider(adapter, { label, ...spec })
  ) as HTMLInputElement;
  const display = adapter.element("output", { "aria-hidden": "true" }, []);
  const element = adapter.element("div", { "data-ui": "scalar" }, spec.type === "Slider" ? [input, display] : [input]);
  const refresh = (): void => { if (spec.type === "Slider") display.textContent = input.value; };
  const setText = (value: string): void => {
    if (spec.type === "Switch") input.checked = value === "true";
    else input.value = value;
    refresh();
  };
  setText(initial);
  input.addEventListener("input", () => { refresh(); change(); });
  return {
    element, setText, clearSecret() {},
    read: () => ({ type: "input", value: spec.type === "Switch" ? String(input.checked) : input.value })
  };
}
