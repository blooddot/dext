import type { UiControl } from "../../../shared/ui/contracts/uiComposition.js";
import type { UiTraceLine } from "../../../shared/ui/contracts/uiView.js";
import { renderTextControl } from "../../../shared/ui/components/pageControls.js";
import { renderUiNode } from "../../../shared/ui/rendering/uiViewPresentation.js";
import { domUiAdapter } from "./domUiAdapter.js";
import { interactionField } from "./interactionControls.js";
import { localCheckboxGroup } from "./selectionGroupField.js";

/** Local payloads with their own host limits stay outside workflow answers and drafts. */
export function localTextarea(node: Extract<UiControl, { type: "Textarea" }>, maxLength: number, rows: number) {
  const field = interactionField(node.label, node.required !== false, node.description);
  const input = renderTextControl(domUiAdapter(document), node, {
    autocomplete: "off", maxlength: String(maxLength), rows: String(rows)
  }) as HTMLTextAreaElement;
  field.append(input);
  return {
    element: field,
    value: () => input.value,
    focus: () => input.focus(),
    focused: () => input === input.ownerDocument.activeElement,
    setReadOnly: (value: boolean) => { input.readOnly = value; }
  };
}

export function localChoices(root: HTMLElement, onChange: (values: string[]) => void) {
  root.hidden = true;
  let field: HTMLFieldSetElement | undefined;
  return {
    clear() {
      root.replaceChildren();
      root.hidden = true;
      field = undefined;
    },
    setDisabled(disabled: boolean) { if (field) field.disabled = disabled; },
    show(node: Extract<UiControl, { type: "CheckboxGroup" }>) {
      field = interactionField(node.label, node.required !== false, node.description);
      const group = localCheckboxGroup({
        id: node.name, label: node.label, required: node.required !== false, default: node.defaultValue,
        options: node.options.map(item => typeof item === "string" ? { value: item, label: item } : item)
      }, onChange);
      field.append(group.element);
      root.replaceChildren(field);
      root.hidden = false;
    }
  };
}

/** Append one trusted local event at a time, retaining existing rows and disclosure state. */
export function localTrace(root: HTMLElement) {
  const adapter = domUiAdapter(root.ownerDocument);
  return {
    clear() { root.replaceChildren(); },
    append(row: UiTraceLine) {
      root.append(renderUiNode(adapter, row));
      root.scrollTop = root.scrollHeight;
    }
  };
}
