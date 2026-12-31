import type { MotionValue } from "../../contracts/motionSpec.js";
import { motionAttributes } from "../../rendering/uiMotion.js";
import type { UiTab } from "../../contracts/uiView.js";
import { TraceIcon } from "../content/traceComponents.js";
import { Button } from "../input/nativeControls.js";
import type { Children, ComponentAttributes, UiRenderAdapter } from "../../rendering/renderAdapter.js";

export function Navigation<E>(
  { element }: UiRenderAdapter<E>, label: string, attributes: ComponentAttributes, children: Children<E>
): E {
  return element("nav", { "aria-label": label, ...attributes }, children);
}

export function TabList<E>(
  { element }: UiRenderAdapter<E>, label: string, attributes: ComponentAttributes, children: Children<E> = [], tag = "div"
): E {
  return element(tag, { role: "tablist", "aria-label": label, ...attributes }, children);
}

export function Tab<E>(
  adapter: UiRenderAdapter<E>, selected: boolean, attributes: ComponentAttributes, children: Children<E>
): E {
  return Button(adapter, { role: "tab", "aria-selected": String(selected), ...attributes }, children);
}

export function renderTab<E>(adapter: UiRenderAdapter<E>, node: Pick<UiTab, "title">, selected: boolean,
  attributes: ComponentAttributes): E {
  return Tab(adapter, selected, attributes, [node.title]);
}

export function Menu<E>(
  { element }: UiRenderAdapter<E>, label: string, attributes: ComponentAttributes, children: Children<E> = []
): E {
  return element("div", { role: "menu", "aria-label": label, hidden: true, ...attributes }, children);
}

export function MenuTrigger<E>(
  adapter: UiRenderAdapter<E>, menuId: string, attributes: ComponentAttributes, children: Children<E>
): E {
  return Button(adapter, { "aria-haspopup": "menu", "aria-expanded": "false", "aria-controls": menuId, ...attributes }, children);
}

export function MenuItem<E>(adapter: UiRenderAdapter<E>, attributes: ComponentAttributes, children: Children<E>): E {
  return Button(adapter, { role: "menuitem", tabindex: "-1", ...attributes }, children);
}

/** IDs are assigned on connection so independently rendered History fragments can coexist. */
export function Tabs<E>(adapter: UiRenderAdapter<E>, label: string, tabs: { title: string; children: Children<E> }[], selected = 0, motion?: MotionValue): E {
  return adapter.element("dext-ui-tabs", { ...motionAttributes("Tabs", motion) }, [
    TabList(adapter, label, {}, tabs.map((tab, index) =>
      renderTab(adapter, tab, index === selected, { tabindex: index === selected ? "0" : "-1" }))),
    ...tabs.map((tab, index) => adapter.element("div", {
      role: "tabpanel", tabindex: "0", hidden: index !== selected
    }, tab.children))
  ]);
}

export function Pagination<E>(adapter: UiRenderAdapter<E>, children: E[], label: string, pageSize = 10, current = 1, total?: number, motion?: MotionValue): E {
  const { element } = adapter;
  const pages: E[] = [];
  if (total !== undefined) {
    pages.push(element("div", { "data-ui-page": true }, children));
  } else for (let i = 0; i < children.length; i += pageSize) {
    pages.push(element("div", { "data-ui-page": true, hidden: pages.length + 1 !== current }, children.slice(i, i + pageSize)));
  }
  const pageCount = total === undefined ? pages.length : Math.ceil(total / pageSize);
  const navigation = Navigation(adapter, label, { hidden: pageCount <= 1 }, [
    Button(adapter, { "aria-label": "Previous page", disabled: current === 1 }, ["‹"]),
    element("span", { "aria-live": "polite" }, [`${current} / ${pageCount}`]),
    Button(adapter, { "aria-label": "Next page", disabled: current >= pageCount }, ["›"])
  ]);
  return element("dext-ui-pages", { ...motionAttributes("Pagination", motion), role: "group", "aria-label": label,
    ...(total !== undefined && { "data-page-count": String(pageCount), "data-page-current": String(current) }) }, [...pages, navigation]);
}

export function Overlay<E>(adapter: UiRenderAdapter<E>, children: Children<E>, label: string, drawer: boolean, motion?: MotionValue): E {
  const { element } = adapter;
  return element("dext-ui-overlay", { "data-drawer": drawer, ...motionAttributes(drawer ? "Drawer" : "Popover", motion) }, [
    Button(adapter, { "aria-expanded": "false", "aria-haspopup": "dialog" }, [label]),
    element("div", { role: "dialog", "aria-label": label, popover: "auto" }, [
      element("header", {}, [(motion === "drag" || typeof motion === "object" && motion.drag) ? element("span", { "data-drag-handle": true }, [label]) : label, Button(adapter, { "aria-label": "Close", title: "Close" }, [TraceIcon(adapter, "close")])]), ...children
    ])
  ]);
}
