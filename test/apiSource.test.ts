import { describe, expect, it, vi } from "vitest";
import { describeApiSource } from "../src/features/dextApi/host/apiSource.js";
import { createApiDataSource, createFileResourceDataSource } from "../src/features/resources/host/resourceEditorProvider.js";
import { buildResourceDefinition, buildResourceList } from "../src/features/resources/presentation/resourceDocuments.js";
import { renderApiDetail, renderApiList } from "../src/features/resources/presentation/apiPanel.js";
import { renderGlobalResources } from "../src/features/resources/presentation/globalResourcesPanel.js";

const commitSource = `import { agent, type AgentResult } from "dext";
throw new Error("Browsing must not execute this module");
/** Split changes into Conventional Commits.
 * @param input - Additional instructions.
 */
export function commit(input = ""): Promise<AgentResult> { return agent({ input }); }`;

describe("file API documentation", () => {
  it("reads types, literal defaults and JSDoc without executing the module", async () => {
    expect(await describeApiSource(commitSource)).toEqual([{
      name: "commit", description: "Split changes into Conventional Commits.",
      api: {
        signature: "commit(input?: string) -> Promise<AgentResult>",
        parameters: [{ name: "input", type: "string", required: false, defaultValue: '""', description: "Additional instructions." }],
        returnType: "Promise<AgentResult>"
      }
    }]);
  });

  it("preserves nested generic/callback types, optional and rest parameters", async () => {
    const [item] = await describeApiSource(`export const map = <T extends { id: string }>(
      callback: (value: T, index: number) => Promise<Map<string, T[]>>,
      options?: { strict: boolean; keys: [string, number] }, ...rest: T[]
    ): Promise<T[]> => callback(rest[0], 0);`);
    expect(item?.api.typeParameters).toBe("<T extends { id: string }>");
    expect(item?.api.parameters).toEqual([
      { name: "callback", type: "(value: T, index: number) => Promise<Map<string, T[]>>", required: true },
      { name: "options", type: "{ strict: boolean; keys: [string, number] }", required: false },
      { name: "...rest", type: "T[]", required: false }
    ]);
    expect(item?.api.returnType).toBe("Promise<T[]>");
  });

  it("documents overloads, local export aliases and default exports without leaking helpers", async () => {
    const result = await describeApiSource(`function helper() {}
      export function run(x: string): string;
      export function run(x: number): number;
      export function run(x: string | number): string | number { return x; }
      const local = (enabled = true): void => {};
      export { local as toggle };
      export default local;
      export { external } from "./other";`);
    expect(result.map(item => item.name)).toEqual(["run", "run", "toggle", "default"]);
    expect(result.slice(0, 2).map(item => item.api.returnType)).toEqual(["string", "number"]);
    expect(result[2]?.api.parameters[0]).toEqual({ name: "enabled", type: "boolean", required: false, defaultValue: "true" });
  });

  it("does not invent types or signatures from function bodies or broken declarations", async () => {
    expect(await describeApiSource("export function broken(input: ): {" )).toEqual([]);
    expect(await describeApiSource("export interface Shape { x: number }; const hidden = () => 3;")).toEqual([]);
    const [item] = await describeApiSource("export default (value = loadSomething()) => value;");
    expect(item?.api.parameters[0]?.type).toBe("unknown");
    expect(item?.api.returnType).toBe("unknown");
  });

  it("uses the same live file metadata and highlighted markup on the Resources page", async () => {
    let content: string | undefined = commitSource;
    const readFile = vi.fn(async () => content);
    const files = createFileResourceDataSource({
      roots: () => ({ project: "/project/.dext" }),
      listFiles: async kind => kind === "api" ? [
        { name: "git.commit", path: "git/commit.ts", scope: "project" },
        { name: "git.index", path: "git/index.ts", scope: "project" }
      ] : [],
      readFile: async entry => entry.path.endsWith("/index.ts") ? 'import { commit } from "./commit.ts"; export const git = { commit };' : readFile(),
      describeApi: describeApiSource
    });
    const fromResources = await files.list(["api"], "");
    const resourcesHtml = renderGlobalResources(buildResourceList({ kind: "api", scope: "project", entries: fromResources, groupBy: "kind" }), { createKinds: ["api"] });
    expect(resourcesHtml).toContain('class="tok-propertyName">input');
    expect(resourcesHtml).toContain('class="tok-typeName">AgentResult');
    const id = fromResources[0]!.id;
    const file = (await files.definition(id))!;
    const detail = renderApiDetail(buildResourceDefinition(file.entry, file.content));
    expect(detail).toContain("<h3>Parameters</h3>");
    expect(detail).toContain("<h3>Returns</h3>");
    expect(detail).toContain("Additional instructions.");
    expect(detail).toContain('class="tok-keyword">export');
    expect(detail).toContain('class="tok-string">&quot;dext&quot;');
    expect(await files.list(["api"], "AgentResult")).toHaveLength(1);
    readFile.mockClear();
    await files.list(["skill", "rule", "mcp"], "");
    expect(readFile).not.toHaveBeenCalled();
    content = "export function commit(count = 2): number { return count; }";
    expect((await files.list(["api"], ""))[0]?.api?.returnType).toBe("number");
    expect((await files.definition(id))?.entry.api?.parameters[0]?.name).toBe("count");
    content = undefined;
    expect((await files.list(["api"], ""))[0]?.api).toBeUndefined();
    expect(await files.definition(id)).toBeUndefined();
  });

  it("leaves file APIs out of the built-in Dext page", async () => {
    const apis = createApiDataSource({ methods: () => [
      { id: "ask", kind: "command", source: "builtin", title: "Ask", description: "Ask", input: [], output: { kind: "ask" } },
      { id: "git.commit", kind: "command", source: "project", title: "Commit", description: "Commit", input: [], output: { kind: "ask" } }
    ] });
    const entries = await apis.list(["api"], "");
    expect(entries.map(entry => entry.name)).toEqual(["ask"]);
    const html = renderApiList(buildResourceList({ kind: "api", scope: "builtin", entries }));
    expect(html).toContain('data-resource-open="api:global:ask.ts"');
    const builtin = (await apis.definition("api:global:ask.ts"))!;
    expect(renderApiDetail(buildResourceDefinition(builtin.entry, builtin.content))).not.toContain('class="resource-source-heading"');
  });

  it("lists only callable exports registered by the namespace index", async () => {
    const sources: Record<string, string> = {
      "dev/index.ts": 'import { feat } from "./feat.ts"; import { other } from "./other.ts"; export const dev = { feat };',
      "dev/other.ts": "export function other() {}",
      "dev/feat.ts": "export async function feat(): Promise<void> {} export function hidden() {}",
      "dev/types.ts": "export interface Shape { x: number }",
      "dev/teambition.ts": "export function needsNoteImages(note: string): boolean { return false; }"
    };
    const files = createFileResourceDataSource({
      roots: () => ({ project: "/project/.dext" }),
      listFiles: async kind => kind === "api"
        ? Object.keys(sources).map(path => ({ name: path.slice(0, -3).replaceAll("/", "."), path, scope: "project" as const }))
        : [],
      readFile: async entry => sources[entry.path],
      describeApi: describeApiSource
    });
    expect((await files.list(["api"], "")).map(entry => entry.name)).toEqual(["dev.feat"]);
    expect(await files.list(["api"], "hidden")).toEqual([]);
    expect(await files.list(["api"], "other")).toEqual([]);
    const entries = await files.list(["api"], "", undefined, { scope: "project" });
    const html = renderGlobalResources(buildResourceList({ kind: "api", scope: "project", entries, groupBy: "kind" }), { createKinds: ["api"] });
    expect(html).toContain("Modules (3)");
    expect(html).toContain("dext.refactorNamespace");
    expect(html).toContain("dext.apiReferences");
    expect(html.match(/data-resource-search-text=/g)).toHaveLength(1);
  });

  it("renders every exported signature and escapes source markup", async () => {
    const content = 'export function first(): string { return "<script>alert(1)</script>"; } export const second = (x: number): number => x;';
    const apiFunctions = await describeApiSource(content);
    const entry = { id: "api:project:tools.ts", kind: "api" as const, scope: "project" as const, name: "tools", path: "tools.ts", group: ".", source: { kind: "project" as const, label: "Project" }, apiFunctions, api: apiFunctions[0]!.api };
    const html = renderApiDetail(buildResourceDefinition(entry, content));
    expect(html.match(/<h3>Parameters<\/h3>/g)).toHaveLength(2);
    expect(html).toContain('class="tok-function">first');
    expect(html).toContain('class="tok-function">second');
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;");
  });
});
