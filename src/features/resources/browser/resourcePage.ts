import type { ResourcePageUpdate } from "../contracts/resourceDocuments.js";

declare function acquireVsCodeApi(): { postMessage(message: unknown): void; setState(state: unknown): void };

/** One set of delegated listeners for the lifetime of the resource or preview tab. */
export function mountResourcePage(renderFlows: () => void): void {
  const api = acquireVsCodeApi();
  const collapsed = new Set<string>();
  const nodes = () => Array.from(document.querySelectorAll<HTMLDetailsElement>("[data-resource-node]"));
  const search = () => document.querySelector<HTMLInputElement>("[data-resource-search]");
  const query = () => search()?.value.trim().toLocaleLowerCase() ?? "";
  const viewState = () => ({ query: search()?.value, scrollTop: window.scrollY, collapsed: [...collapsed] });

  function expanded(): boolean {
    return nodes().some(node => node.open && !node.parentElement?.closest("[data-resource-node]"));
  }

  function syncButtons(): void {
    for (const button of document.querySelectorAll<HTMLButtonElement>("[data-resource-toggle-label]")) {
      const open = expanded();
      button.title = (open ? "Collapse " : "Expand ") + button.dataset.resourceToggleLabel;
      button.setAttribute("aria-label", button.title);
      button.setAttribute("aria-expanded", String(open));
      button.querySelector<HTMLElement>('[data-resource-icon="collapse-all"]')!.hidden = !open;
      button.querySelector<HTMLElement>('[data-resource-icon="expand-all"]')!.hidden = open;
    }
  }

  function remember(node: HTMLDetailsElement): void {
    const id = node.dataset.resourceNode!;
    if (node.open) collapsed.delete(id);
    else collapsed.add(id);
  }

  function filter(): void {
    const needle = query();
    let total = 0;
    for (const row of document.querySelectorAll<HTMLElement>("[data-resource-search-text]")) {
      row.hidden = !row.dataset.resourceSearchText!.toLocaleLowerCase().includes(needle);
      if (!row.hidden) total++;
    }
    for (const group of nodes()) {
      const count = group.querySelectorAll("[data-resource-search-text]:not([hidden])").length;
      group.hidden = !!needle && !count;
      group.open = needle ? count > 0 : !collapsed.has(group.dataset.resourceNode!);
      const badge = group.querySelector(":scope > summary .resource-count");
      if (badge) badge.textContent = String(count);
    }
    const empty = document.querySelector<HTMLElement>("[data-resource-no-results]");
    if (empty) empty.hidden = !needle || total > 0;
    syncButtons();
  }

  function toggleVisibility(box: HTMLInputElement): void {
    const pack = box.closest("details[data-resource-pack]");
    const mark = pack?.querySelector<HTMLInputElement>(".resource-pack-visibility");
    if (!pack || !mark) return;
    const boxes = Array.from(pack.querySelectorAll<HTMLInputElement>(".resource-entry-visibility"));
    if (box === mark) {
      for (const item of boxes) item.checked = mark.checked;
      mark.indeterminate = false;
    } else {
      const shown = boxes.filter(item => item.checked).length;
      mark.checked = shown === boxes.length;
      mark.indeterminate = shown > 0 && shown < boxes.length;
    }
  }

  document.addEventListener("click", event => {
    const element = event.target instanceof Element && event.target.closest<HTMLElement>(
      "[data-resource-command],[data-resource-open],[data-resource-navigate],[data-resource-toggle],[data-resource-toggle-all],[data-resource-copy],button[data-resource-scope]"
    );
    if (!element || element.matches(":disabled")) return;
    const { resourceCopy: text, resourceToggle: nodeId, resourceScope: scope, resourceNavigate: direction,
      resourceCommand: command, resourceOpen: open, resourceId: id, resourceKind: kind, resourcePath: path, resourcePack: pack } = element.dataset;
    if (text) {
      event.preventDefault();
      if (document.querySelector(".resource-navigation")) api.postMessage({ type: "resourceCopy", text, viewState: viewState() });
      const previous = element.textContent;
      if (previous !== "Copied") {
        element.textContent = "Copied";
        setTimeout(() => { element.textContent = previous; }, 1200);
      }
      return;
    }
    if (nodeId || element.hasAttribute("data-resource-toggle-all")) {
      event.preventDefault();
      const expand = !expanded();
      for (const node of nodes()) {
        if (nodeId && node.dataset.resourceNode !== nodeId) continue;
        node.open = nodeId ? !node.open : expand;
        remember(node);
      }
      syncButtons();
      return;
    }
    if (scope) api.postMessage({ type: "resourceScope", scope, viewState: viewState() });
    else if (direction) api.postMessage({ type: "resourceNavigate", direction, viewState: viewState() });
    else if (command || open) {
      if (element instanceof HTMLInputElement && element.type === "checkbox") toggleVisibility(element);
      else if (command) event.preventDefault();
      const message = command ? { type: "resourceCommand", command, kind, path, id, pack } : { type: "resourceOpen", id: open };
      api.postMessage(document.querySelector(".resource-navigation") ? { ...message, viewState: viewState() } : message);
    }
  });
  document.addEventListener("toggle", event => {
    const node = event.target;
    if (!(node instanceof HTMLDetailsElement) || !node.dataset.resourceNode) return;
    if (!query()) remember(node);
    syncButtons();
  }, true);
  document.addEventListener("input", event => {
    if (event.target instanceof Element && event.target.matches("[data-resource-search]")) filter();
  });

  function restore(): void {
    const nav = document.querySelector<HTMLElement>("[data-resource-scroll]");
    if (nav?.dataset.resourceState) api.setState(JSON.parse(nav.dataset.resourceState));
    collapsed.clear();
    for (const node of nodes()) remember(node);
    for (const box of document.querySelectorAll<HTMLInputElement>("input[data-resource-indeterminate]")) box.indeterminate = true;
    filter();
    renderFlows();
    window.scrollTo(0, Number(nav?.dataset.resourceScroll) || 0);
  }

  window.addEventListener("message", (event: MessageEvent<ResourcePageUpdate>) => {
    if (event.data?.type !== "resourcePage" || typeof event.data.html !== "string") return;
    const selector = ".resource-panel, .resource-definition";
    const current = document.querySelector<HTMLElement>(selector);
    const template = document.createElement("template");
    template.innerHTML = event.data.html;
    const next = template.content.firstElementChild;
    if (!current || !(next instanceof HTMLElement) || !next.matches(selector)) return;
    if (!updateList(current, next)) current.replaceWith(next);
    restore();
  });
  restore();
}

/** A scope change keeps the actual navigation buttons mounted for keyboard
 * focus and selection transitions. Details and errors have different headers. */
function updateList(current: HTMLElement, next: HTMLElement): boolean {
  const nav = current.querySelector<HTMLElement>(".resource-navigation");
  const incoming = next.querySelector<HTMLElement>(".resource-navigation");
  if (!current.dataset.resourceScope || !next.dataset.resourceScope || !nav || !incoming) return false;
  const buttons = Array.from(nav.querySelectorAll("button"));
  const replacements = incoming.querySelectorAll("button");
  if (buttons.length !== replacements.length || buttons.some((button, i) =>
    button.dataset.resourceScope !== replacements[i]?.dataset.resourceScope)) return false;

  for (const [index, button] of buttons.entries()) {
    const replacement = replacements[index]!;
    button.disabled = replacement.disabled;
    if (button.dataset.resourceScope) {
      button.classList.toggle("is-active", replacement.ariaPressed === "true");
      button.ariaPressed = replacement.ariaPressed;
    } else if (button.textContent !== replacement.textContent) {
      button.textContent = replacement.textContent;
    }
  }
  Object.assign(nav.dataset, incoming.dataset);
  Object.assign(current.dataset, next.dataset);
  incoming.remove();
  while (nav.nextSibling) nav.nextSibling.remove();
  current.append(...next.childNodes);
  return true;
}
