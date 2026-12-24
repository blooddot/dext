import type { UiNode } from "../../contracts/uiView.js";
import type { UiRenderAdapter } from "../../rendering/renderAdapter.js";

/** Keep a readable, escaped patch until the Webview upgrades the element. */
export function Diff<E>({ element }: UiRenderAdapter<E>, { label, patch, mode }: Extract<UiNode, { type: "Diff" }>): E {
  return element("dext-ui-diff", { "data-ui": "transcript", "data-mode": mode ?? "inline" }, [
    element("strong", {}, [label]), element("pre", { tabindex: "0" }, [patch])
  ]);
}
