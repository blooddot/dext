import { countValue } from "./dataMotion.js";
import { presetFrames } from "./motionPresets.js";
import { configOf, duration, playMotion, stopMotion, syncMotion } from "./motionEngine.js";
import { advanceProgress, highlightUpdate, rollValue } from "./motion.js";
import { bindData, updateData } from "./dataComponents.js";
import type { UiButton, UiSlot } from "../../../shared/ui/contracts/uiComposition.js";
import type { UiComponentResponse, UiFormAction, UiInteractionState } from "../../../shared/ui/contracts/uiForm.js";
import type { UiNode } from "../../../shared/ui/contracts/uiView.js";
import { layoutNodes } from "../../../shared/ui/components/liveComponents.js";
import { renderUiNode } from "../../../shared/ui/rendering/uiViewPresentation.js";
import { domUiAdapter } from "./domUiAdapter.js";

export function syncButton(button: HTMLButtonElement, props: UiButton | UiFormAction): void {
  syncButtonContent(button, props);
  button.toggleAttribute("disabled", !!(props.disabled || props.loading));
}

/** Submit buttons derive availability from the entire form in a single pass. */
export function syncButtonContent(button: HTMLButtonElement, props: UiButton | UiFormAction): void {
  syncMotion(button, "Button", props.motion, undefined, props);
  const icon = props.loading ? "loading" : props.icon;
  const text = props.iconOnly ? "" : props.label;
  if (props.iconOnly) {
    if (button.getAttribute("aria-label") !== props.label) button.setAttribute("aria-label", props.label);
    const title = props.description ?? props.label;
    if (button.title !== title) button.title = title;
  }
  // Retain the focused control and its icon across keystrokes and live revisions.
  if (button.textContent !== text) button.textContent = text;
  const glyph = button.firstElementChild;
  if (icon) {
    const classes = "codicon codicon-" + icon + (props.loading ? " codicon-modifier-spin" : "");
    const next = glyph ?? button.ownerDocument.createElement("i");
    if (next.className !== classes) next.className = classes;
    if (!glyph) {
      next.setAttribute("aria-hidden", "true");
      button.prepend(next);
    }
    if (button.dataset.icon !== icon) button.dataset.icon = icon;
  } else if (glyph) {
    glyph.remove();
    delete button.dataset.icon;
  }
  if (props.loading) button.setAttribute("aria-busy", "true");
  else if (button.hasAttribute("aria-busy")) button.removeAttribute("aria-busy");
}

interface Binding {
  node: UiNode | UiSlot;
  element: HTMLElement;
  release?: AbortController;
  open?: boolean;
}

function syncAttributes(target: Element, source: Element, names: string[]): void {
  for (const name of names) {
    const value = source.getAttribute(name);
    if (value === target.getAttribute(name)) continue;
    if (value === null) target.removeAttribute(name);
    else target.setAttribute(name, value);
  }
}

/** Keep the animated elements mounted. Derive attributes from the same renderer as History. */
function syncFeedback({ element, node }: Binding, previous: Binding["node"]): boolean {
  if (node.type === "Steps" && previous.type === "Steps") {
    // Structural changes need fresh measurements from the responsive steps element.
    if (node.orientation !== previous.orientation || node.items.length !== previous.items.length ||
        node.items.some((item, i) => item.title !== previous.items[i]!.title)) return false;
    const next = renderUiNode(domUiAdapter(element.ownerDocument), node);
    const task = element.querySelector(".step-task");
    const replacement = next.querySelector(".step-task");
    if (replacement) element.prepend(replacement);
    task?.remove();
    const items = next.querySelectorAll("li");
    element.querySelectorAll("li").forEach((item, i) => {
      const updated = items[i]!;
      syncAttributes(item, updated, ["data-status", "aria-label", "aria-current", "title"]);
      if (node.items[i]!.status === previous.items[i]!.status) return;
      item.firstElementChild!.replaceChildren(...updated.firstElementChild!.childNodes);
    });
  } else if (node.type === "Progress" && previous.type === "Progress") {
    const next = renderUiNode(domUiAdapter(element.ownerDocument), node);
    element.firstElementChild!.textContent = next.firstElementChild!.textContent;
    const progress = element.querySelector("progress")!;
    const from = progress.position;
    syncAttributes(progress, next.querySelector("progress")!, ["aria-label", "max", "value"]);
    const track = element.querySelector<HTMLElement>(".progress-track")!;
    syncAttributes(track, next.lastElementChild!, ["style"]);
    advanceProgress(track, from, progress.position, node.motion !== "none" && from >= 0 &&
      progress.position > from && (node.max ?? 100) === (previous.max ?? 100));
  } else if (node.type === "Loading" || node.type === "Spinner") {
    element.lastChild!.textContent = node.label;
  } else if (node.type === "Text" || node.type === "Badge") {
    const next = renderUiNode(domUiAdapter(element.ownerDocument), node);
    syncAttributes(element, next, ["data-ui-tone", "data-status"]);
    if (element.textContent !== node.text) element.textContent = node.text;
  } else return false;

  return true;
}

/** Preserve local state when either kind of view patches a component. */
function syncDisplay(binding: Binding, previous: Binding["node"], reset: boolean, explicitOpen: boolean): boolean {
  const { element, node } = binding;
  if ("motion" in node || "motion" in previous) {
    syncMotion(element, node.type, "motion" in node ? node.motion : undefined, "tone" in node ? node.tone : undefined);
  }
  const card = !reset && element.parentElement?.closest<HTMLElement>('[data-update="highlight"], [data-update="crossfade"]');
  if (card && JSON.stringify(previous) !== JSON.stringify(node)) highlightUpdate(card);
  const config = configOf(element);
  if (syncFeedback(binding, previous)) {
    if (reset) return true;
    const success = node.type === "Progress" && previous.type === "Progress" ?
      node.value === (node.max ?? 100) && previous.value !== node.value :
      node.type === "Steps" && previous.type === "Steps" && node.items.every(item => item.status === "completed") &&
        previous.items.some(item => item.status !== "completed");
    const failed = node.type === "Steps" && previous.type === "Steps" && node.items.some((item, i) =>
      item.status === "failed" && previous.items[i]?.status !== "failed");
    const changed = (node.type === "Text" || node.type === "Badge") && (previous.type === "Text" || previous.type === "Badge") &&
      (node.text !== previous.text || (node.type === "Badge" && previous.type === "Badge" && node.status !== previous.status));
    const spec = success ? config.success : failed ? config.error : changed ? config.update : undefined;
    if (spec) playMotion(element, "dext-feedback", presetFrames(spec), duration(element), { spec });
    return true;
  }
  if (node.type === "KeyValue" && previous.type === "KeyValue") {
    element.toggleAttribute("data-metric", node.variant === "metric");
    element.firstElementChild!.textContent = node.label;
    const value = element.querySelector("dd")!;
    stopMotion(value, "dext-value");
    stopMotion(value, "dext-count");
    stopMotion(value, "dext-roll-out");
    value.textContent = String(node.value);
    delete value.dataset.roll;
    if (!reset && previous.value !== node.value) {
      const spec = config.update;
      if (spec && (spec.effect === "highlight" || spec.effect === "crossfade")) {
        playMotion(value, "dext-value", presetFrames(spec), duration(value), { spec });
      } else if (typeof node.value === "number" && typeof previous.value === "number") {
        if (spec?.effect === "count") countValue(value, previous.value, node.value);
        else if (node.motion === "roll" || spec?.effect === "roll") rollValue(value, previous.value, node.value);
      }
    }
    return true;
  }
  if (node.type === "Table" || (node.type === "List" && "dataSource" in node)) {
    return updateData(element, node, reset);
  } else if (node.type === "List" && reset) {
    updateData(element, undefined, true);
  } else if (node.type === "Tabs" || node.type === "Pagination") {
    if (node.value === undefined && !reset) return true;
    const value = node.value ?? node.defaultValue;
    const index = node.type === "Pagination" ? (node.value ?? node.defaultValue ?? 1) - 1 :
      node.selected ?? Math.max(0, node.children.findIndex((tab, i) => (tab.value ?? String(i)) === value));
    element.dispatchEvent(new CustomEvent("ui-set", { detail: index }));
  } else if (node.type === "Disclosure" && previous.type === "Disclosure" && element instanceof HTMLDetailsElement) {
    if (reset || explicitOpen || node.open !== previous.open) element.open = !!node.open;
    const summary = element.querySelector("summary")!;
    if (previous.title !== node.title) summary.firstElementChild!.textContent = node.title;
    if (previous.meta !== node.meta) summary.lastElementChild!.textContent = node.meta ?? "";
  } else if (node.type === "Tree" && element instanceof HTMLDetailsElement && previous.type === "Tree") {
    if (reset || explicitOpen || node.open !== previous.open) binding.open = element.open = !!node.open;
    if (reset) element.querySelector("summary")?.removeAttribute("aria-current");
  } else return false;
  return true;
}

/** Output has no form event channel. The host has already validated the updated snapshot. */
export class DisplayComponents {
  private readonly bindings = new Map<string, Binding>();

  observe(node: Binding["node"], element: HTMLElement): void {
    if ("id" in node && node.id) this.bindings.set(node.id, { node, element });
  }

  patch(id: string, nodes: UiNode[]): boolean {
    const binding = this.bindings.get(id);
    if (!binding) return false;
    for (const node of layoutNodes(nodes)) {
      if (!("id" in node) || node.id !== id || node.type !== binding.node.type) continue;
      const previous = binding.node;
      binding.node = node;
      if (syncDisplay(binding, previous, false, node.type === "Tree")) return true;
      const element = renderUiNode(domUiAdapter(binding.element.ownerDocument), node);
      binding.element.replaceWith(element);
      binding.element = element;
      return true;
    }
    return false;
  }
}

/** Bind only live components. History uses the same renderer without listeners. */
export class InteractionComponents {
  readonly submits = new Map<string, HTMLButtonElement>();
  private readonly bindings = new Map<string, Binding>();
  // Anonymous stateful controls keep their own binding for reset. No generated ID crosses the API.
  private readonly anonymous = new Set<Binding>();
  private readonly buttons: Binding[] = [];
  private layoutRevision = 0;
  private resetRevision = 0;
  private readonly events = new AbortController();

  constructor(private readonly emit: (event: UiComponentResponse) => boolean, private readonly cancel: () => void) {}

  bind(node: UiSlot | UiNode, element: HTMLElement): void {
    const binding: Binding = { node, element };
    if ("id" in node && node.id) this.bindings.set(node.id, binding);
    else if (node.type === "Tabs" || node.type === "Pagination" || node.type === "Disclosure" || node.type === "Tree" ||
      node.type === "Toast" || node.type === "List" || node.type === "Table" || node.type === "FileTree" || node.type === "Drawer" || node.type === "Popover") {
      this.anonymous.add(binding);
    }
    if (!("children" in node) && node.type !== "Button" && (("id" in node && node.id) || this.anonymous.has(binding))) {
      binding.release = new AbortController();
    }
    const { signal } = binding.release ?? this.events;
    const notify = (event: NonNullable<UiComponentResponse["event"]>, value?: UiComponentResponse["value"], direction?: "asc" | "desc") => {
      if ("id" in node && node.id) this.emit({ kind: "ui", type: "form", status: "event", id: node.id, event,
        ...(value !== undefined && { value }), ...(direction && { direction }) });
    };
    if (node.type === "Table" || (node.type === "List" && "dataSource" in node)) bindData(element, node, notify, signal);
    if (node.type === "Menu" || (node.type === "FileTree" && node.selectable)) {
      element.addEventListener("click", event => {
        const target = event.target instanceof Element ? event.target.closest("button") : null;
        if (!target || target.disabled || !element.contains(target)) return;
        const { menuAction, file } = target.dataset;
        if (menuAction) {
          target.closest<HTMLElement>("[popover]")?.hidePopover();
          notify("action", menuAction);
        } else if (file) {
          element.querySelector('[aria-pressed="true"]')?.setAttribute("aria-pressed", "false");
          target.setAttribute("aria-pressed", "true");
          notify("select", file);
        }
      }, { signal });
    }
    if (node.type === "Tree" && element instanceof HTMLDetailsElement) {
      binding.open = element.open;
      element.addEventListener("toggle", () => {
        if (element.open === binding.open) return;
        binding.open = element.open;
        notify("expand", element.open);
      }, { signal });
      if (node.selectable) element.querySelector("summary")!.addEventListener("click", () => {
        const root = element.closest("form") ?? element;
        root.querySelector("summary[aria-current]")?.removeAttribute("aria-current");
        element.querySelector("summary")!.setAttribute("aria-current", "true");
        notify("select", node.title);
      }, { signal });
    }
    if (node.type === "Image" && node.id) element.addEventListener("ui-preview", () => notify("preview"), { signal });
    if (node.type === "Video" && node.id) {
      for (const type of ["play", "pause", "ended"] as const) element.addEventListener(type, event => {
        if (event.target instanceof HTMLVideoElement) notify(type);
      }, { capture: true, signal });
    }
    if (node.type === "Button" && element instanceof HTMLButtonElement) {
      syncButton(element, node);
      if (node.intent === "submit") this.submits.set(node.action, element);
      else if (node.action === "cancel") element.addEventListener("click", this.cancel, { signal });
      else {
        this.buttons.push(binding);
        element.addEventListener("click", () => {
          this.emit({ kind: "ui", type: "form", status: "event", id: node.id ?? node.action });
        }, { signal });
      }
    } else if ((node.type === "Tabs" || node.type === "Pagination") && node.id) {
      const id = node.id;
      element.addEventListener("ui-select", event => {
        const current = binding.node;
        if (!(event instanceof CustomEvent) || typeof event.detail !== "number" ||
            (current.type !== "Tabs" && current.type !== "Pagination")) return;
        const index = event.detail;
        const value = current.type === "Tabs" ? current.children[index]?.value ?? String(index) : index + 1;
        const handled = this.emit({ kind: "ui", type: "form", status: "event", id, value });
        if (handled && current.value !== undefined) event.preventDefault();
      }, { signal });
    }
  }

  sync(state: Pick<UiInteractionState, "form" | "layoutRevision" | "resetRevision" | "componentUpdates">): void {
    if (!state.layoutRevision || state.layoutRevision <= this.layoutRevision) return;
    const previous = this.layoutRevision;
    this.layoutRevision = state.layoutRevision;
    const reset = (state.resetRevision ?? 0) > this.resetRevision;
    this.resetRevision = state.resetRevision ?? 0;
    // Snapshot the set because some resets replace their binding.
    if (reset) for (const binding of [...this.anonymous]) this.syncBinding(binding, binding.node, true, false);
    for (const node of layoutNodes(state.form.layout ?? [])) {
      if (!("id" in node) || !node.id || node.type === "Tab") continue;
      const binding = this.bindings.get(node.id);
      if (!binding) continue;
      const updates = state.componentUpdates;
      const update = updates && Object.hasOwn(updates, node.id) ? updates[node.id] : undefined;
      if (!reset && (updates ? (update?.revision ?? 0) <= previous : binding.node === node)) continue;
      this.syncBinding(binding, node, reset, (update?.openRevision ?? 0) > previous);
    }
  }

  private syncBinding(binding: Binding, node: Binding["node"], reset: boolean, explicitOpen: boolean): void {
    const { element, node: previous } = binding;
    binding.node = node;
    if (node.type === "Pagination" && node.total !== undefined && (reset || previous.type !== "Pagination" ||
        node.value !== previous.value || node.total !== previous.total || JSON.stringify(node.children) !== JSON.stringify(previous.children))) {
      element.dataset.pageCount = String(Math.ceil(node.total / (node.pageSize ?? 10)));
      const page = element.querySelector<HTMLElement>(":scope > [data-ui-page]")!;
      for (const [id, child] of this.bindings) {
        if (page.contains(child.element)) this.bindings.delete(id);
      }
      for (const child of this.anonymous) {
        if (page.contains(child.element)) this.anonymous.delete(child);
      }
      const adapter = domUiAdapter(element.ownerDocument);
      const context = { bind: (next: Binding["node"], el: HTMLElement) => this.bind(next, el) };
      page.replaceChildren(...node.children.map(child => renderUiNode(adapter, child, context)));
    }
    if (syncDisplay(binding, previous, reset, explicitOpen)) return;
    if (node.type === "Button" && element instanceof HTMLButtonElement) {
      if (node.intent !== "submit") syncButton(element, node);
    } else if (reset && (node.type === "Drawer" || node.type === "Popover")) {
      element.querySelector<HTMLElement>(":scope > :popover-open")?.hidePopover();
    } else if (!("children" in node) && (JSON.stringify(node) !== JSON.stringify(previous) ||
        (reset && (node.type === "FileTree" || node.type === "Toast")))) {
      binding.release?.abort();
      this.anonymous.delete(binding);
      const replacement = renderUiNode(domUiAdapter(element.ownerDocument), node, { bind: (next, el) => this.bind(next, el) });
      element.replaceWith(replacement);
    }
  }

  /** Local adapters can mount host-owned content without exposing DOM handles to scripts. */
  elementFor(id: string): HTMLElement {
    const binding = this.bindings.get(id);
    if (!binding) throw new Error("Unknown local UI component: " + id);
    return binding.element;
  }

  setBusy(busy: boolean): void {
    for (const { node, element } of this.buttons) {
      if (element instanceof HTMLButtonElement && node.type === "Button") element.toggleAttribute("disabled", !!(busy || node.disabled || node.loading));
    }
  }

  dispose(): void {
    this.events.abort();
    for (const binding of this.bindings.values()) binding.release?.abort();
    for (const binding of this.anonymous) binding.release?.abort();
    this.anonymous.clear();
    this.bindings.clear();
    this.buttons.length = 0;
    this.submits.clear();
  }
}
