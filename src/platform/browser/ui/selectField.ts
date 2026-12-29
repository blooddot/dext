import type { UiFieldAnswer, UiSelectionField } from "../../../shared/ui/contracts/uiForm.js";
import { Input } from "../../../shared/ui/components/input/formComponents.js";
import { Menu, MenuItem, MenuTrigger } from "../../../shared/ui/components/navigation/navigationComponents.js";
import { Button, IconButton } from "../../../shared/ui/components/input/nativeControls.js";
import { interactionOptionDescription, type FieldControl } from "./interactionControls.js";
import { domUiAdapter } from "./domUiAdapter.js";

let popupId = 0;
const SEARCH_THRESHOLD = 10;
/** A top-layer popover keeps dropdowns inside small dialogs from being clipped. */
export function selectField(field: UiSelectionField, draft: UiFieldAnswer | undefined, change: () => void): FieldControl {
  const adapter = domUiAdapter(document);
  const element = adapter.element("div", { class: "interaction-select" }, []);
  const selected = new Set(draft && draft.type !== "input" ? draft.selected : field.default ?? []);
  const id = `interaction-list-${++popupId}`;
  const attrs = { "aria-label": field.label };
  const trigger = field.menu ? MenuTrigger(adapter, id, attrs, []) : Button(adapter, {
    "aria-haspopup": "listbox", "aria-expanded": "false", ...attrs, "aria-controls": id
  });
  const popup = adapter.element("div", { class: "interaction-select-popup", popover: "manual" }, []);
  const list = field.menu ? Menu(adapter, field.label, { id, hidden: false }) : adapter.element("div", {
    id, role: "listbox", ...attrs, "aria-multiselectable": field.multiple ? "true" : false
  }, []);
  const options: HTMLButtonElement[] = [];
  const search = (field.searchable ?? field.options.length > SEARCH_THRESHOLD) ? Input(adapter, {
    type: "search", placeholder: "Search options…", "aria-label": `Search ${field.label}`, "aria-controls": id,
    autocomplete: "off", tabindex: "-1"
  }) as HTMLInputElement : undefined;
  const empty = adapter.element("div", { role: "status", hidden: true }, ["No matching options"]);
  if (search) {
    popup.append(search);
    search.addEventListener("input", filter);
  }
  popup.append(list, empty);
  function filter(): void {
    const query = search?.value.trim().toLowerCase() ?? "";
    for (const item of options) item.hidden = !item.textContent.toLowerCase().includes(query);
    empty.hidden = options.some(item => !item.hidden);
    list.scrollTop = 0;
  }
  let opened = false;
  const observer = new ResizeObserver(() => { if (opened) position(); });
  const close = (focus = true): void => {
    if (!opened) return; opened = false;
    observer.disconnect();
    window.removeEventListener("resize", position);
    document.removeEventListener("scroll", onScroll, true);
    popup.hidePopover(); trigger.setAttribute("aria-expanded", "false");
    if (focus && trigger.isConnected) trigger.focus();
  };
  const refresh = (): void => {
    const labels = field.options.filter(option => selected.has(option.value)).map(option => option.label);
    trigger.textContent = labels.length > 1 ? `${labels.length} selected` : labels[0] || field.placeholder || "Select…";
    trigger.title = labels.join(", ") || trigger.textContent;
    trigger.setAttribute("aria-description", trigger.title);
    options.forEach((option) => option.setAttribute(field.menu ? "aria-checked" : "aria-selected", String(selected.has(option.value))));
  };
  function onScroll(event: Event): void {
    if (event.target instanceof Node && event.target.contains(trigger)) position();
  }
  function position(): void {
    const rect = trigger.getBoundingClientRect();
    if (!trigger.isConnected || rect.bottom < 0 || rect.top > window.innerHeight) { close(false); return; }
    popup.style.minWidth = String(Math.min(rect.width, window.innerWidth - 16)) + "px";
    const width = popup.offsetWidth || rect.width;
    popup.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))}px`;
    const below = window.innerHeight - rect.bottom - 8;
    const above = rect.top - 8;
    popup.style.maxHeight = `${Math.max(50, Math.min(280, Math.max(below, above)))}px`;
    popup.style.top = below >= Math.min(280, above) ? `${rect.bottom}px` : "auto";
    popup.style.bottom = below >= Math.min(280, above) ? "auto" : `${window.innerHeight - rect.top}px`;
  }
  const open = (): void => {
    if (opened) return; opened = true;
    if (!options.length) populate();
    if (search) { search.value = ""; filter(); }
    position();
    if (!opened) return;
    observer.observe(trigger);
    const form = trigger.closest("form");
    if (form) observer.observe(form);
    window.addEventListener("resize", position);
    document.addEventListener("scroll", onScroll, true);
    popup.showPopover(); position(); trigger.setAttribute("aria-expanded", "true");
    (options.find((option) => selected.has(option.value)) ?? options[0])?.focus();
  };
  function populate(): void {
    for (const option of field.options) {
      const children = [option.label, ...interactionOptionDescription(option.description)];
      const item = (field.menu
        ? MenuItem(adapter, { value: option.value, role: "menuitemradio" }, children)
        : Button(adapter, { value: option.value, role: "option", tabindex: "-1" }, children)) as HTMLButtonElement;
      item.addEventListener("click", () => {
        if (!field.multiple) selected.clear();
        if (field.multiple && selected.has(option.value)) selected.delete(option.value); else selected.add(option.value);
        refresh(); change(); if (!field.multiple) close();
      });
      options.push(item);
      list.append(item);
    }
    refresh();
  }
  popup.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); return; }
    if (event.key === "Tab") { close(false); return; }
    const visible = options.filter(item => !item.hidden);
    const index = visible.indexOf(document.activeElement as HTMLButtonElement);
    if (search && event.target === search) {
      if (event.key === "Enter") { event.preventDefault(); visible[0]?.click(); return; }
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    } else if (search && event.key.length === 1 && event.key !== " " && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      search.focus();
      search.value = event.key;
      filter();
      return;
    }
    if (!visible.length) return;
    const next = event.key === "ArrowDown" ? (index + 1) % visible.length : event.key === "ArrowUp" ? (index <= 0 ? visible.length - 1 : index - 1)
      : event.key === "Home" ? 0 : event.key === "End" ? visible.length - 1 : -1;
    if (next >= 0) { event.preventDefault(); visible[next]?.focus(); }
  });
  popup.addEventListener("focusout", (event) => {
    // Chromium can still report BODY in the microtask while a mouse press moves focus between options.
    if (event.relatedTarget instanceof Node && popup.contains(event.relatedTarget)) return;
    queueMicrotask(() => { if (!popup.contains(document.activeElement)) close(false); });
  });
  // Keep focus in the popup until click toggles it, otherwise focusout closes it first.
  trigger.addEventListener("mousedown", (event) => { if (opened && event.button === 0) event.preventDefault(); });
  trigger.addEventListener("click", () => opened ? close() : open());
  trigger.addEventListener("keydown", (event) => { if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); open(); } });
  element.append(trigger);
  if (!field.required || field.multiple) {
    const clear = IconButton(adapter, "close", "Clear " + field.label);
    clear.addEventListener("click", () => { selected.clear(); refresh(); change(); trigger.focus(); });
    element.append(clear);
  }
  element.append(popup);
  refresh();
  return { element, read: () => ({ type: "select", selected: [...selected] }), clearSecret: () => close(false) };
}
