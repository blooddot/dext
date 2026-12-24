import type { UiFormDefinition, UiFormResult } from "../../../shared/contracts/uiForm.js";
import { composeUiForm, type UiSurface } from "../../../shared/contracts/uiComposition.js";
import type { UiLiveHandlers } from "../../../shared/contracts/uiLive.js";
import { openLiveRequest } from "../../../shared/lib/ui/liveUiRequest.js";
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

/** The browser adapter shares revisions, action dispatch and terminal results
 * with hosted views. Native dialog affordances stay local to the Webview. */
function open(view: UiSurface & { type: "Dialog" }, handlers: UiLiveHandlers = {}, canCancel?: () => boolean) {
  const form = composeUiForm(view);
  let revision = 0;
  const content = new InteractionForm(form, result => request.respond(result, revision));
  const dialog = new InteractionDialog(content);
  const request = openLiveRequest({ form, status: "waiting" }, handlers, undefined, state => {
    revision = state.revision!;
    if (state.status !== "waiting") return;
    content.syncFields(state.form, state.fieldUpdates);
    content.setStatus(state.feedback ?? "");
    content.syncActions(state.form.actions, state.busy, state.fieldErrors);
  }, () => {
    content.disable();
    dialog.close();
    dialog.element.remove();
  });
  content.onCancel = () => {
    if (!canCancel || canCancel()) request.respond({ kind: "ui", type: "form", status: "cancelled", answers: {} }, revision);
  };
  dialog.element.addEventListener("click", event => {
    if (event.target === dialog.element) content.cancel();
  });
  if (handlers.onChange) content.onChange = change => request.respond(change, revision);
  content.onAction = result => request.respond(result, revision);
  request.start();
  mount(dialog);
  return {
    ...request.handle,
    element: dialog.element,
    setCloseLabel: (label: string) => dialog.setCloseLabel(label),
    field: (name: string) => content.field(name)
  };
}

export const dialogUi = {
  open,
  ...ui,
  show: (view: UiSurface & { type: "Dialog" }) => showUi({ form }, view)
};
