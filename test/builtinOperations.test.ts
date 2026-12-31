import { describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { builtinActionCode } from "../src/shared/lib/builtinActionCode.js";
import { DEXT_METHODS } from "../src/shared/lib/dextApi.js";
import { describeApiFlow } from "../src/features/dextApi/host/apiFlow.js";
import { withProgress } from "../src/features/conversations/presentation/operationProgress.js";
import { operationResultView } from "../src/features/conversations/presentation/operationResults.js";
import { resourceResultView } from "../src/features/conversations/presentation/resourceResult.js";
import { uiViewResultSchema } from "../src/shared/ui/contracts/uiView.js";

describe("built-in operations", () => {
  it("keeps each namespace in sync with public entry files", async () => {
    for (const group of ["api", "history", "skills", "review", "problems"]) {
      const base = "src/app/operations/" + group;
      const entries = readdirSync(base).filter(name => name !== "index.ts" && name.endsWith(".ts")).map(name => name.slice(0, -3));
      const index = readFileSync(base + "/index.ts", "utf8");
      const members = index.match(/export const \w+ = \{([^}]+)\}/)![1]!.split(",").map(s => s.trim().split(":")[0]!);
      expect(members.sort()).toEqual(entries.sort());
      expect(entries.map(name => group + "." + name)).toEqual(DEXT_METHODS.map(m => m.id)
        .filter(id => id.startsWith(group + ".")).sort());
      for (const name of entries) {
        expect(name).toMatch(/^[a-z]+$/);
        const fn = name === "delete" ? "deleteResource" : name === "export" ? "exportHistory" : name;
        const source = readFileSync(base + "/" + name + ".ts", "utf8");
        expect(source).toContain("function " + fn + "(");
        expect(index).toContain('from "./' + name + '.js"');
        const analysis = await describeApiFlow(source, undefined, fn);
        expect(analysis.issues.filter(item => item.severity === "error")).toEqual([]);
      }
    }
  });
  it("does not inject executable code through literal targets", () => {
    const path = 'a"\\\n`\x24{target}';
    expect(builtinActionCode("api.flow", { path })).toContain("path: " + JSON.stringify(path));
  });
  it.each([["completed", "completed"], ["cancelled", "skipped"], ["failed", "failed"]])(
    "renders one compact status row for a single stage ending in %s", async (status, expected) => {
      const update = vi.fn();
      const renderDisplay = vi.fn(() => update);
      await withProgress({ renderDisplay }, "Conversation summary", ["Summarize"], async () => ({ status }));

      const row = (state: string) => ({ type: "Inline", children: [
        { type: "Text", text: "Conversation summary" }, { type: "Badge", status: state }
      ] });
      expect(renderDisplay.mock.calls).toMatchObject([[row("in_progress")]]);
      expect(update.mock.calls).toMatchObject([[row(expected)]]);
    }
  );
  it("publishes a single terminal state when stopped", async () => {
    const controller = new AbortController();
    const update = vi.fn();
    const renderDisplay = vi.fn(() => update);
    await withProgress({ signal: controller.signal, renderDisplay }, "Check", ["Read", "Review"], async advance => {
      advance(1, true);
      controller.abort();
      return { status: "cancelled" };
    });
    expect(renderDisplay).toHaveBeenCalledOnce();
    expect(update).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(update.mock.lastCall)).toContain("skipped");
  });
  it.each([
    ["partial", "blocked", "Partially completed"], ["unverified", "blocked", "Unverified"],
    ["unavailable", "blocked", "Unavailable"], ["conflict", "blocked", "Conflict"],
    ["timeout", "failed", "Timed out"], ["unchanged", "completed", "No changes"]
  ])("distinguishes %s on the final badge and step", async (status, state, text) => {
    const update = vi.fn();
    await withProgress({ renderDisplay: () => update }, "Check", ["Read", "Verify"], async advance => {
      advance(1);
      return { status };
    });

    expect(update.mock.lastCall).toMatchObject([{ type: "Card", children: [
      { children: [{ text: "Verify" }, { type: "Badge", status: state, text }] },
      { type: "Steps", items: [{ status: "completed" }, { status: state }] }
    ] }]);
  });
  it("places the location beside a single review comment without embedding the snapshot", () => {
    const item = { id: "c", path: "src/a.ts", lines: "3–6", side: "modified", text: "Check return value", snapshot: "hidden text" };
    const view = uiViewResultSchema.parse(operationResultView({ kind: "reviewCollect", items: [item], status: "completed" }));

    expect(view.nodes).toMatchObject([{ children: [{ type: "Stack", children: [
      { text: item.text }, { type: "Inline", children: [{ type: "Code", text: "src/a.ts:3–6" }, { text: "modified" }] }
    ] }] }]);
    expect(JSON.stringify(view)).not.toContain(item.snapshot);
  });
  it("paginates large reference lists and indicates the display limit", () => {
    const callers = Array.from({ length: 501 }, (_, i) => ({ path: i + ".ts", direct: true, public: true }));
    const view = uiViewResultSchema.parse(resourceResultView({ kind: "apiReferences", scope: "project", path: "a.ts", callers }));

    expect(view.nodes).toMatchObject([{ children: [{ type: "Inline" },
      { type: "List", searchable: true, pagination: { pageSize: 10 } }, { text: expect.stringContaining("500 of 501") }
    ] }]);
    expect(callers).toHaveLength(501);
  });
  it("bounds long diagnostic results by UTF-8 size without losing the first error", () => {
    const problem = { path: "lib.ts", line: 2, column: 8, endLine: 2, endColumn: 9, source: "ts", code: "123" };
    const view = uiViewResultSchema.parse(operationResultView({ kind: "problemsList", items: [
      { ...problem, id: "w", message: "警告".repeat(50000), severity: "warning" },
      { ...problem, id: "e", message: "Unknown name", severity: "error" }
    ], total: 2, truncated: false }));

    expect(view.nodes).toMatchObject([{ children: [
      { type: "Stack", children: [{ text: "Unknown name" }, { type: "Inline" }] }, { text: expect.stringContaining("1 of 2") }
    ] }]);
  });
  it("shows an unverified repair with its affected file and explicit zero counts", () => {
    const view = uiViewResultSchema.parse(operationResultView({
      kind: "problemsFix", status: "unverified", selected: ["a"], remaining: [], resolved: [], added: [],
      unverified: ["a"], files: ["src/a.ts"], message: "Applied patch."
    }));

    expect(view.nodes).toMatchObject([{ children: [
      { type: "Alert", tone: "warning" }, { type: "Markdown", source: "Applied patch." },
      { type: "Inline", children: [
        { label: "Selected", value: 1 }, { label: "Remaining", value: 0 }, { label: "Resolved", value: 0 },
        { label: "New", value: 0 }, { label: "Unverified", value: 1 }
      ] },
      { title: "Affected files", children: [{ type: "Code", text: "src/a.ts" }] }
    ] }]);
  });
  it("brings failed packs forward and folds successful updates without repeating an unchanged version", () => {
    const view = uiViewResultSchema.parse(operationResultView({
      kind: "skillsUpgrade", status: "partial", updateAvailable: false, items: [
        { id: "ok", scope: "project", from: "v1", to: "v1", commitFrom: "abc", commitTo: "def", status: "updated", detail: "Updated." },
        { id: "broken", scope: "global", from: "v2", to: "", status: "failed", detail: "No upstream." }
      ]
    }));

    expect(view.nodes).toMatchObject([{ children: [
      { type: "Alert", tone: "warning" }, { type: "Disclosure", title: "broken", open: true },
      { type: "Disclosure", title: "ok", open: false }
    ] }]);
    expect(JSON.stringify(view)).toContain("abc → def");
    expect(JSON.stringify(view)).not.toContain("v1 → v1");
  });
});
