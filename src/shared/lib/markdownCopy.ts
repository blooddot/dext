import { htmlUiAdapter } from "../ui/rendering/htmlUiAdapter.js";
import { Toolbar } from "../ui/components/layout/layoutComponents.js";
import { Button } from "../ui/components/input/nativeControls.js";
import type MarkdownIt from "markdown-it";

/** Keep copy controls outside pre so they stay put when long code lines scroll. */
export function markdownCodeCopy(markdown: MarkdownIt): void {
  for (const rule of ["fence", "code_block"] as const) {
    const render = markdown.renderer.rules[rule];
    if (!render) continue;
    markdown.renderer.rules[rule] = (tokens, index, options, env, renderer) => {
      const token = tokens[index]!;
      const language = token.info.trim().split(/\s+/, 1)[0] || "text";
      const copy = Button(htmlUiAdapter, {
        class: "markdown-code-copy codicon codicon-copy", "data-copy": token.content, title: "Copy code", "aria-label": "Copy code"
      });
      const toolbar = Toolbar(htmlUiAdapter, "Code actions", { class: "markdown-code-toolbar" }, [
        htmlUiAdapter.element("span", {}, [language]), copy
      ]);
      return htmlUiAdapter.element("div", { class: "markdown-code-block" }, [
        toolbar, { html: render(tokens, index, options, env, renderer) }
      ]).html;
    };
  }
}
