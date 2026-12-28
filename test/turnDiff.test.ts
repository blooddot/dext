import { describe, expect, it } from "vitest";
import { NO_STATED_REASON, changedSpan, turnChanges } from "../src/features/conversations/domain/turnDiff.js";
import type { DextHistoryRecord } from "../src/features/conversations/contracts/history.js";
import type { InputExecutionResponse } from "../src/shared/contracts/types.js";

function record(changedFiles?: string[], process: DextHistoryRecord["process"] = [], response?: InputExecutionResponse): DextHistoryRecord {
  return { id: "turn", createdAt: 1, input: "do it", process, output: "", ...(changedFiles ? { changedFiles } : {}), ...(response ? { response } : {}) };
}

function answer(text: string): InputExecutionResponse {
  return { kind: "workflow", executions: [{
    invocation: { kind: "invocation", method: "agent", arguments: [{ name: "input", value: "do it" }], source: "chat" },
    method: { id: "agent", title: "Agent", kind: "command", source: "builtin" },
    result: { kind: "agent", text },
    durationMs: 1
  }] };
}

describe("turnChanges", () => {
  it("uses the visible Code report and ignores hidden drafts, file lists and command output", () => {
    const path = "src/controller.ts";
    const other = "src/view.ts";
    const draft = answer(`${path}: Discarded proposal`).executions[0]!;
    const report = { ...draft, result: { kind: "view" as const, nodes: [
      { type: "Markdown" as const, source: "> controller.ts:12-20 Validate the selection before saving." },
      { type: "FileTree" as const, label: "Files", paths: [path, other] }
    ] } };
    const turn = record([path, other], [
      { phase: "tool", toolKind: "command", text: `12: import from ${path}\n23: import from ${other}` },
      { phase: "tool", toolKind: "file", text: `+++ b/${other}` }
    ], {
      kind: "workflow", executions: [draft, report], steps: [
        { method: "agent", state: "success", response: draft, quiet: true },
        { method: "ui.render", state: "success", response: report }
      ]
    });
    turn.mode = "code";

    expect(turnChanges(turn)).toEqual([
      { path, reason: "Validate the selection before saving." },
      { path: other, reason: NO_STATED_REASON }
    ]);
  });

  it.each([
    '{"files":["src/view.ts"]}',
    '[{"file":"src/view.ts"}]',
    JSON.stringify({ files: ["src/view.ts"] }, null, 2)
  ])("ignores structured replies and process echoes when looking for a reason in %s", text => {
    const turn = record(["src/view.ts"], [{ phase: "message", text }], answer(text));

    expect(turnChanges(turn)).toEqual([{ path: "src/view.ts", reason: NO_STATED_REASON }]);
  });

  it("uses a visible console description after a JSON line", () => {
    const turn = record(["src/view.ts"], [], {
      kind: "workflow", executions: [], steps: [
        { method: "stdout", state: "success", stream: { channel: "stdout", text: '{"file":"' } },
        { method: "stdout", state: "success", stream: { channel: "stdout", text: 'src/view.ts"}\nsrc/view.ts: Show details' } }
      ]
    });

    expect(turnChanges(turn)).toEqual([{ path: "src/view.ts", reason: "Show details" }]);
  });

  it("takes the tool event line that names the whole path", () => {
    const changes = turnChanges(record(["src/app/sidebarProvider.ts"], [
      { phase: "status", text: "src/app/sidebarProvider.ts is unrelated status" },
      { phase: "tool", text: "apply patch to src/features/a.ts\nwrite src/app/sidebarProvider.ts" }
    ]));
    expect(changes).toEqual([{ path: "src/app/sidebarProvider.ts", reason: "write src/app/sidebarProvider.ts" }]);
  });

  it("falls back to the Agent's own sentence naming only the file", () => {
    const changes = turnChanges(record(["src/features/conversations/domain/turnDiff.ts"], [],
      answer("I added the reason column in turnDiff.ts so the diff can label each file.")));
    expect(changes).toEqual([{ path: "src/features/conversations/domain/turnDiff.ts", reason: "I added the reason column in turnDiff.ts so the diff can label each file." }]);
  });

  it("marks a file the turn never mentioned instead of reusing another file's line", () => {
    const changes = turnChanges(record(["src/a.ts", "src/features/b/render.ts"], [
      { phase: "tool", text: "edit src/features/b/render.ts to add the button" }
    ]));
    expect(changes).toEqual([
      { path: "src/a.ts", reason: NO_STATED_REASON },
      { path: "src/features/b/render.ts", reason: "edit src/features/b/render.ts to add the button" }
    ]);
    expect(NO_STATED_REASON).toBe("no stated reason");
  });

  it("returns nothing when the turn recorded no changed files", () => {
    expect(turnChanges(record(undefined, [{ phase: "tool", text: "edit src/a.ts" }]))).toEqual([]);
    expect(turnChanges(record([], [{ phase: "tool", text: "edit src/a.ts" }]))).toEqual([]);
  });

  it("takes the description out of the turn's own table row, not the row syntax", () => {
    const changes = turnChanges(record(["docs/workflows.md"], [],
      answer("| File | Change | Detail |\n| --- | --- | --- |\n| `docs/workflows.md` | 加一句表格说明 | 中英同序 |")));
    expect(changes).toEqual([{ path: "docs/workflows.md", reason: "加一句表格说明 — 中英同序" }]);
  });

  it("drops the bullet and the path when the line starts with the file", () => {
    const changes = turnChanges(record(["media/styles.css"], [],
      answer("- **media/styles.css**: 恢复表格样式，路径用链接色")));
    expect(changes).toEqual([{ path: "media/styles.css", reason: "恢复表格样式，路径用链接色" }]);
  });

  it("prefers what the Agent said over a tool event that only names the file", () => {
    const changes = turnChanges(record(["src/a.ts"],
      [{ phase: "tool", text: "Successfully replaced 1 block(s) in src/a.ts." }],
      answer("| `src/a.ts` | 加了原因列 | 中英同序 |")));
    expect(changes).toEqual([{ path: "src/a.ts", reason: "加了原因列 — 中英同序" }]);
  });

  it("takes the Agent's per-file section, its heading plus the bullets under it", () => {
    const text = [
      "## 改动",
      "**`src/webview/referenceField.ts`**",
      "- 新增 Ctrl/Cmd+Shift+V：插入剪贴板原文，不再还原成引用 Chip。",
      "- 普通 Ctrl/Cmd+V 改为复用 Input 的 `codeReferencePasteText`。",
      "",
      "**`scripts/checkInteractionUi.mjs`**",
      "- 在真实浏览器检查里新增断言。"
    ].join("\n");
    expect(turnChanges(record(["src/webview/referenceField.ts"], [], answer(text)))).toEqual([{
      path: "src/webview/referenceField.ts",
      reason: "新增 Ctrl/Cmd+Shift+V：插入剪贴板原文，不再还原成引用 Chip。 · 普通 Ctrl/Cmd+V 改为复用 Input 的 `codeReferencePasteText`。"
    }]);
  });

  it("gives both files of a shared heading the same bullets", () => {
    const text = ["**`docs/workflows.md` / `docs/workflows.zh-CN.md`**", "- 在表单字段说明中补充粘贴行为。"].join("\n");
    const changes = turnChanges(record(["docs/workflows.md", "docs/workflows.zh-CN.md"], [], answer(text)));
    expect(changes.map((change) => change.reason)).toEqual([
      "在表单字段说明中补充粘贴行为。",
      "在表单字段说明中补充粘贴行为。"
    ]);
  });

  it("ignores a fenced block that merely contains the file", () => {
    const text = ["```ts", "31: import { ClipboardClient } from \"./clipboardClient.js\";", "src/webview/main.ts", "```", "Done."].join("\n");
    expect(turnChanges(record(["src/webview/main.ts"], [], answer(text)))).toEqual([
      { path: "src/webview/main.ts", reason: NO_STATED_REASON }
    ]);
  });

  it("keeps a section of many bullets short", () => {
    const text = ["**`src/a.ts`**", `- ${"甲".repeat(150)}`, `- ${"乙".repeat(150)}`].join("\n");
    const [change] = turnChanges(record(["src/a.ts"], [], answer(text)));
    // The second bullet would push the cell past the limit, so it is dropped whole.
    expect(change?.reason).toBe(`${"甲".repeat(150)}...`);
  });

  it("keeps a long command line short", () => {
    const long = `npm run ${"x".repeat(200)} && edit src/a.ts`;
    const [change] = turnChanges(record(["src/a.ts"], [{ phase: "tool", text: long }]));
    expect(change?.reason).toBe(`${long.slice(0, 140)}...`);
  });
});


describe("changedSpan", () => {
  it("points at the lines that differ, surrounded by the unchanged ones", () => {
    const before = ["one", "two", "three", "four"].join("\n");
    const after = ["one", "two", "THREE", "four"].join("\n");
    // Zero-based, characters counted from the line start, as a file reference stores it.
    expect(changedSpan(before, after)).toEqual({ start: { line: 2, character: 0 }, end: { line: 2, character: 5 } });
  });

  it("spans both edits when a file changed in two places", () => {
    const before = ["a", "b", "c", "d", "e"].join("\n");
    const after = ["A", "b", "c", "d", "E"].join("\n");
    expect(changedSpan(before, after)).toEqual({ start: { line: 0, character: 0 }, end: { line: 4, character: 1 } });
  });

  it("has no span when nothing changed", () => {
    expect(changedSpan("same\nfile", "same\nfile")).toBeUndefined();
  });

  it("has no span when the turn only removed lines", () => {
    expect(changedSpan("a\nb\nc", "a\nc")).toBeUndefined();
  });

  it("covers a new file entirely", () => {
    expect(changedSpan("", "new\nfile")).toEqual({ start: { line: 0, character: 0 }, end: { line: 1, character: 4 } });
  });
});
