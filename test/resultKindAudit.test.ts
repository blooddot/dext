import { describe, expect, expectTypeOf, it } from "vitest";
import { dextResultSchema } from "../src/shared/contracts/schemas.js";
import type { BuiltinOutputKind, OutputKind } from "../src/shared/contracts/types.js";

describe("Dext result kinds", () => {
  it("declares the public result kinds and the internal view kind", () => {
    expectTypeOf<BuiltinOutputKind>().toEqualTypeOf<
      "agent" | "apiCheck" | "apiDelete" | "apiEdit" | "apiFormat" | "apiList" | "apiReferences"
      | "apiFlow" | "apiVerify" | "problemsList" | "problemsFix" | "reviewCollect" | "reviewFix" | "skillsList" | "skillsCheck" | "skillsUpgrade" | "skillsInstall" | "skillsUpdate" | "historyList" | "historyChanges" | "historyExport" | "historySummarize"
      | "apply" | "ask" | "mcpRaw" | "plan" | "skill" | "template" | "terminal" | "ui" | "view"
    >();
    expectTypeOf<OutputKind>().toEqualTypeOf<BuiltinOutputKind | `mcp.${string}`>();
  });

  it("accepts each built-in kind and refuses the removed ones", () => {
    const samples: Record<BuiltinOutputKind, unknown> = {
      apiFlow: { kind: "apiFlow", scope: "global", path: "x.ts", status: "available", functions: [] },
      apiVerify: { kind: "apiVerify", type: "mcp", target: "demo", status: "passed", durationMs: 1 },
      problemsList: { kind: "problemsList", items: [], total: 0, truncated: false },
      problemsFix: { kind: "problemsFix", status: "unchanged", selected: [], remaining: [], files: [], message: "", added: [], resolved: [], unverified: [] },
      reviewCollect: { kind: "reviewCollect", status: "completed", items: [] },
      reviewFix: { kind: "reviewFix", status: "cancelled", selected: [], remaining: [], files: [], message: "" },
      skillsList: { kind: "skillsList", items: [] },
      skillsCheck: { kind: "skillsCheck", status: "unchanged", items: [], updateAvailable: false },
      skillsUpgrade: { kind: "skillsUpgrade", status: "unchanged", items: [], updateAvailable: false },
      skillsInstall: { kind: "skillsInstall", status: "cancelled", pack: "demo", scope: "global", output: "" },
      skillsUpdate: { kind: "skillsUpdate", status: "cancelled", pack: "demo", scope: "global", output: "" },
      historyList: { kind: "historyList", items: [], total: 0, offset: 0 },
      historyChanges: { kind: "historyChanges", sessionId: "a", status: "completed", items: [] },
      historyExport: { kind: "historyExport", sessionId: "a", status: "completed", markdown: "" },
      historySummarize: { kind: "historySummarize", sessionId: "a", status: "completed", text: "", truncated: false },
      ask: { kind: "ask", text: "x" },
      apiList: { kind: "apiList", items: [{ scope: "project", type: "rule", path: "review.md", name: "review" }] },
      apiCheck: { kind: "apiCheck", scope: "project", checked: ["team/run.ts"], unavailable: [], issues: [] },
      apiReferences: { kind: "apiReferences", scope: "global", path: "team/helper.ts", callers: [] },
      apiEdit: { kind: "apiEdit", scope: "global", type: "rule", path: "review.md", status: "draft", text: "Revised" },
      apiFormat: { kind: "apiFormat", scope: "project", status: "formatted", changed: ["run.ts"], skipped: [] },
      apiDelete: { kind: "apiDelete", scope: "project", type: "api", path: "run.ts", status: "cancelled", targets: [] },
      plan: { kind: "plan", text: "x" },
      skill: { kind: "skill", text: "x" },
      template: { kind: "template", text: "x" },
      agent: { kind: "agent", text: "x" },
      apply: { kind: "apply", status: "unchanged", files: [], summary: "nothing to do" },
      terminal: { kind: "terminal", status: "succeeded", command: "ls", cwd: ".", exit_code: 0, stdout: "", stderr: "", duration_ms: 1 },
      ui: { kind: "ui", type: "confirm", confirmed: true },
      view: { kind: "view", nodes: [{ type: "Text", text: "x" }] },
      mcpRaw: { kind: "mcpRaw", server: "team", tool: "query" }
    };
    for (const [kind, sample] of Object.entries(samples)) {
      expect(dextResultSchema.safeParse(sample).success, `${kind} must be a valid result`).toBe(true);
    }
    for (const removed of [
      { kind: "apiVerify", type: "unknown" }, { kind: "problemsList", items: [{}] },
      { kind: "print", text: "x" },
      { kind: "node", value: 1 },
      { kind: "js", value: 1 },
      { kind: "patch", title: "t", changes: [] }
    ]) {
      expect(dextResultSchema.safeParse(removed).success, `${String(removed.kind)} must no longer be a result kind`).toBe(false);
    }
  });

  it("keeps ask, skill and template interchangeable", () => {
    const parsed = ["ask", "skill", "template"].map((kind) => {
      const result = dextResultSchema.safeParse({ kind, text: "hello" });
      expect(result.success, `${kind} takes {kind, text}`).toBe(true);
      return (result as { data: { kind: string; text: string } }).data;
    });
    // Same shape, same payload: the three kinds differ only in their name.
    expect(parsed.map(({ text }) => text)).toEqual(["hello", "hello", "hello"]);
    for (const kind of ["ask", "skill", "template"]) {
      expect(dextResultSchema.safeParse({ kind, text: 1 }).success, `${kind} requires text`).toBe(false);
      expect(dextResultSchema.safeParse({ kind }).success, `${kind} requires text`).toBe(false);
    }
  });

  it("keeps PatchResult as a nested field type instead of an output kind", () => {
    const accepted = dextResultSchema.safeParse({
      kind: "agent",
      text: "done",
      patch: { kind: "patch", title: "Edit", changes: [{ uri: "a.ts", before: "a", after: "b" }] }
    });
    expect(accepted.success).toBe(true);
    expect(dextResultSchema.safeParse({ kind: "agent", text: "done", patch: { title: "Edit", changes: [] } }).success).toBe(false);
  });
});
