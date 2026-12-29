import { UI_VIEW_LAYOUT_DEFAULTS, type UiGroupProps } from "../../contracts/uiView.js";
import type { Children, ComponentAttributes, UiRenderAdapter } from "../../rendering/renderAdapter.js";

export function Flex<E>(
  { element }: UiRenderAdapter<E>, children: Children<E>,
  { direction = "row", align = "stretch", justify = "start", gap = "md", wrap = false }: UiGroupProps<"Flex"> = {}
): E {
  const style = [`flex-direction:${direction}`, `align-items:${align}`, `justify-content:${justify}`,
    `flex-wrap:${wrap ? "wrap" : "nowrap"}`];
  if (typeof gap === "number") style.push(`gap:${gap}px`);
  return element("div", { "data-ui": "flex", "data-gap": typeof gap === "string" && gap, style: style.join(";") }, children);
}

export function FlexItem<E>(
  { element }: UiRenderAdapter<E>, children: Children<E>,
  { grow = 0, shrink = 1, basis = "auto", alignSelf }: UiGroupProps<"FlexItem"> = {}
): E {
  const size = typeof basis === "number" ? basis + "px" : basis;
  const style = `flex:${grow} ${shrink} ${size}` + (alignSelf ? `;align-self:${alignSelf}` : "");
  return element("div", { "data-ui": "flex-item", style }, children);
}

function choreography(motion: UiGroupProps<"Stack">["motion"]): ComponentAttributes {
  return motion ? { "data-enter": motion.enter, "data-order": motion.order ?? "stagger", "data-from": motion.from ?? "first" } : {};
}

export function Stack<E>(
  { element }: UiRenderAdapter<E>, children: Children<E>,
  { gap = UI_VIEW_LAYOUT_DEFAULTS.Stack.gap, motion, attributes = {}, tag = "div" }: UiGroupProps<"Stack"> & {
    attributes?: ComponentAttributes; tag?: "div" | "section";
  } = {}
): E {
  return element(motion ? "dext-ui-motion" : tag, { "data-ui": "stack", "data-gap": gap, ...choreography(motion), ...attributes }, children);
}

export function Inline<E>(
  { element }: UiRenderAdapter<E>, children: Children<E>,
  { gap = UI_VIEW_LAYOUT_DEFAULTS.Inline.gap, wrap = UI_VIEW_LAYOUT_DEFAULTS.Inline.wrap, attributes = {} }: UiGroupProps<"Inline"> & {
    attributes?: ComponentAttributes;
  } = {}
): E {
  return element("div", { "data-ui": "inline", "data-gap": gap, "data-wrap": String(wrap), ...attributes }, children);
}

export function Section<E>(
  { element }: UiRenderAdapter<E>, children: Children<E>,
  { title, description, level = 3, attributes = {}, headingAttributes = {} }: UiGroupProps<"Section"> & {
    level?: 2 | 3 | 4 | 5 | 6;
    attributes?: ComponentAttributes; headingAttributes?: ComponentAttributes;
  }
): E {
  const heading = element(`h${level}`, headingAttributes, [title]);
  const introductory = description ? [element("p", { "data-ui": "section-description" }, [description])] : [];
  return element("section", { "data-ui": "section", ...attributes }, [heading, ...introductory, ...children]);
}

export function Toolbar<E>(
  { element }: UiRenderAdapter<E>, label: string, attributes: ComponentAttributes, children: Children<E>, tag: "div" | "header" | "span" = "div"
): E {
  return element(tag, { role: "group", "aria-label": label, ...attributes }, children);
}

export function Grid<E>(
  { element }: UiRenderAdapter<E>, children: Children<E>,
  { columns, minColumnWidth = 180, gap = "md", motion }: UiGroupProps<"Grid">
): E {
  const tracks = columns ? `repeat(${columns}, minmax(0, 1fr))` : `repeat(auto-fit, minmax(min(100%, ${minColumnWidth}px), 1fr))`;
  return element(motion ? "dext-ui-motion" : "div", { ...choreography(motion), "data-ui": "grid", "data-gap": gap, style: "grid-template-columns:" + tracks }, children);
}

export function Box<E>(
  adapter: UiRenderAdapter<E>, children: Children<E>,
  { padding = "md", gap, border }: UiGroupProps<"Box">
): E {
  return Stack(adapter, children, { gap, attributes: { "data-padding": padding, "data-border": !!border } });
}

export function ScrollArea<E>(adapter: UiRenderAdapter<E>, children: Children<E>, label: string, maxHeight = 240): E {
  return Stack(adapter, children, { attributes: {
    "data-scroll-area": true, "aria-label": label, role: "region", tabindex: "0", style: `--dext-scroll-max-height:${maxHeight}px`
  } });
}
