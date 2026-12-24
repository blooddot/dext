import { domUiAdapter } from "../../../platform/browser/ui/domUiAdapter.js";
import { ui } from "../../../shared/ui/api/uiComponents.js";
import { renderUiButton } from "../../../shared/ui/components/pageControls.js";

export function createInputNotificationView(respond: (id: string, open: boolean) => void): (ids: string[]) => void {
  const adapter = domUiAdapter(document);
  const stack = adapter.element("div", { class: "input-notifications", popover: "manual", "aria-live": "polite" }, []);
  const rows = new Map<string, HTMLElement>();

  function position(): void {
    if (!rows.size) {
      stack.remove();
      return;
    }
    // Modal forms make the rest of the document inert. Keep the notification
    // controls in the active dialog's focus scope while it is open.
    const parent = Array.from(document.querySelectorAll("dialog:modal")).at(-1) ?? document.body;
    if (stack.parentElement !== parent) parent.append(stack);
    if (!stack.matches(":popover-open")) stack.showPopover();
  }
  document.addEventListener("toggle", (event) => {
    if (event.target instanceof HTMLDialogElement) position();
  }, true);

  return (ids) => {
    const active = new Set(ids);
    for (const [id, row] of rows) {
      if (!active.has(id)) {
        row.remove();
        rows.delete(id);
      }
    }
    for (const id of ids) {
      if (rows.has(id)) continue;
      const open = renderUiButton(adapter, ui.Button({ action: "open", label: "View question" }), { class: "input-notification-open" });
      const close = renderUiButton(adapter, ui.Button({ action: "dismiss", label: "Dismiss notification", iconOnly: true, icon: "close" }),
        { class: "codicon codicon-close" }, []);
      const row = adapter.element("div", { class: "input-notification" }, ["AI needs your response.", open, close]);
      const finish = (accepted: boolean) => {
        row.remove();
        respond(id, accepted);
      };
      open.addEventListener("click", () => finish(true));
      close.addEventListener("click", () => finish(false));
      rows.set(id, row);
      stack.append(row);
    }
    position();
  };
}
