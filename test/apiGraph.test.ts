import { describe, expect, it } from "vitest";
import ts from "typescript";
import { resourcePrompt } from "../src/features/resources/contracts/resourceSession.js";
import { moduleChanges, moduleDraft, moduleResponse } from "../src/features/resources/contracts/moduleDraft.js";
import { compareApiBehavior } from "../src/features/resources/host/apiBehavior.js";
import { apiGraph, reviewModuleGraph } from "../src/features/resources/host/apiGraph.js";

const sources = {
  "index.ts": 'export { run } from "./run.ts";',
  "run.ts": "export function run() {}",
  "team/index.ts": 'import { start as s } from "./start.ts"; import { finish } from "./finish.ts"; import { extra } from "./extra.ts"; export const team = { start: s, finish } as const;',
  "team/start.ts": 'import "./steps/a.ts"; import "./both.ts"; export function start() {}',
  "team/finish.ts": 'export { both } from "./both.ts"; export function finish() {}',
  "team/extra.ts": "export function extra() {}",
  "team/both.ts": 'import type { T } from "./types.ts"; export function both() {}',
  "team/types.ts": "export type T = string;",
  "team/steps/a.ts": 'import "./b.ts";',
  "team/steps/b.ts": 'import "./a.ts";',
  "other/index.ts": 'import { check } from "./check.ts"; export const other = { check };',
  "other/check.ts": 'export function check() { return import("dext/api/team/types"); }'
};
function graph(files: Record<string, string> = sources) {
  return apiGraph(new Set(Object.keys(files)), async path => files[path]);
}

describe("API module ownership", () => {
  it("follows registered bindings, cycles, type imports, re-exports and literal dynamic imports without executing modules", async () => {
    const data = await graph();
    expect([...data.entries].sort()).toEqual(["other/check.ts", "run.ts", "team/finish.ts", "team/start.ts"]);
    expect(data.callers("team/types.ts")).toEqual(["team/both.ts", "other/check.ts"]);
    expect(data.target("team/start.ts", "single", false).files).toBeUndefined();
    const deps = data.target("team/start.ts", "dependencies", false);
    expect(deps.files?.map(file => file.path)).toEqual(["api/team/steps/a.ts", "api/team/steps/b.ts"]);
    expect(deps.selection?.readOnly).toEqual(["team/both.ts", "team/types.ts"]);
    const group = data.target("team/start.ts", "namespace", false);
    expect(group.files?.map(file => file.path)).toEqual(["api/team/finish.ts", "api/team/extra.ts", "api/team/both.ts", "api/team/steps/a.ts", "api/team/steps/b.ts"]);
    expect(group.selection?.readOnly).toEqual(["team/types.ts"]);
    expect(group.selection?.unreferenced).toEqual(["team/extra.ts"]);
    expect(group.selection?.entries).toEqual(["team/finish.ts", "team/start.ts"]);
    expect(() => data.target("team/types.ts", "single", false)).toThrow("selected module is shared");
    const shared = data.target("team/types.ts", "single", true);
    expect(shared.selection?.entries).toEqual(["other/check.ts", "team/finish.ts", "team/start.ts"]);
    expect(shared.files).toBeUndefined();
    expect(data.target("team/extra.ts", "single", false).selection?.entries).toEqual([]);
  });

  it("finds identical bodies across modules and verifies both callers of a shared extraction", async () => {
    const entry = (name: string, helper: string) => `export function ${name}(n: number) { return ${helper}(n); }`;
    const fn = (name: string) => `function ${name}(n: number) { return n + 1; }`;
    const data = await graph({
      "team/index.ts": 'export { first } from "./first.ts"; export { second } from "./second.ts";',
      "team/first.ts": fn("inc") + entry("first", "inc"),
      "team/second.ts": fn("next") + entry("second", "next")
    });
    const target = data.target("team/first.ts", "namespace", false, { cleanup: false });
    const files = ["first", "second"].map(name => ({ path: "api/team/" + name + ".ts",
      content: 'import { inc } from "./shared/number.ts";' + entry(name, "inc") }));
    const shared = { path: "api/team/shared/number.ts", content: "export " + fn("inc") };
    const draft = moduleDraft(target, { files: [...files, shared], moves: [], deletes: [] });

    expect(target.selection?.modules?.duplicates).toEqual(["team/first.ts#inc = team/second.ts#next"]);
    expect(compareApiBehavior(ts, target, draft)).toEqual([]);
    const review = await reviewModuleGraph(data, target, draft);
    expect(review.errors).toEqual([]);
    expect(review.duplicates.join()).not.toContain("second.ts#next");
    const changed = moduleDraft(target, { files: [...files, { ...shared, content: shared.content.replace("+ 1", "+ 2") }], moves: [], deletes: [] });
    expect(compareApiBehavior(ts, target, changed)).toEqual([expect.stringContaining("first.ts: API behavior differs"), expect.stringContaining("second.ts: API behavior differs")]);
  });

  it("limits a folder to its modules and import updates, rejecting stale references and new cycles", async () => {
    const data = await graph();
    const target = data.target("team/steps/a.ts", { directory: "team/steps" }, false, { cleanup: true });
    expect(target.selection?.modules?.importsOnly).toEqual(["team/start.ts"]);
    expect(() => data.selection("team/steps/a.ts", { directory: "other" })).toThrow("Invalid module directory");
    const move = { from: "api/team/steps/a.ts", to: "api/team/shared/a.ts" };
    const draft = moduleDraft(target, { files: [], moves: [move], deletes: [] });
    expect(draft.layout?.primary).toBe(move.to);
    expect(moduleChanges(target, draft)).toEqual([{ from: move.from, path: move.to, before: sources["team/steps/a.ts"], after: sources["team/steps/a.ts"] }]);
    expect(moduleDraft(target, moduleResponse(target, draft))).toEqual(draft);
    expect((await reviewModuleGraph(data, target, draft)).errors.join()).toContain("team/start.ts still references removed module");
    const cycle = moduleDraft(target, { files: [{ path: move.from, content: 'import "../start.ts";' }], moves: [], deletes: [] });
    expect((await reviewModuleGraph(data, target, cycle)).errors.join()).toContain("New dependency cycle");
    const collision = moduleDraft(target, { files: [{ path: "api/team/extra.ts", content: "export {}" }], moves: [], deletes: [] });
    await expect(reviewModuleGraph(data, target, collision)).rejects.toThrow("Existing module outside");
  });

  it.each([
    [{ deletes: ["api/team/start.ts"] }, "Cannot remove or move"],
    [{ moves: [{ from: "api/team/extra.ts", to: "api/team/start.ts" }] }, "already exists"],
    [{ moves: [{ from: "api/team/extra.ts", to: "api/team/index.ts" }] }, "Invalid supporting file path"],
    [{ files: [{ path: "api/shared/helper.ts", content: "export {}" }] }, "Invalid supporting file path"],
    [{ files: [{ path: "api/common/helper.ts", content: "export {}" }] }, "Invalid supporting file path"],
    [{ files: [{ path: "api/team/../helper.ts", content: "export {}" }] }, "Invalid resource path"]
  ] as const)("rejects operations outside the selection %j", async (actions, reason) => {
    const target = (await graph()).target("team/start.ts", "namespace", false, { cleanup: true });
    expect(() => moduleDraft(target, { files: [], moves: [], deletes: [], ...actions })).toThrow(reason);
  });

  it("allows only explicit cleanup and checks independent modules for top-level effects", async () => {
    const data = await graph({ "lib/a.ts": "export function a() {}", "lib/b.ts": "console.log(1);" });
    const actions = { files: [], moves: [], deletes: ["api/lib/b.ts"] };
    const select = (cleanup: boolean) => data.target("lib/a.ts", { directory: "lib" }, false, { cleanup });
    expect(() => moduleDraft(select(false), actions)).toThrow("Module deletion was not selected");
    const target = select(true);
    expect(compareApiBehavior(ts, target, moduleDraft(target, actions))).toEqual(["Cannot verify side effects of removing api/lib/b.ts."]);
  });

  it.each([
    ["team/work/shared", []],
    ["team/shared", ["Place team/shared/value.ts under api/team/work/shared/ for its callers."]],
    ["team/work", ["Place team/work/value.ts under api/team/work/shared/ for its callers."]]
  ] as const)("checks the nearest shared directory for two nested callers using %s", async (folder, expected) => {
    const data = await graph({ "team/index.ts": 'export { run } from "./run.ts";',
      "team/run.ts": 'import "./work/a.ts"; import "./work/b.ts"; export function run() {}',
      "team/work/a.ts": "export {};", "team/work/b.ts": "export {};" });
    const target = data.target("team/run.ts", "namespace", false, { cleanup: false });
    const files = ["a", "b"].map(name => ({ path: `api/team/work/${name}.ts`, content: `import "dext/api/${folder}/value";` }));
    const draft = moduleDraft(target, { files: [...files, { path: `api/${folder}/value.ts`, content: "export {};" }], moves: [], deletes: [] });

    expect((await reviewModuleGraph(data, target, draft)).errors).toEqual(expected);
  });

  it("moves a helper back to its last consumer without opening up the consumer's entire namespace", async () => {
    const data = await graph({ "team/index.ts": 'export { run } from "./run.ts";',
      "team/run.ts": 'import "../shared/value.ts"; export function run() {}', "shared/value.ts": "export {};" });
    const target = data.target("shared/value.ts", "single", true, { cleanup: false });
    const move = (to: string) => moduleDraft(target, { files: [{ path: "api/team/run.ts",
      content: 'import "./run/value.ts"; export function run() {}' }], moves: [{ from: "api/shared/value.ts", to }], deletes: [] });

    expect((await reviewModuleGraph(data, target, move("api/team/run/value.ts"))).errors).toEqual([]);
    expect(() => move("api/team/other/value.ts")).toThrow("Invalid supporting file path");
  });

  it("uses the shared parent of nested namespaces without granting the API root", async () => {
    const data = await graph({
      "org/a/index.ts": 'export { run } from "./run.ts";', "org/a/run.ts": 'import "./value.ts"; export function run() {}',
      "org/b/index.ts": 'export { run } from "./run.ts";', "org/b/run.ts": 'import "../a/value.ts"; export function run() {}',
      "org/a/value.ts": "export {};"
    });
    const target = data.target("org/a/value.ts", "single", true, { cleanup: false });
    const files = target.files!.map(file => ({ path: file.path, content: 'import "../shared/value.ts"; export function run() {}' }));
    const move = (to: string) => moduleDraft(target, { files, moves: [{ from: "api/org/a/value.ts", to }], deletes: [] });

    expect(target.selection?.modules?.additionalRoots).toEqual(["api/org/shared/"]);
    expect((await reviewModuleGraph(data, target, move("api/org/shared/value.ts"))).errors).toEqual([]);
    expect(() => move("api/shared/value.ts")).toThrow("Invalid supporting file path");
  });

  it("requires two namespaces to reuse a helper in the root shared directory", async () => {
    const data = await graph({
      "team/index.ts": 'export { run } from "./run.ts";',
      "team/run.ts": 'import { value } from "./value.ts"; export function run() { return value; }',
      "team/value.ts": "export const value = 1;",
      "other/index.ts": 'export { read } from "./read.ts";',
      "other/read.ts": 'import { value } from "dext/api/team/value"; export function read() { return value; }'
    });
    const target = data.target("team/value.ts", "single", true, { cleanup: false });
    const prompt = resourcePrompt({ type: "api", scope: "project", target, refactor: "modules" }, "Extract");
    expect(prompt).toContain("api/team/ or api/shared/");
    expect(prompt).not.toContain("api/common/");
    const move = { from: "api/team/value.ts", to: "api/shared/value.ts" };
    const files = target.files!.map(file => ({ ...file, content: file.content.replace("./value.ts", "../shared/value.ts").replace("team/value", "shared/value") }));
    const draft = moduleDraft(target, { files, moves: [move], deletes: [] });
    expect((await reviewModuleGraph(data, target, draft)).errors).toEqual([]);
    expect(compareApiBehavior(ts, target, draft)).toEqual([]);
    const partial = moduleDraft(target, { files: files.slice(0, 1), moves: [move], deletes: [] });
    expect((await reviewModuleGraph(data, target, partial)).errors.join()).toContain("multiple callers");
  });

  it("blocks path removal when a dynamic import in the namespace cannot be resolved", async () => {
    const data = await graph({ "team/index.ts": 'export { run } from "./run.ts";',
      "team/run.ts": "export function run(name: string) { return import(name); }", "team/value.ts": "export const value = 1;" });
    const target = data.target("team/run.ts", "namespace", false, { cleanup: true });
    const draft = moduleDraft(target, { files: [], moves: [], deletes: ["api/team/value.ts"] });
    expect((await reviewModuleGraph(data, target, draft)).errors.join()).toContain("Cannot verify dynamic imports in team/run.ts");
  });

  it("keeps loose helpers in Modules without inventing a public namespace", async () => {
    const data = await graph({ "shared/util.ts": "export function util() {}" });
    expect(data.namespace("shared/util.ts")).toBe(".");
    expect(data.entries.size).toBe(0);
  });

  it.each(["", "export const team = { start };", 'import type { start } from "./start.ts"; export const team = { start };',
    'import { start } from "./start.ts"; export const team = {', 'export type { start } from "./start.ts";'])(
    "does not guess entries from an empty, invalid or type-only index %s", async index => {
      const data = await graph({ "team/index.ts": index, "team/start.ts": "export function start() {}" });
      expect(data.entries.size).toBe(0);
      expect(() => data.target("team/index.ts", "single", false)).toThrow("Select an existing API or module");
    }
  );
});
