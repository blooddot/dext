import type { UiFieldAnswer, UiInputField } from "../../../shared/contracts/uiForm.js";
import type { ComponentAttributes } from "../../../shared/lib/ui/renderAdapter.js";
import { domUiAdapter } from "../domUiAdapter.js";
import { Field, Input, Textarea } from "../../../shared/lib/ui/input/formComponents.js";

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

/** The sidebar supplies Monaco. Static history and other Webviews keep their lightweight renderer. */
export type CodeEditorFactory = (field: UiInputField, initial: string, change: () => void) => FieldControl;
export let createCodeEditor: CodeEditorFactory | undefined;
export function registerCodeEditor(create: CodeEditorFactory): void { createCodeEditor = create; }

export interface FieldControl {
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
  const properties = { autocomplete: "off", maxlength: "20000", "aria-label": label, placeholder, ...attributes };
  const control = (multiline ? Textarea(adapter, properties) : Input(adapter, properties)) as HTMLInputElement | HTMLTextAreaElement;
  control.value = value;
  return control;
}

export function interactionOptionDescription(description?: string): HTMLElement[] {
  const { element } = domUiAdapter(document);
  return description ? [element("small", {}, [description])] : [];
}
