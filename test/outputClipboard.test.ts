import { afterEach, describe, expect, it, vi } from "vitest";
import { outputClipboardHtml, writeOutputClipboard } from "../src/features/conversations/browser/outputClipboard.js";

describe("Output clipboard HTML", () => {
  it("keeps table alignment, empty cells, inline code and repeated rows in source order", () => {
    const text = [
      "| 日期 | 提交 | 作者 | 内容 |",
      "|---|---:|---|---|",
      "| 02-07 | `89a7a6ff56b` | guohong | 已实现 |",
      "| 02-18 | `66fc6b387c1` | | 提取 `CompareGear` |"
    ].join("\n");

    const html = outputClipboardHtml(text);

    expect(html).toContain('<table style="border-collapse:collapse"');
    expect(html).toMatch(/<td style="[^"]*text-align:right[^"]*"><code>89a7a6ff56b<\/code><\/td>/);
    expect([...html.matchAll(/<td [^>]+>(.*?)<\/td>/g)].map(match => match[1])).toEqual([
      "02-07", "<code>89a7a6ff56b</code>", "guohong", "已实现",
      "02-18", "<code>66fc6b387c1</code>", "", "提取 <code>CompareGear</code>"
    ]);
  });

  it("keeps link labels and code, without activating local links, raw HTML or images", () => {
    const html = outputClipboardHtml([
      "[缺陷](https://example.org/1) [文件](file:///C:/test.ts) [命令](command:open)",
      "![Preview](./local.png) ![](https://example.org/pixel) <script>alert(1)</script>",
      "", "```ts", "a < b && b > c", "```"
    ].join("\n"));

    expect(html).toContain('<a href="https://example.org/1">缺陷</a>');
    expect(html).toContain("文件");
    expect(html).toContain("命令");
    expect(html).toContain("Preview");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain('<pre><code class="language-ts">a &lt; b &amp;&amp; b &gt; c\n</code></pre>');
    expect(html).not.toMatch(/file:|command:|<img|<script|<button|local\.png|pixel/);
  });

  it.each(['{"value":"**literal**"}', '  [1,  2, 3]\r\n'])("keeps JSON literal in HTML for %s", text => {
    expect(outputClipboardHtml(text)).toBe(`<pre><code>${text.replaceAll('"', "&quot;")}</code></pre>`);
  });
});

describe("Output clipboard write", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("writes Markdown and HTML together, preserving the original line endings", async () => {
    const text = "**结果**\r\n\r\n结束";
    const write = vi.fn<(items: Record<string, Blob>[]) => Promise<void>>().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { write } });
    vi.stubGlobal("ClipboardItem", Object);

    expect(await writeOutputClipboard(text)).toBe(true);
    expect(write).toHaveBeenCalledTimes(1);
    const [items] = write.mock.calls[0]!;
    expect(items).toHaveLength(1);
    expect(await items[0]!["text/plain"]!.text()).toBe(text);
    expect(await items[0]!["text/html"]!.text()).toContain("<strong>结果</strong>");
  });

  it.each(["missing clipboard", "missing ClipboardItem", "permission denied"])("requests host fallback on %s", async failure => {
    const write = vi.fn().mockRejectedValue(new DOMException("Denied", "NotAllowedError"));
    vi.stubGlobal("navigator", failure === "missing clipboard" ? {} : { clipboard: { write } });
    vi.stubGlobal("ClipboardItem", failure === "missing ClipboardItem" ? undefined : Object);

    expect(await writeOutputClipboard("answer")).toBe(false);
    expect(write).toHaveBeenCalledTimes(failure === "permission denied" ? 1 : 0);
  });
});
