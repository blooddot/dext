import { describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { builtinActionCode } from "../src/shared/lib/builtinActionCode.js";
import { DEXT_METHODS } from "../src/shared/lib/dextApi.js";
import { describeApiFlow } from "../src/features/dextApi/host/apiFlow.js";
import { withProgress } from "../src/features/conversations/presentation/operationProgress.js";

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
});
