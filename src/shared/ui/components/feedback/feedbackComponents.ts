import type { UiNode } from "../../contracts/uiView.js";
import { Button } from "../input/nativeControls.js";
import type { ComponentAttributes, UiRenderAdapter } from "../../rendering/renderAdapter.js";

/** Only the adapter supplies native attributes. A serialized node cannot override them. */
export function renderFeedback<E>({ element }: UiRenderAdapter<E>, node: Extract<UiNode, { type: "Badge" | "Empty" | "Loading" }>,
  attributes: ComponentAttributes = {}, emptyTag: "p" | "div" = "p"): E {
  if (node.type === "Loading") {
    // This can be the only visible content before the Webview receives CSS or icon fonts.
    return element("div", {
      "data-ui": "loading", role: "status",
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
    "data-ui": "badge", "data-status": node.status ?? false, "data-ui-tone": node.tone ?? false, ...attributes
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

export function Progress<E>({ element }: UiRenderAdapter<E>, label: string, value?: number, max = 100): E {
  return element("div", { "data-ui": "progress" }, [
    element("span", {}, [label, value === undefined ? "" : `  ${value} / ${max}`]),
    element("progress", { "aria-label": label, max: String(max), value: value === undefined ? false : String(value) }, [])
  ]);
}

export function Toast<E>(adapter: UiRenderAdapter<E>, text: string, tone = "info"): E {
  return adapter.element("dext-ui-toast", { "data-ui-tone": tone }, [
    adapter.element("span", { role: "status" }, [text]), Button(adapter, { "aria-label": "Dismiss" }, ["×"])
  ]);
}

export function Skeleton<E>({ element }: UiRenderAdapter<E>, label: string, lines = 3): E {
  return element("div", { "data-ui": "skeleton", "aria-label": label, role: "status" },
    Array.from({ length: lines }, () => element("span", { "aria-hidden": "true" }, [])));
}
