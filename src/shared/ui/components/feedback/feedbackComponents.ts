import type { MotionValue } from "../../contracts/motionSpec.js";
import { motionAttributes } from "../../rendering/uiMotion.js";
import type { UiNode } from "../../contracts/uiView.js";
import { Button } from "../input/nativeControls.js";
import type { ComponentAttributes, UiRenderAdapter } from "../../rendering/renderAdapter.js";

/** Only the adapter supplies native attributes. A serialized node cannot override them. */
export function renderFeedback<E>({ element }: UiRenderAdapter<E>, node: Extract<UiNode, { type: "Badge" | "Empty" | "Loading" }>,
  attributes: ComponentAttributes = {}, emptyTag: "p" | "div" = "p"): E {
  if (node.type === "Loading") {
    // This can be the only visible content before the Webview receives CSS or icon fonts.
    return element("div", {
      "data-ui": "loading", role: "status", ...motionAttributes(node.type, node.motion),
      style: "display:flex;align-items:center;justify-content:center;gap:var(--dext-space-sm,8px);padding:var(--dext-space-xl,24px);color:var(--dext-ui-muted,var(--vscode-descriptionForeground,currentColor))",
      ...attributes
    }, [
      element("span", {
        "aria-hidden": "true",
        style: "flex:none;box-sizing:content-box;width:1em;height:1em;border:2px solid currentColor;border-right-color:transparent;border-radius:50%"
      }, []),
      node.label
    ]);
  }
  if (node.type === "Empty") return element(emptyTag, { "data-ui": "empty", ...attributes }, [node.text]);
  return element("span", {
    "data-ui": "badge", "data-status": node.status ?? false, ...motionAttributes(node.type, node.motion), "data-ui-tone": node.tone ?? false, ...attributes
  }, [node.text]);
}

export function Spinner<E>(
  { element }: UiRenderAdapter<E>, attributes: ComponentAttributes = {}, label?: string, tag = "i"
): E {
  return element(tag, {
    class: "codicon codicon-loading codicon-modifier-spin",
    ...(label === undefined ? { "aria-hidden": "true" } : { role: "status", "aria-label": label }),
    ...attributes
  }, []);
}

export function Alert<E>(adapter: UiRenderAdapter<E>, content: string | readonly (E | string)[], attributes: ComponentAttributes = {}, tag = "p"): E {
  return adapter.element(tag, { role: "alert", ...attributes }, typeof content === "string" ? [content] : content);
}

export function Progress<E>({ element }: UiRenderAdapter<E>, { label, value, max = 100, motion }: Extract<UiNode, { type: "Progress" }>): E {
  // Keep native semantics. The separate paint layer can stop even an indeterminate bar in History.
  return element("div", { "data-ui": "progress", ...motionAttributes("Progress", motion) }, [
    element("span", {}, [label, value === undefined ? "" : `  ${value} / ${max}`]),
    element("progress", { "aria-label": label, max: String(max), value: value === undefined ? false : String(value) }, []),
    element("span", { class: "progress-track", "aria-hidden": "true", style: value === undefined ? false : "--progress:" + value / max }, [])
  ]);
}

export function Toast<E>(adapter: UiRenderAdapter<E>, { text, tone = "info", motion, placement, durationMs }: Extract<UiNode, { type: "Toast" }>): E {
  return adapter.element("dext-ui-toast", { "data-floating": placement === "floating", "data-duration": durationMs === undefined ? false : String(durationMs),
    "data-ui-tone": tone, ...motionAttributes("Toast", motion) }, [
    adapter.element("span", { role: "status" }, [text]), Button(adapter, { "aria-label": "Dismiss" }, ["×"])
  ]);
}

export function Skeleton<E>({ element }: UiRenderAdapter<E>, label: string, lines = 3, motion?: MotionValue): E {
  return element("div", { "data-ui": "skeleton", ...motionAttributes("Skeleton", motion), "aria-label": label, role: "status" },
    Array.from({ length: lines }, () => element("span", { "aria-hidden": "true" }, [])));
}
