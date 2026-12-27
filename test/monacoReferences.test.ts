import { describe, expect, it } from "vitest";
import { ReferenceProjection } from "../src/webview/monacoReferences.js";
import { formatOutputSnapshot, formatReviewSnapshot, inputReferenceDisplayText, normalizeInputReferenceSource } from "../src/features/workspace/domain/fileReference.js";

describe("Monaco reference source mapping", () => {
  it("keeps the selected output verbatim as one chip between prose and after sending", () => {
    const projection = new ReferenceProjection();
    const text = '  示例\n```py\nask(input=f"{ref.file(\'a.ts\')}")\n```\n@src/inner.ts';
    const snapshot = formatOutputSnapshot(text.replaceAll("\n", "\r\n"));
    const token = projection.encode(snapshot);

    expect(token).toHaveLength(1);
    expect(projection.serialize("解释" + token + "这里")).toBe("解释\n" + snapshot + "这里");
    expect(projection.decode("解释" + token)).toBe("解释" + snapshot);
    const sent = projection.serialize(token + token).trim();
    expect(normalizeInputReferenceSource(sent)).toBe(sent);
    expect(projection.references(projection.encode(sent)).map(ref => ref.reference)).toMatchObject([
      { kind: "output", payload: text, label: expect.stringContaining("Output · 示例") },
      { kind: "output", payload: text }
    ]);
    expect(inputReferenceDisplayText(sent)).not.toContain("inner.ts");
  });

  it.each(["```dext-output\npartial", "```dext-output\n \n```"])("leaves an incomplete or blank output snapshot visible in %j", source => {
    expect(new ReferenceProjection().encode(source)).toBe(source);
  });

  it("separates adjacent chips and keeps Chinese filenames distinct from following text", () => {
    const projection = new ReferenceProjection();
    const first = "@src/a.ts#L1,1-L2,2";
    const second = "@目录/界面.ts";
    const view = projection.encode(first) + projection.encode(second) + "说明";

    const source = projection.serialize(view);

    expect(source).toBe(`${first} ${second} 说明`);
    expect(inputReferenceDisplayText(source)).toBe("a.ts 1-2 界面.ts 说明");
    expect(projection.decode(view)).toBe(first + second + "说明");
    expect(projection.toSource(view, 2)).toBe(first.length + second.length);
  });

  it.each([
    'agent(input="参考  @目录/文件.ts")',
    "person@example.com 和 @目录/文件.ts\n",
    "日志@.dext-global/attachments/test.log",
    "(@src/a.ts), @src/components/",
    "参考@src/a.ts做成静态类?"
  ])("leaves intact separators and literal text unchanged in %j", source => {
    const projection = new ReferenceProjection();
    const view = projection.encode(source);
    expect(projection.serialize(view)).toBe(source);
  });

  it("keeps each diff snapshot atomic, leaving comments editable and nested code references inert", () => {
    const range = { start: { line: 2, character: 0 }, end: { line: 4, character: 3 } };
    const first = formatReviewSnapshot("src/old name.md", range, "before", "```ts\r\n@src/inner.ts\r\n```", "t1");
    const second = formatReviewSnapshot("src/new.ts", range, "after", "one\ntwo\nend");
    const source = first + "解释一下\n" + second + "Keep @src/other.ts";
    const projection = new ReferenceProjection();
    const view = projection.encode(source);
    expect(projection.decode(view)).toBe(source);
    expect(projection.serialize(view)).toBe(source);
    expect(projection.references(view).map(ref => ref.reference.payload)).toEqual([
      "src/old name.md#L3,1-L5,4", "src/new.ts#L3,1-L5,4", "src/other.ts"
    ]);
    expect(view.slice(1)).toMatch(/^解释一下\n.Keep /u);
    expect(inputReferenceDisplayText(source)).toContain("old name.md 3-5 (before)");
    expect(projection.decode(view.replace("解释一下", "Why?"))).toBe(source.replace("解释一下", "Why?"));
    expect(projection.decode(view.slice(1))).toBe(source.slice(first.length));
  });

  it("leaves incomplete and reversed review ranges readable", () => {
    const projection = new ReferenceProjection();
    const malformed = "```dext-review after file.ts#L3,1-L1,2\ncode\n```\ntext\n```dext-review before a.ts#L1,1-L1,2\nopen";
    expect(projection.encode(malformed)).toBe(malformed);
  });

  it("projects mixed @ tokens atomically and keeps unrelated text verbatim", () => {
    const source = 'agent(input="修改 #TaskQuery[module%3Aone]，参考 @src/a.ts#L2,1-L3,2")';
    const projection = new ReferenceProjection();
    const view = projection.encode(source);
    const references = projection.references(view);
    expect(references.map((item) => item.reference.kind)).toEqual(["file"]);
    expect(references[0]?.reference.payload).toBe("src/a.ts#L2,1-L3,2");
    expect(projection.decode(view)).toBe(source);
    const first = references[0]!;
    expect(projection.decode(view.slice(0, first.viewFrom) + view.slice(first.viewTo))).toBe(source.replace("@src/a.ts#L2,1-L3,2", ""));
    expect(projection.decode(view)).toBe(source); // Native undo restores the original token.
  });
  const source = 'agent(input="中😀 @src/界面/main.ts#L12,5-L20,6 和 @other/main.ts\n@.dext-global/attachments/test.png")';
  it("round trips Unicode, ranges and identical filenames without persisting view markers", () => {
    const projection = new ReferenceProjection(); const view = projection.encode(source);
    expect(projection.decode(view)).toBe(source);
    const refs = projection.references(view);
    expect(refs).toHaveLength(3);
    expect(refs.map(ref => ref.reference.payload)).toEqual(["src/界面/main.ts#L12,5-L20,6", "other/main.ts", ".dext-global/attachments/test.png"]);
    for (let i = 0; i <= view.length; i++) expect(projection.toView(view, projection.toSource(view, i))).toBe(i);
    for (const ref of refs) {
      expect(ref.viewTo - ref.viewFrom).toBe(1);
      expect(projection.toView(view, ref.sourceFrom + 3, "left")).toBe(ref.viewFrom);
      expect(projection.toView(view, ref.sourceFrom + 3, "right")).toBe(ref.viewTo);
    }
  });
  it("retains identities when native undo restores old characters after another reference is inserted", () => {
    const projection = new ReferenceProjection(); const original = projection.encode(source);
    const replacement = projection.encode("@new/main.ts");
    const first = projection.references(original)[0]!;
    const edited = original.slice(0, first.viewFrom) + replacement + original.slice(first.viewTo);
    expect(projection.decode(edited)).toBe(source.slice(0, first.sourceFrom) + "@new/main.ts" + source.slice(first.sourceTo));
    expect(projection.decode(original)).toBe(source);
  });
  it("treats user private-use characters as literal text, including previously allocated markers", () => {
    const projection = new ReferenceProjection(); const marker = projection.encode("@src/a.ts");
    const literal = `literal ${marker} \uf8ff @src/b.ts`;
    const view = projection.encode(literal);
    expect(projection.decode(view)).toBe(literal);
    expect(projection.serialize(view)).toBe(literal);
    expect(projection.decode(marker)).toBe("@src/a.ts");
  });
  it("keeps native multi-range and find replacement operations reversible", () => {
    const projection = new ReferenceProjection(); const original = projection.encode(source);
    let edited = original;
    for (const ref of projection.references(original).reverse()) edited = edited.slice(0, ref.viewFrom) + "replacement" + edited.slice(ref.viewTo);
    expect(projection.decode(edited)).toBe('agent(input="中😀 replacement 和 replacement\nreplacement")');
    expect(projection.decode(original)).toBe(source);
  });
});
