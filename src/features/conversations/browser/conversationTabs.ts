import type { ConversationSummary } from "../contracts/protocol.js";
import { Spinner } from "../../../shared/ui/components/feedback/feedbackComponents.js";
import { ui } from "../../../shared/ui/api/uiComponents.js";
import { renderUiButton } from "../../../shared/ui/components/pageControls.js";
import { domUiAdapter } from "../../../platform/browser/ui/domUiAdapter.js";
import { syncButton } from "../../../platform/browser/ui/interactionComponents.js";
import { renderTab } from "../../../shared/ui/components/navigation/navigationComponents.js";

export interface ConversationTabActions {
  select(sessionId: string): void;
  close(sessionId: string): void;
  pin(sessionId: string, pinned: boolean): void;
}

export interface ConversationTabStripOptions {
  document: Document;
  container: HTMLElement;
  panel: HTMLElement;
  actions: ConversationTabActions;
}

function labelPanel(panel: HTMLElement, label: HTMLElement | undefined): void {
  if (label) {
    panel.setAttribute("role", "tabpanel");
    panel.setAttribute("aria-labelledby", label.id);
  } else {
    panel.removeAttribute("role");
    panel.removeAttribute("aria-labelledby");
  }
}

interface TabBinding {
  tab: HTMLElement;
  label: HTMLElement;
  action: HTMLButtonElement;
  actions: ConversationTabActions;
}

const bindings = new WeakMap<HTMLElement, TabBinding>();

function createTab(options: ConversationTabStripOptions, conversation: ConversationSummary, active: boolean): TabBinding {
  const adapter = domUiAdapter(options.document);
  const node = ui.Tab({ title: conversation.title, value: conversation.id, children: [] });
  const label = renderTab(adapter, node, active, {
    id: `conversation-tab-${encodeURIComponent(node.value)}`, class: "conversation-tab-label", "aria-controls": options.panel.id
  });
  const activity = Spinner(adapter, {
    class: "conversation-tab-activity codicon codicon-loading codicon-modifier-spin",
    title: "Dext turn running", role: false
  }, "Dext turn running");
  const action = renderUiButton(adapter, tabAction(conversation)) as HTMLButtonElement;
  const tab = adapter.element("div", {
    class: "conversation-tab", "data-session-id": node.value, role: "presentation"
  }, [label, activity, action]);
  const binding = { tab, label, action, actions: options.actions };
  bindings.set(tab, binding);
  // Select on press to avoid waiting for Chromium to synthesize a click.
  // The click fallback also handles keyboard activation.
  label.addEventListener("pointerdown", event => {
    if (event.button === 0) binding.actions.select(conversation.id);
  });
  label.addEventListener("click", () => binding.actions.select(conversation.id));
  action.addEventListener("click", event => {
    event.stopPropagation();
    if (tab.classList.contains("pinned")) binding.actions.pin(conversation.id, false);
    else binding.actions.close(conversation.id);
  });
  // Middle-click closes a tab, matching VS Code editor tabs. Prevent the
  // mousedown default as well: Chromium otherwise enables autoscroll on a
  // horizontally overflowing tab strip before `auxclick` is dispatched.
  let middleButtonDown = false;
  tab.addEventListener("mousedown", (event) => {
    if (event.button !== 1) return;
    event.preventDefault();
    event.stopPropagation();
    middleButtonDown = true;
    binding.actions.close(conversation.id);
  });
  tab.addEventListener("auxclick", (event) => {
    if (event.button !== 1) return;
    event.preventDefault();
    event.stopPropagation();
    // Keep a fallback for environments that do not deliver mousedown for
    // auxiliary buttons, while avoiding a duplicate close request.
    if (!middleButtonDown) binding.actions.close(conversation.id);
    middleButtonDown = false;
  });
  return binding;
}

function tabAction(conversation: ConversationSummary) {
  return ui.Button({
    action: conversation.pinned ? "unpin" : "close", icon: conversation.pinned ? "pinned" : "close", iconOnly: true,
    label: `${conversation.pinned ? "Unpin" : "Close"} ${conversation.title}`,
    description: conversation.running ? "Stop the running turn before closing"
      : conversation.pinned ? "Unpin conversation" : "Close conversation",
    disabled: conversation.running
  });
}

/** Reconcile by session id. Updates to another tab must not discard keyboard focus or drag state. */
export function renderConversationTabs(
  options: ConversationTabStripOptions,
  sessions: readonly ConversationSummary[],
  activeId: string
): HTMLElement | undefined {
  const { document, container, panel, actions } = options;
  const row = container.querySelector<HTMLElement>(".conversation-tab-row") ??
    domUiAdapter(document).element("div", { class: "conversation-tab-row", role: "presentation" }, []);
  if (!row.parentElement) container.replaceChildren(row);
  const previous = new Map(Array.from(row.children, child => [(child as HTMLElement).dataset.sessionId, child as HTMLElement]));
  const focused = document.activeElement;
  container.hidden = sessions.length === 0;
  let activeLabel: HTMLElement | undefined;
  for (const [index, conversation] of sessions.entries()) {
    const active = conversation.id === activeId;
    const prior = previous.get(conversation.id);
    const binding = (prior && bindings.get(prior)) ?? createTab(options, conversation, active);
    binding.actions = actions;
    const { tab, label, action } = binding;
    if (prior === tab) previous.delete(conversation.id);
    tab.classList.toggle("active", active);
    tab.classList.toggle("pinned", conversation.pinned);
    tab.classList.toggle("running", conversation.running);
    tab.title = conversation.running ? `${conversation.title} — running` : conversation.title;
    tab.dataset.vscodeContext = JSON.stringify({
      webviewSection: "conversationTab", sessionId: conversation.id, dextTabPinned: conversation.pinned,
      dextTabTitle: conversation.title, preventDefaultContextMenuItems: true
    });
    if (label.textContent !== conversation.title) label.textContent = conversation.title;
    label.setAttribute("aria-selected", String(active));
    if (active) activeLabel = label;
    action.className = conversation.pinned ? "conversation-tab-pin" : "conversation-tab-close";
    syncButton(action, tabAction(conversation));
    const current = row.children.item(index);
    if (current !== tab) row.insertBefore(tab, current);
  }
  for (const stale of previous.values()) stale.remove();
  labelPanel(panel, activeLabel);
  if (focused instanceof HTMLElement && row.contains(focused) && focused !== document.activeElement) {
    focused.focus({ preventScroll: true });
  }
  return activeLabel?.parentElement ?? undefined;
}

export function selectRenderedConversationTab(container: HTMLElement, panel: HTMLElement, sessionId: string): void {
  let activeLabel: HTMLElement | undefined;
  for (const tab of container.querySelectorAll<HTMLElement>(".conversation-tab")) {
    const active = tab.dataset.sessionId === sessionId;
    tab.classList.toggle("active", active);
    const label = tab.querySelector<HTMLElement>("[role=tab]");
    label?.setAttribute("aria-selected", String(active));
    if (active && label) activeLabel = label;
  }
  labelPanel(panel, activeLabel);
}
