import type { ButtonPurpose } from "../contracts/motionSpec.js";
import { motionAttributes } from "../rendering/uiMotion.js";
import type { UiActionMenu, UiButton, UiControl } from "../contracts/uiComposition.js";
import type { ComponentAttributes, UiRenderAdapter, Children } from "../rendering/renderAdapter.js";
import { Disclosure, DisclosureTrigger } from "./content/disclosure.js";
import { TraceIcon } from "./content/traceComponents.js";
import { Button } from "./input/nativeControls.js";
import { Input, Textarea } from "./input/formComponents.js";
import { Toolbar } from "./layout/layoutComponents.js";
import { Overlay } from "./navigation/navigationComponents.js";

/** Native attributes and custom markup come only from the trusted page adapter. */
export function renderUiButton<E>(adapter: UiRenderAdapter<E>, node: UiButton, attributes: ComponentAttributes = {},
  content?: Children<E>, purpose?: ButtonPurpose): E {
  const icon = node.loading ? "loading" : node.icon;
  purpose ??= "aria-pressed" in attributes ? "selection" : "aria-current" in attributes ? "navigation" :
    "aria-expanded" in attributes ? "disclosure" : undefined;
  return Button(adapter, {
    ...motionAttributes("Button", node.motion, undefined, { ...node, ...(purpose && { purpose }) }), "aria-label": node.iconOnly ? node.label : false, "data-variant": node.variant ?? false,
    title: node.description ?? (node.iconOnly ? node.label : false),
    disabled: !!(node.loading || node.disabled), "aria-busy": node.loading ? "true" : false, ...attributes
  }, content ?? [...(icon ? [TraceIcon(adapter, icon, node.loading ? { class: "codicon codicon-loading codicon-modifier-spin" } : {})] : []),
    ...(node.iconOnly ? [] : [node.label])]);
}

export function renderToolbar<E, T extends unknown[]>(adapter: UiRenderAdapter<E>, node: { type: "Toolbar"; label: string; children: T },
  attributes: ComponentAttributes, render: (child: T[number]) => E, tag: "div" | "span" | "header" = "div", leading: E[] = [],
  group?: ComponentAttributes): E {
  const controls = node.children.map(render);
  return Toolbar(adapter, node.label, attributes, [...leading, ...(group ? [adapter.element("div", group, controls)] : controls)], tag);
}

export function renderSlider<E>(adapter: UiRenderAdapter<E>,
  node: Pick<Extract<UiControl, { type: "Slider" }>, "label" | "min" | "max" | "step" | "defaultValue" | "disabled">,
  attributes: ComponentAttributes = {}): E {
  const min = node.min ?? 0;
  return Input(adapter, { type: "range", "aria-label": node.label, min: String(min), max: String(node.max ?? 100),
    step: String(node.step ?? 1), value: String(node.defaultValue ?? min), disabled: !!node.disabled, ...attributes });
}

export function renderTextControl<E>(adapter: UiRenderAdapter<E>,
  node: Pick<Extract<UiControl, { type: "SearchInput" | "Textarea" | "Input" }>,
    "type" | "label" | "placeholder" | "disabled" | "defaultValue">, attributes: ComponentAttributes = {}): E {
  const props = { placeholder: node.placeholder ?? false, "aria-label": node.label, disabled: !!node.disabled, ...attributes };
  if (node.type === "Textarea") return Textarea(adapter, props, node.defaultValue);
  return Input(adapter, { type: node.type === "SearchInput" ? "search" : "text", ...props, value: node.defaultValue ?? false });
}

/** A standalone action is a toggle button. A menu supplies its own radio/checkbox semantics. */
export function renderMenuAction<E>(adapter: UiRenderAdapter<E>, item: UiActionMenu["items"][number],
  attributes: ComponentAttributes = {}, checkFirst = false): E {
  const inMenu = attributes.role === "menuitemradio" || attributes.role === "menuitemcheckbox";
  const state = item.checked === undefined ? {} : { [inMenu ? "aria-checked" : "aria-pressed"]: String(item.checked) };
  const check = item.checked === undefined ? [] : [TraceIcon(adapter, item.checked === "mixed" ? "circle-filled" : item.checked ? "check" : "blank")];
  const hint = item.description ? [adapter.element("small", { class: "menu-action-description" }, [item.description])] : [];
  const title = adapter.element("span", {}, [item.label, ...hint]);
  return Button(adapter, { ...state, disabled: !!item.disabled, ...attributes }, [
    ...(item.icon ? [TraceIcon(adapter, item.icon)] : []), ...(checkFirst ? [...check, title] : [title, ...check])
  ]);
}

export function renderActionMenu<E>(adapter: UiRenderAdapter<E>, node: UiActionMenu,
  attributes?: (action: string) => ComponentAttributes): E {
  const groups = new Map<string, Map<string, E[]>>();
  for (const item of node.items) {
    const group = groups.get(item.group ?? "") ?? new Map<string, E[]>();
    const buttons = group.get(item.submenu ?? "") ?? [];
    buttons.push(renderMenuAction(adapter, item, { "data-menu-action": item.action, ...attributes?.(item.action) }));
    group.set(item.submenu ?? "", buttons);
    groups.set(item.group ?? "", group);
  }
  const entries: E[] = [];
  for (const [label, group] of groups) {
    if (label) entries.push(adapter.element("strong", {}, [label]));
    for (const [title, buttons] of group) {
      if (title) entries.push(Disclosure(adapter, DisclosureTrigger(adapter, [title]), buttons, { "data-ui": "disclosure" }));
      else entries.push(...buttons);
    }
  }
  return Overlay(adapter, entries, node.label, false, node.motion);
}
