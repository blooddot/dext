import { expect, it } from "vitest";
import { parseUnifiedDiff } from "../src/shared/lib/unifiedDiff.js";

it("keeps source that resembles file headers and splits files and disjoint hunks with their own offsets", () => {
  const patch = ["diff --git a/one.ts b/one.ts", "index a1..b2 100644", "--- a/one.ts", "+++ b/one.ts",
    "@@ -10,3 +12,2 @@ class Example", " same", "--- old", "-extra", "+++ <new>",
    "@@ -200 +201 @@", "-a", "\\ No newline at end of file", "+b", "\\ No newline at end of file",
    "--- /dev/null", "+++ b/two.py", "@@ -0,0 +1 @@", "+new file", ""].join("\r\n");

  const files = parseUnifiedDiff(patch, "Changes");

  expect(files).toEqual([
    { path: "one.ts", blocks: [
      { originalStart: 10, modifiedStart: 12, original: ["same", "-- old", "extra"], modified: ["same", "++ <new>"],
        changes: [{ original: 2, modified: 2, removed: 2, added: 1 }] },
      { originalStart: 200, modifiedStart: 201, original: ["a"], modified: ["b"], noNewline: "both",
        changes: [{ original: 1, modified: 1, removed: 1, added: 1 }] }
    ] },
    { path: "two.py", blocks: [{ originalStart: 0, modifiedStart: 1, original: [], modified: ["new file"],
      changes: [{ original: 1, modified: 1, removed: 0, added: 1 }] }] }
  ]);
});

it("counts edits separated by context and preserves indentation, blank lines and a missing final newline", () => {
  const patch = "@@ -1,2 +1,3 @@\n+ \n \n-a\n+b\n\\ No newline at end of file";
  const files = parseUnifiedDiff(patch, "file.ts");
  expect(files).toEqual([{ path: "file.ts", blocks: [{
    originalStart: 1, modifiedStart: 1, original: ["", "a"], modified: [" ", "", "b"], noNewline: "modified",
    changes: [{ original: 1, modified: 1, removed: 0, added: 1 }, { original: 2, modified: 3, removed: 1, added: 1 }]
  }] }]);
});

it("uses the original path for a deleted file", () => {
  const files = parseUnifiedDiff("--- a/old name.js\n+++ /dev/null\n@@ -1 +0,0 @@\n-removed", "Deleted");
  expect(files).toMatchObject([{ path: "old name.js", blocks: [{ original: ["removed"], modified: [] }] }]);
});

it("decodes Git's quoted UTF-8 file names before detecting the language", () => {
  const patch = '--- /dev/null\n+++ "b/\\344\\270\\255.ts"\n@@ -0,0 +1 @@\n+const n = 2;';
  expect(parseUnifiedDiff(patch, "Changes")[0]?.path).toBe("中.ts");
});

it.each([
  "", "@@ test\n-old\n+new", "@@ -1 +1 @@\n-old", "@@ -1 +1 @@\n-old\n-extra\n+new",
  "@@ -1 +1 @@\ninvalid", "@@ -1 +1 @@\n-a\n+b\n+extra", "Binary files a/x and b/x differ",
  "@@ -99999999999999999999 +1 @@\n-a\n+b", "--- a/one\n+++ b/one"
])("leaves unsupported or incomplete patches intact for the text fallback (%j)", patch => {
  expect(parseUnifiedDiff(patch, "File")).toEqual([]);
});
