import type { MotionValue } from "../../contracts/motionSpec.js";
import { motionAttributes } from "../../rendering/uiMotion.js";
import { tableTitles, tableRows, type UiNode, type UiTable } from "../../contracts/uiView.js";
import { Button } from "../input/nativeControls.js";
import { Disclosure, DisclosureTrigger } from "./disclosure.js";
import { dextMarkdown } from "../../../lib/markdown.js";
import { markdownCodeCopy } from "../../../lib/markdownCopy.js";
import type { Children, ComponentAttributes, MarkupAdapter, UiRenderAdapter } from "../../rendering/renderAdapter.js";

export function Text(text: string): string {
  return text;
}

const trustedMarkdown = dextMarkdown();
const copyableMarkdown = dextMarkdown().use(markdownCodeCopy);
const inertMarkdown = dextMarkdown();
// Strip destinations at render time, including URLs markdown-it normally
// rejects. The generated HTML never uses a link or image element.
inertMarkdown.validateLink = () => true;
inertMarkdown.renderer.rules.link_open = () => "";
inertMarkdown.renderer.rules.link_close = () => "";
inertMarkdown.renderer.rules.image = (tokens, index, options, env, renderer) =>
  inertMarkdown.utils.escapeHtml(renderer.renderInlineAsText(tokens[index]!.children ?? [], options, env));

export function Markdown<E>(
  { markup }: MarkupAdapter<E>, { source }: Extract<UiNode, { type: "Markdown" }>,
  { trustedLinks, copyCode = false, attributes = { class: "markdown-body" }, tag = "div" }: {
    trustedLinks: boolean; copyCode?: boolean; attributes?: ComponentAttributes; tag?: string;
  },
  children: Children<E> = []
): E {
  const renderer = trustedLinks ? (copyCode ? copyableMarkdown : trustedMarkdown) : inertMarkdown;
  return markup(tag, attributes, renderer.render(source), children);
}

export function inertMarkdownText(source: string): string {
  const visible = (token: ReturnType<typeof inertMarkdown.parse>[number]): string => {
    if (token.children) return token.children.map(visible).join("");
    if (token.type === "softbreak" || token.type === "hardbreak") return "\n";
    return ["text", "text_special", "code_inline", "fence", "code_block"].includes(token.type) ? token.content : "";
  };
  return inertMarkdown.parse(source, {}).map(visible).filter(Boolean).join("\n").trim();
}

export function Code<E>({ element }: UiRenderAdapter<E>, code: string, attributes: ComponentAttributes = {}): E {
  return element("code", attributes, [Text(code)]);
}

export function CodeBlock<E>(
  adapter: UiRenderAdapter<E>, code: Extract<UiNode, { type: "CodeBlock" }> | Children<E>,
  attributes: ComponentAttributes = {}, codeAttributes: ComponentAttributes = {}
): E {
  return adapter.element("pre", attributes, "code" in code ? [Code(adapter, code.code, codeAttributes)] : code);
}

export function DefinitionList<E>(
  { element }: UiRenderAdapter<E>, items: readonly { term: Children<E>; description: Children<E> }[],
  attributes: ComponentAttributes = {}
): E {
  return element("dl", attributes, items.map(({ term, description }) =>
    element("div", {}, [element("dt", {}, term), element("dd", {}, description)])));
}

export function Separator<E>({ element }: UiRenderAdapter<E>, attributes: ComponentAttributes = {}): E {
  return element("hr", attributes, []);
}

/** Live bindings supply only the visible rows. Trusted pages may highlight individual cell values. */
export function Table<E>({ element }: UiRenderAdapter<E>, table: UiTable,
  options: { live?: boolean; cell?: (value: string, row: number, column: number) => Children<E> } = {}): E {
  const { label } = table;
  const columns = tableTitles(table);
  const rows = options.live ? [] : tableRows(table);
  return element("div", { "data-ui": "table", tabindex: "0", role: "region", "aria-label": label }, [
    element("table", {}, [
      element("caption", {}, [label]),
      element("thead", {}, [element("tr", {}, columns.map(column => element("th", { scope: "col" }, [column])))]),
      element("tbody", {}, rows.map((row, index) => element("tr", {}, row.map((cell, column) =>
        element("td", {}, options.cell?.(String(cell), index, column) ?? [String(cell)])))))
    ])
  ]);
}

export function Tooltip<E>({ element }: UiRenderAdapter<E>, label: string | E, text: string, motion?: MotionValue): E {
  return element("dext-ui-tooltip", { ...motionAttributes("Tooltip", motion), tabindex: "0", "aria-description": text }, [
    label, element("span", { role: "tooltip", popover: "manual", "aria-hidden": "true" }, [text])
  ]);
}

export function List<E>({ element }: UiRenderAdapter<E>, children: E[], ordered = false): E {
  return element(ordered ? "ol" : "ul", { "data-ui": "list" }, children.map(child => element("li", {}, [child])));
}

export function Tree<E>(adapter: UiRenderAdapter<E>, title: string, children: Children<E>, open = false, motion?: MotionValue): E {
  return Disclosure(adapter, DisclosureTrigger(adapter, [title]), [
    adapter.element("div", { "data-ui": "branches" }, children)
  ], { "data-ui": "disclosure", ...motionAttributes("Tree", motion), open });
}

export function FileTree<E>(adapter: UiRenderAdapter<E>, label: string, paths: string[], selectable = false, motion?: MotionValue): E {
  type Folder = Map<string, Folder>;
  const root: Folder = new Map();
  const files = new Map<Folder, string>();
  for (const path of paths) {
    let folder = root;
    for (const name of path.split(/[\\/]/)) {
      const next: Folder = folder.get(name) ?? new Map<string, Folder>();
      folder.set(name, next);
      folder = next;
    }
    files.set(folder, path);
  }
  const entries = (folder: Folder): E[] => [...folder].map(([name, nested]) => nested.size
    ? Tree(adapter, name, entries(nested), true, motion)
    : selectable ? Button(adapter, { "data-file": files.get(nested)!, "aria-pressed": "false" }, [name])
    : adapter.element("span", { "data-ui": "file" }, [name]));
  return Tree(adapter, label, entries(root), true, motion);
}

export function KeyValue<E>({ element }: UiRenderAdapter<E>, { label, value, variant, motion }: Extract<UiNode, { type: "KeyValue" }>): E {
  return element("dl", { "data-ui": "key-value", ...motionAttributes("KeyValue", motion), "data-metric": variant === "metric" }, [
    element("dt", {}, [label]), element("dd", {}, [String(value)])
  ]);
}
