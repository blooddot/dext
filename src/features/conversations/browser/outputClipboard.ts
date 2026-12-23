import { dextMarkdown } from "../../../shared/lib/markdown.js";

function clipboardMarkdown() {
  const markdown = dextMarkdown();
  const rules = markdown.renderer.rules;
  // Only portable links should remain clickable outside the Webview.
  rules.link_open = (tokens, index, options, _env, renderer) => {
    const href = tokens[index]!.attrGet("href") ?? "";
    return /^(?:https?:\/\/|mailto:)/i.test(href) ? renderer.renderToken(tokens, index, options) : "<a>";
  };
  rules.image = (tokens, index, options, env, renderer) => {
    const token = tokens[index]!;
    const alt = renderer.renderInlineAsText(token.children ?? [], options, env);
    return markdown.utils.escapeHtml(alt || "Image");
  };
  // Pasted fragments have no access to the Webview's stylesheet.
  rules.table_open = () => '<table style="border-collapse:collapse" border="1" cellpadding="5">\n';
  for (const tag of ["th_open", "td_open"]) {
    rules[tag] = (tokens, index, options, _env, renderer) => {
      const cell = tokens[index]!;
      cell.attrSet("style", "border:1px solid #aaa;padding:4px 8px;" + (cell.attrGet("style") ?? ""));
      return renderer.renderToken(tokens, index, options);
    };
  }
  return markdown;
}

let renderer: ReturnType<typeof clipboardMarkdown> | undefined;

/** Render the source without Webview controls, highlighting or local image URLs. */
export function outputClipboardHtml(text: string): string {
  const markdown = renderer ??= clipboardMarkdown();
  const first = text.trimStart()[0];
  if (first === "[" || first === "{") {
    try {
      JSON.parse(text);
      return `<pre><code>${markdown.utils.escapeHtml(text)}</code></pre>`;
    } catch {
      // Markdown links and ordinary prose can also start with a bracket.
    }
  }
  return markdown.render(text);
}

/** A single write keeps both formats together. The caller owns the host fallback. */
export async function writeOutputClipboard(text: string): Promise<boolean> {
  try {
    if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") return false;
    const item = new ClipboardItem({
      "text/plain": new Blob([text], { type: "text/plain" }),
      "text/html": new Blob([outputClipboardHtml(text)], { type: "text/html" })
    });
    await navigator.clipboard.write([item]);
    return true;
  } catch {
    return false;
  }
}
