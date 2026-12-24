import type { UiFormDefinition, UiFormResult } from "../../../shared/ui/contracts/uiForm.js";
import { composeUiForm, type UiSurface } from "../../../shared/ui/contracts/uiComposition.js";
import type { UiLiveHandlers } from "../../../shared/ui/contracts/uiLive.js";
import { openLiveRequest } from "../../../shared/ui/rendering/liveUiRequest.js";
import { showUi } from "../../../shared/ui/api/interactionUi.js";
import { ui } from "../../../shared/ui/api/uiComponents.js";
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
function open(view: UiSurface & { type: "Dialog" }, handlers: UiLiveHandlers = {}, canCancel?: () => boolean,
  local?: { className: string; regions: Record<string, { className?: string; content?: HTMLElement; mount?: (root: HTMLElement) => void }> }) {
  const form = composeUiForm(view, !!handlers.onEvent);
  let revision = 0;
  const content = new InteractionForm(form, result => request.respond(result, revision));
  const dialog = new InteractionDialog(content);
  const request = openLiveRequest({ form, status: "waiting" }, handlers, undefined, state => {
    revision = state.revision!;
    if (state.status !== "waiting") return;
    content.syncLive(state);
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
  if (handlers.onEvent) content.onEvent = event => request.respond(event, revision);
  if (handlers.onChange || handlers.onEvent) content.onChange = change => request.respond(change, revision);
  content.onQuery = response => request.respond(response, revision);
  content.onAction = result => request.respond(result, revision);
  if (local) {
    dialog.element.classList.add(local.className);
    for (const [id, region] of Object.entries(local.regions)) {
      const root = content.component(id);
      if (region.className) root.classList.add(region.className);
      if (region.content) root.append(region.content);
      region.mount?.(root);
    }
  }
  mount(dialog);
  request.start();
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
