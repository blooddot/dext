import { monaco } from "./monacoEnvironment.js";
import { ensureMonacoTheme } from "./monacoTheme.js";
import { codeLanguageId } from "../shared/lib/codeLanguage.js";

interface HighlightedSource {
  source: string;
  language: string;
  chips: Map<string, ChildNode>;
  firstNode: ChildNode | null;
  revision: number;
}
const sources = new WeakMap<HTMLElement, HighlightedSource>();
let revision = 0;

/** Monaco assigns new mtk color numbers when the theme changes. Repaint from
 * the literal source so line breaks, tabs and interactive chips survive. */
export function refreshSourceColors(root: ParentNode): void {
  for (const element of root.querySelectorAll<HTMLElement>("[data-dext-highlight]")) {
    const entry = sources.get(element);
    if (entry && entry.revision !== revision && entry.firstNode === element.firstChild) paint(element, entry);
  }
}

document.addEventListener("dext-code-theme-change", () => {
  revision++;
  refreshSourceColors(document);
});

/**
 * Paints code in the conversation with the composer's own tokenizer and theme.
 *
 * Colorize the whole input so strings and comments keep their state across reference
 * chips. Like the composer, temporarily project chips to private characters, then put
 * the original elements (including their click handlers) back into the colored text.
 *
 * The work is asynchronous and best-effort — the element keeps its plain text until the
 * colors arrive, so a failure is a cosmetic loss, never a missing line of source.
 */
export function colorizeSource(element: HTMLElement, language = "typescript"): void {
  ensureMonacoTheme();
  const previous = sources.get(element);
  if (previous && element.firstChild === previous.firstNode && previous.language === language
    && element.firstChild instanceof HTMLElement) {
    if (previous.revision !== revision) paint(element, previous);
    return;
  }
  const nodes = [...element.childNodes];
  const original = element.textContent ?? "";
  const chips = new Map<string, ChildNode>();
  let next = 0xe100;
  let source = "";
  for (const node of nodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      source += node.textContent;
    } else {
      while (next <= 0xf8ff && original.includes(String.fromCharCode(next))) next++;
      if (next > 0xf8ff) return;
      const marker = String.fromCharCode(next++);
      chips.set(marker, node);
      source += marker;
    }
  }
  if (!source.trim()) return;
  const entry = { language, source, chips, firstNode: element.firstChild, revision };
  sources.set(element, entry);
  element.dataset.dextHighlight = "";
  paint(element, entry);
}

function paint(element: HTMLElement, entry: HighlightedSource): void {
  const { source, language, chips } = entry;
  const nodes = [...element.childNodes];
  const original = element.textContent;
  const started = revision;
  entry.revision = started;
  void monaco.editor.colorize(source, language, {}).then(html => {
    if (sources.get(element) !== entry || entry.revision !== started) return;
    // Do not overwrite content replaced while the tokenizer was loading.
    if (element.childNodes.length !== nodes.length || nodes.some((node, index) => element.childNodes[index] !== node)
      || element.textContent !== original) return;
    if (revision !== started) {
      paint(element, entry);
      return;
    }
    const holder = document.createElement("span");
    holder.innerHTML = html;
    const walker = document.createTreeWalker(holder, NodeFilter.SHOW_TEXT);
    const replacements: { node: Text; parts: (string | ChildNode)[] }[] = [];
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      const parts = node.data.split(/([\ue100-\uf8ff])/).map(part => chips.get(part) ?? part);
      if (parts.some(part => typeof part !== "string")) replacements.push({ node, parts });
    }
    for (const { node, parts } of replacements) node.replaceWith(...parts);
    // Monaco emits a final <br> even when the source has no trailing newline.
    if (holder.lastChild?.nodeName === "BR") holder.lastChild.remove();
    element.replaceChildren(...holder.childNodes);
    entry.firstNode = element.firstChild;
  }).catch(() => undefined);
}

/** Fenced code keeps its language in markdown-it's `language-<tag>` class, which is
 * all the colorizer needs; an uncoloured tag leaves the block as plain text. */
export function colorizeCodeBlocks(root: HTMLElement): void {
  for (const code of root.querySelectorAll<HTMLElement>("pre > code[class*='language-']")) {
    const language = codeLanguageId(code.className.match(/language-(\S+)/)?.[1] ?? "");
    if (language) colorizeSource(code, language);
  }
}
