import MarkdownIt from "markdown-it";

/** The one renderer for agent output: the live conversation, restored History,
 * todo rows and interaction cards must show the same text the same way.
 * markdown-it rejects `file:` destinations by default. Keep them as links so
 * the host can handle them when the user clicks. */
export function dextMarkdown(): MarkdownIt {
  const markdown = new MarkdownIt({ html: false, breaks: true, linkify: true });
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
