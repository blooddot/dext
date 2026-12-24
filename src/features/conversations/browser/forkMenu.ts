import { domUiAdapter } from "../../../platform/browser/ui/domUiAdapter.js";
import { bindMenuKeys, focusMenuItem } from "../../../platform/browser/navigationBindings.js";
import { dialogUi as ui } from "../../../platform/browser/ui/dialogUi.js";
import { localCheckboxGroup } from "../../../platform/browser/ui/selectionGroupField.js";
import { renderMenuAction } from "../../../shared/ui/components/pageControls.js";
import { Menu } from "../../../shared/ui/components/navigation/navigationComponents.js";
import type { CompactForkRequest, ForkChoices } from "../contracts/protocol.js";
import { HISTORY_CONTEXT_LIMIT } from "../domain/conversationFork.js";

type Post = (request: CompactForkRequest) => void;

export function openForkMenu(trigger: HTMLElement, sessionId: string, turnId: string | undefined, native: () => void, post: Post): void {
  const adapter = domUiAdapter(document);
  const model = ui.Menu({ id: "fork", label: "Fork", items: [
    { action: "native", icon: "repo-forked", label: turnId ? "Fork from here" : "Fork conversation", description: "Continue from the original context" },
    { action: "clean", icon: "clear-all", label: "Clean Fork", description: "Keep Thinking visible while sending only questions and answers to the agent" },
    { action: "choose", icon: "checklist", label: "Selective Fork…", description: "Choose questions and answers through this point" }
  ] });
  const menu = Menu(adapter, model.label, { class: "composer-popover fork-menu", popover: "auto", hidden: false });
  const close = () => {
    menu.hidePopover();
    trigger.focus({ preventScroll: true });
  };
  for (const { action, description, ...item } of model.items) {
    const button = renderMenuAction(adapter, { action, ...item }, {
      class: "composer-menu-option", title: description ?? item.label, role: "menuitem", tabindex: "-1"
    });
    button.addEventListener("click", () => {
      close();
      if (action === "native") native();
      else if (action === "clean" || action === "choose") post({ type: "compactFork", sessionId, turnId, forkMode: action });
    });
    menu.append(button);
  }
  bindMenuKeys(menu, { close });
  trigger.setAttribute("aria-expanded", "true");
  menu.addEventListener("toggle", () => {
    if (menu.matches(":popover-open")) return;
    trigger.setAttribute("aria-expanded", "false");
    menu.remove();
  });
  document.body.append(menu);
  menu.showPopover();
  const rect = trigger.getBoundingClientRect();
  menu.style.left = Math.max(4, Math.min(rect.left, innerWidth - menu.offsetWidth - 6)) + "px";
  menu.style.top = Math.max(4, rect.bottom + menu.offsetHeight + 6 < innerHeight ? rect.bottom + 3 : rect.top - menu.offsetHeight - 3) + "px";
  focusMenuItem(menu, 0);
}

export function selectForkTurns({ sessionId, turnId, turns }: ForkChoices, post: Post): void {
  let selectedIds: string[] = [];
  const dialog = ui.open(ui.Dialog({
    title: "Selective Fork",
    description: "Start a new conversation with selected questions and answers. Earlier turns remain available on demand.",
    children: [ui.Input({ name: "filter", label: "Filter turns", required: false, placeholder: "Search previews…" })],
    footer: [
      ui.Button({ action: "cancel", label: "Cancel" }),
      ui.Button({ action: "fork", label: "Fork", variant: "primary" })
    ]
  }), {
    onChange: event => group.filter(String(event.value ?? ""))
  });
  // Use the local group directly so conversations longer than a workflow form's
  // option limit can still select non-contiguous turns across transcript pages.
  const group = localCheckboxGroup({
    id: "fork", label: "Choose turns", required: true,
    options: turns.map((turn, i) => ({ value: turn.id, label: `#${i + 1}  ${turn.input}`, description: turn.answer }))
  }, refresh);
  function refresh(values: string[]) {
    selectedIds = values;
    const selected = new Set(selectedIds);
    const chars = turns.reduce((sum, turn) => sum + (selected.has(turn.id) ? turn.chars : 0), 0);
    dialog.update("fork", { disabled: !selectedIds.length });
    dialog.setStatus(`${selectedIds.length} / ${turns.length} selected · ${chars.toLocaleString()} characters` +
      (chars > HISTORY_CONTEXT_LIMIT ? " · Only the newest 120,000 characters fit the initial message." : ""));
  }
  group.element.classList.add("fork-options");
  const field = dialog.field("filter");
  field.after(group.element);
  void dialog.closed.then(result => {
    if (result?.action === "fork" && selectedIds.length) post({ type: "compactFork", sessionId, turnId, forkMode: "selective", selectedIds });
  });
  refresh([]);
}
