import { describe, expect, it } from "vitest";
import { outputExternalLink, outputLinkReference } from "../src/features/workspace/domain/outputLink.js";
import { dextMarkdown } from "../src/shared/lib/markdown.js";

describe("output Markdown links", () => {
  it.each([
    ["C:/github/blooddot/dext/.tmp-tb/steer-preview.png", "C:/github/blooddot/dext/.tmp-tb/steer-preview.png"],
    ["C:\\work\\preview 1.png", "C:\\work\\preview 1.png"],
    ["./images/图片 1.png", "images/图片 1.png"],
    ["@.dext-global/attachments/shot.png", ".dext-global/attachments/shot.png"],
    ["file:///C:/work/shot.png", "file:///C:/work/shot.png"]
  ])("defers the local Markdown image %s without making a raw browser request", (source, reference) => {
    const html = dextMarkdown().render("![Preview](<" + source + ">)");
    expect(html).not.toContain("<img");
    expect(outputLinkReference(/data-source="([^"]+)"/.exec(html)![1]!)).toBe(reference);
  });

  it("keeps remote images intact and escapes local alternative text", () => {
    const html = dextMarkdown().render("![<b>Example</b>](./preview.png) ![Remote](https://example.com/shot.png)");
    expect(html).toContain("&lt;b&gt;Example&lt;/b&gt;");
    expect(html).toContain('<img src="https://example.com/shot.png" alt="Remote"');
  });

  it("turns workspace-relative Markdown links into editor references", () => {
    expect(outputLinkReference("archive/bep/verify/ConfigRule.py"))
      .toBe("archive/bep/verify/ConfigRule.py");
    expect(outputLinkReference("./archive/bep/verify/test%20ConfigRule.py#L4,1-L8,1"))
      .toBe("archive/bep/verify/test ConfigRule.py#L4,1-L8,1");
    expect(outputLinkReference("@.dext-global/attachments/0123456789abcdef01234567.png"))
      .toBe(".dext-global/attachments/0123456789abcdef01234567.png");
    expect(outputLinkReference("C:/github/blooddot/dext/package.json:809"))
      .toBe("C:/github/blooddot/dext/package.json:809");
    expect(outputLinkReference("C:/github/blooddot/dext/test%20file.ts:4"))
      .toBe("C:/github/blooddot/dext/test file.ts:4");
    expect(outputLinkReference("/Users/test/project/file.ts:42:3"))
      .toBe("/Users/test/project/file.ts:42:3");
  });

  it("leaves external, fragment-only, and traversal links alone", () => {
    expect(outputLinkReference("https://example.com/file.py")).toBeUndefined();
    expect(outputLinkReference("#details")).toBeUndefined();
    expect(outputLinkReference("../outside.py")).toBeUndefined();
  });

  it("decodes Windows separators and spaces from a rendered absolute link", () => {
    const path = String.raw`C:\Users\TU\design notes.md:42`;
    const html = dextMarkdown().render(`[notes](<${path}>)`);
    const href = html.match(/href="([^"]+)"/)?.[1] ?? "";

    expect(outputLinkReference(href)).toBe(path);
  });

  it("passes standard file URLs through to the host", () => {
    expect(outputLinkReference("file:///C:/workspace/ConfigRule.py"))
      .toBe("file:///C:/workspace/ConfigRule.py");
  });

  it("hands browser and mail links to the extension host", () => {
    expect(outputExternalLink("https://example.com/docs?q=1")).toBe("https://example.com/docs?q=1");
    expect(outputExternalLink("mailto:hello@example.com")).toBe("mailto:hello@example.com");
    expect(outputExternalLink("file:///C:/workspace/ConfigRule.py")).toBeUndefined();
    expect(outputExternalLink("javascript:alert(1)")).toBeUndefined();
  });
});
