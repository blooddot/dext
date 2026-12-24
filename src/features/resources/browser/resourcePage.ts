import { bindMenuKeys } from "../../../platform/browser/navigationBindings.js";
import { registerUiNavigation } from "../../../platform/browser/ui/navigation.js";
import type { ResourcePageUpdate } from "../contracts/resourceDocuments.js";
import type { EditorTokenTheme } from "../../../shared/contracts/theme.js";

declare function acquireVsCodeApi(): { postMessage(message: unknown): void; setState(state: unknown): void };

declare global {
  interface Window {
    dextMountUiGallery?: (root: HTMLElement, post: (message: unknown) => void) => () => void;
  }
}

let loading: Promise<void> | undefined;
function loadGallery(): Promise<void> {
  if (window.dextMountUiGallery) return Promise.resolve();
  return loading ??= new Promise<void>((resolve, reject) => {
    const src = document.querySelector<HTMLMetaElement>('meta[name="dext-ui-gallery"]')?.content;
    if (!src) { reject(new Error("Missing UI Kit bundle")); return; }
    const script = document.createElement("script");
    script.src = src;
    script.nonce = document.querySelector<HTMLMetaElement>('meta[name="dext-script-nonce"]')?.content ?? "";
    script.onload = () => window.dextMountUiGallery ? resolve() : reject(new Error("Could not initialize UI Kit"));
    script.onerror = () => reject(new Error("Could not load UI Kit"));
    const styles = document.createElement("link");
    styles.rel = "stylesheet";
    styles.href = new URL("uiGallery.css", src).href;
    styles.onload = () => document.head.append(script);
    styles.onerror = () => reject(new Error("Could not load UI Kit styles"));
    document.head.append(styles);
  }).finally(() => { loading = undefined; });
}

/** One set of delegated listeners for the lifetime of the resource or preview tab. */
export function mountResourcePage(renderFlows: () => void): void {
  registerUiNavigation();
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
    element.closest<HTMLElement>(".resource-create [popover]")?.hidePopover();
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

  let disposeGallery: (() => void) | undefined;
  function restore(): void {
    disposeGallery?.();
    disposeGallery = undefined;
    const trigger = document.querySelector<HTMLButtonElement>(".resource-create > button");
    const menu = trigger?.popoverTargetElement;
    if (trigger && menu instanceof HTMLElement) {
      menu.ontoggle = () => trigger.setAttribute("aria-expanded", String(menu.matches(":popover-open")));
      bindMenuKeys(menu, { close: () => menu.hidePopover() });
    }
    const gallery = document.querySelector<HTMLElement>("[data-ui-gallery]");
    if (gallery) {
      void loadGallery().then(() => {
        if (gallery.isConnected) disposeGallery = window.dextMountUiGallery!(gallery, message => api.postMessage(message));
      }).catch(() => { gallery.textContent = "Unable to open UI Kit. Refresh Resources to try again."; });
    }
    const nav = document.querySelector<HTMLElement>("[data-resource-scroll]");
    if (nav?.dataset.resourceState) api.setState(JSON.parse(nav.dataset.resourceState));
    collapsed.clear();
    for (const node of nodes()) remember(node);
    for (const box of document.querySelectorAll<HTMLInputElement>("input[data-resource-indeterminate]")) box.indeterminate = true;
    filter();
    renderFlows();
    window.scrollTo(0, Number(nav?.dataset.resourceScroll) || 0);
  }

  window.addEventListener("message", (event: MessageEvent<ResourcePageUpdate | { type: "editorTokenTheme"; theme?: EditorTokenTheme }>) => {
    if (event.data?.type === "editorTokenTheme") {
      const meta = document.querySelector<HTMLMetaElement>('meta[name="dext-ui-gallery"]');
      if (meta) meta.dataset.tokenTheme = JSON.stringify(event.data.theme ?? {});
      return;
    }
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

/** Keep navigation and scope buttons mounted so a keyboard user can continue switching scopes. */
function updateList(current: HTMLElement, next: HTMLElement): boolean {
  const nav = current.querySelector<HTMLElement>(".resource-navigation");
  const incoming = next.querySelector<HTMLElement>(".resource-navigation");
  const scope = current.querySelector<HTMLElement>(".resource-toolbar > .resource-scope-switch");
  const nextScope = next.querySelector<HTMLElement>(".resource-toolbar > .resource-scope-switch");
  if (!current.dataset.resourceScope || !next.dataset.resourceScope || !nav || !incoming || !scope || !nextScope) return false;
  const buttons = Array.from(scope.querySelectorAll("button"));
  const replacements = nextScope.querySelectorAll("button");
  if (buttons.length !== replacements.length || buttons.some((button, i) =>
    button.dataset.resourceScope !== replacements[i]?.dataset.resourceScope)) return false;

  for (const [index, button] of buttons.entries()) {
    button.ariaPressed = replacements[index]!.ariaPressed;
    button.classList.toggle("is-active", button.ariaPressed === "true");
  }
  const history = incoming.querySelectorAll<HTMLButtonElement>(".resource-history button");
  nav.querySelectorAll<HTMLButtonElement>(".resource-history button").forEach((button, i) => { button.disabled = history[i]!.disabled; });
  Object.assign(nav.dataset, incoming.dataset);
  Object.assign(current.dataset, next.dataset);
  replaceAfter(scope, nextScope);
  replaceAfter(scope.parentElement!, nextScope.parentElement!);
  return true;
}

function replaceAfter(anchor: HTMLElement, source: HTMLElement): void {
  while (anchor.nextSibling) anchor.nextSibling.remove();
  while (source.nextSibling) anchor.parentElement!.append(source.nextSibling);
}
