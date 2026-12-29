import { describe, expect, it } from "vitest";
import MarkdownIt from "markdown-it";
import { dextMarkdown } from "../src/shared/lib/markdown.js";
import { markdownCodeCopy } from "../src/shared/lib/markdownCopy.js";

describe("Markdown code copy", () => {
  it.each([
    ["streaming Markdown", "```", "markdown", false],
    ["finished Markdown", "```", "markdown", true],
    ["tilde fences", "~~~", "MD", true]
  ] as const)("keeps examples and later headings in one copyable block for %s", (_name, marker, language, finished) => {
    const markdown = dextMarkdown().use(markdownCodeCopy);
    const content = [
      "# Task", marker + "ts", "a < b", marker, "## Next", marker + "json", "{}", marker, "- item", ""
    ].join("\n");

    const ending = finished ? marker + "\n\n**After**" : "";
    const html = markdown.render(marker + language + "\n" + content + ending);

    expect(html.match(/class="markdown-code-block"/g)).toHaveLength(1);
    expect(html).toContain(`data-copy="${markdown.utils.escapeHtml(content)}"`);
    expect(html).toContain(`>${markdown.utils.escapeHtml(content)}</code></pre>`);
    if (finished) expect(html).toContain("<p><strong>After</strong></p>");
  });

  it("ends an unfinished Markdown example at the end of its list item", () => {
    const source = "- ```md\n  ```ts\n  value\n  ```\n  ## Inside\n\n## Outside";

    const html = dextMarkdown().render(source);

    expect(html).toContain('<code class="language-md">```ts\nvalue\n```\n## Inside\n');
    expect(html).toContain("</ul>\n<h2>Outside</h2>");
  });

  it.each([
    ["separate blocks", "```md\n# One\n```\n\n## Two\n\n```ts\nvalue\n```"],
    ["longer outer fence", "````markdown\n```ts\nvalue\n```\n````\n\nAfter"],
    ["another language", "```text\n```ts\nvalue\n```\n\nAfter"],
    ["indented code", "```md\n    ```ts\n```\n\nAfter"]
  ])("keeps normal Markdown boundaries for %s", (_name, source) => {
    expect(dextMarkdown().render(source)).toBe(new MarkdownIt().render(source));
  });

  it("copies individual fenced and indented blocks without surrounding prose", () => {
    const markdown = new MarkdownIt({ html: false }).use(markdownCodeCopy);
    const html = markdown.render("before\n\n```ts\nconst x = 1;\n```\n\nbetween\n\n    indented\n\nafter");
    expect(html).toContain('data-copy="const x = 1;\n"');
    expect(html).toContain('data-copy="indented\n"');
    expect(html.match(/title="Copy code" aria-label="Copy code"/g)).toHaveLength(2);
    expect(html).toContain('<pre><code class="language-ts">const x = 1;\n</code></pre>');
    expect(html).not.toContain('data-copy="before');
  });

  it("escapes copied content and language labels while retaining the original renderer", () => {
    const markdown = new MarkdownIt({ html: false, highlight: () => '<span class="tok-keyword">highlighted</span>' }).use(markdownCodeCopy);
    const content = '<script>"hello" & goodbye</script>\n';
    const html = markdown.render('```x"><img\n' + content + '```');
    expect(html).toContain(`data-copy="${markdown.utils.escapeHtml(content)}"`);
    expect(html).toContain('<span class="tok-keyword">highlighted</span>');
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
  });
});
