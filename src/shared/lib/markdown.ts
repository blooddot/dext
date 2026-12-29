import MarkdownIt from "markdown-it";

/** Agents sometimes reuse the outer Markdown fence for a tagged example.
 * Keep its closing line literal, including while the outer block is streaming. */
function nestedMarkdownFence(state: MarkdownIt.StateBlock, start: number, end: number): boolean {
  const lineText = (line: number) => state.src.slice(state.bMarks[line]! + state.tShift[line]!, state.eMarks[line]);
  const opening = /^(`{3,}|~{3,})[ \t]*(markdown|md)[ \t]*$/i.exec(lineText(start));
  if (!opening) return false;

  const marker = opening[1]!;
  let inExample = false;
  let hasExample = false;
  let line = start + 1;
  let closed = false;
  for (; line < end; line++) {
    const indent = state.sCount[line]! - state.blkIndent;
    if (indent < 0 && !state.isEmpty(line)) break;
    if (indent >= 4) continue;
    const fence = /^(`{3,}|~{3,})[ \t]*([\w.+#-]+)?$/.exec(lineText(line).trimEnd());
    if (!fence?.[1]?.startsWith(marker)) continue;
    if (fence[2]) {
      if (fence[1] === marker) inExample = true;
      continue;
    }
    if (!inExample) {
      closed = true;
      break;
    }
    inExample = false;
    hasExample = true;
  }
  if (!hasExample) return false;

  state.line = closed ? line + 1 : line;
  const token = state.push("fence", "code", 0);
  token.info = opening[2]!;
  token.content = state.getLines(start + 1, line, state.sCount[start]!, true);
  token.markup = marker;
  token.map = [start, state.line];
  return true;
}

/** The one renderer for agent output: the live conversation, restored History,
 * todo rows and interaction cards must show the same text the same way.
 * markdown-it rejects `file:` destinations by default. Keep them as links so
 * the host can handle them when the user clicks. */
export function dextMarkdown(): MarkdownIt {
  const markdown = new MarkdownIt({ html: false, breaks: true, linkify: true });
  markdown.block.ruler.before("fence", "nested_markdown_fence", nestedMarkdownFence);
  const validate = markdown.validateLink.bind(markdown);
  markdown.validateLink = (url: string): boolean => /^file:/i.test(url.trim()) || validate(url);
  const renderImage = markdown.renderer.rules.image!;
  markdown.renderer.rules.image = (tokens, index, options, env, renderer) => {
    const token = tokens[index]!;
    const source = token.attrGet("src") ?? "";
    if (/^(?:https?:|data:|blob:)/i.test(source)) return renderImage(tokens, index, options, env, renderer);
    // Local paths must never become a Webview src, even briefly during parsing.
    const alt = renderer.renderInlineAsText(token.children ?? [], options, env) || "Open image";
    return `<dext-local-image data-source="${markdown.utils.escapeHtml(source)}">${markdown.utils.escapeHtml(alt)}</dext-local-image>`;
  };
  return markdown;
}
