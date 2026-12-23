import type { UiFormDefinition, UiFormResult } from "../../../shared/contracts/uiForm.js";
import { composeUiForm, uiShowResult, type UiShowResult, type UiSurface } from "../../../shared/contracts/uiComposition.js";
import { updateUiAction, uiStatusText, type UiActionPatch, type UiLiveControls } from "../../../shared/contracts/uiLive.js";
import { showUi } from "../../../shared/lib/ui/interactionUi.js";
import { ui } from "../../../shared/lib/ui/uiComponents.js";
import { InteractionDialog } from "./interactionDialog.js";
import { InteractionForm } from "./interactionForm.js";

function mount(dialog: InteractionDialog): void {
  document.body.append(dialog.element);
  try {
    dialog.open();
  } catch (error) {
    dialog.element.remove();
    throw error;
  }
}

/** Local dialogs own their DOM and result. They never enter the conversation queue. */
function form(definition: UiFormDefinition): Promise<UiFormResult> {
  return new Promise(resolve => {
    const content = new InteractionForm(definition, result => {
      dialog.close();
      dialog.element.remove();
      resolve(result);
    });
    const dialog = new InteractionDialog(content);
    dialog.element.addEventListener("close", () => content.cancel(), { once: true });
    mount(dialog);
  });
}

/** Local actions run in the Webview. Updating the existing form keeps editing
 * controls, selection, focus and scroll position in place. */
function open(view: UiSurface & { type: "Dialog" }, handlers: {
  onAction: (result: UiShowResult, view: UiLiveControls) => void;
  onCancel: () => void;
}) {
  let definition = composeUiForm(view);
  let closed = false;
  const content = new InteractionForm(definition, handlers.onCancel);
  content.onCancel = handlers.onCancel;
  const dialog = new InteractionDialog(content);
  dialog.element.addEventListener("click", event => {
    if (event.target === dialog.element) handlers.onCancel();
  });
  const handle = {
    element: dialog.element,
    setCloseLabel: (label: string) => dialog.setCloseLabel(label),
    field: (name: string) => content.field(name),
    update(id: string, props: UiActionPatch) {
      if (closed) throw new Error("UI view is closed.");
      definition = updateUiAction(definition, id, props);
      content.syncActions(definition.actions);
    },
    setStatus(text: string) {
      if (closed) throw new Error("UI view is closed.");
      content.setStatus(uiStatusText(text));
    },
    close() {
      if (closed) return;
      closed = true;
      content.disable();
      dialog.close();
      dialog.element.remove();
    }
  };
  content.onAction = result => handlers.onAction(uiShowResult(definition, result), handle);
  mount(dialog);
  return handle;
}

export const dialogUi = {
  open,
  ...ui,
  show: (view: UiSurface & { type: "Dialog" }) => showUi({ form }, view)
};
