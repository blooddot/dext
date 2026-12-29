import type { UiNode } from "../../contracts/uiView.js";
import type { Children, UiRenderAdapter } from "../../rendering/renderAdapter.js";
import { terminalSegments } from "./terminalText.js";

/** Render one complete output or the changed tail of a streaming terminal. */
export function renderTerminalText<E>(adapter: UiRenderAdapter<E>, text: string): Children<E> {
  return terminalSegments(text).map(segment => {
    if (!segment.classes.length && segment.color === undefined) return segment.text;
    return adapter.element("span", {
      class: segment.classes.join(" "), style: segment.color === undefined ? false : "color:" + segment.color
    }, [segment.text]);
  });
}

/** An enclosing disclosure supplies its own caption and can populate the code lazily. */
export function TerminalOutput<E>(
  adapter: UiRenderAdapter<E>, { label, text }: Extract<UiNode, { type: "TerminalOutput" }>,
  embedded?: { class: string; content?: Children<E> | undefined }
): { body: E; code: E } {
  const code = adapter.element("code", {}, embedded?.content ?? renderTerminalText(adapter, text));
  if (embedded) return { body: adapter.element("pre", { class: embedded.class }, [code]), code };
  const body = adapter.element("figure", { "data-ui": "transcript" }, [
    adapter.element("figcaption", {}, [label]), adapter.element("pre", { tabindex: "0" }, [code])
  ]);
  return { body, code };
}
