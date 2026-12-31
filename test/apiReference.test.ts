import { UI_COMPONENTS as builders } from "../src/shared/ui/api/uiComponents.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { brotliCompressSync } from "node:zlib";
import { createApiReferenceSource, parseApiReference, type ApiReferenceCatalog } from "../src/features/dextApi/host/apiReference.js";
import { createApiDataSource, createFileResourceDataSource, apiReferenceEntries } from "../src/features/resources/host/resourceEditorProvider.js";
import { buildResourceList, renderResourceDefinition, renderResourceList } from "../src/features/resources/presentation/resourceDocuments.js";
import { ResourceBrowserProvider } from "../src/features/resources/host/resourceBrowserProvider.js";
import { BUILTIN_METHODS } from "../src/features/dextApi/domain/builtins.js";
import { EditorTabManager, type EditorTabCallbacks, type EditorTabPanelHandle } from "../src/platform/editor-tabs/editorTabManager.js";
import { EditorTabRestorer } from "../src/platform/editor-tabs/editorTabSerializer.js";
import type { SidebarState } from "../src/platform/webviewProtocol.js";

class FakePanel implements EditorTabPanelHandle {
  html = "";
  dispose(): void {}
  reveal(): void {}
  setHtml(html: string): void { this.html = html; }
}

class FakeHost {
  readonly created: Array<{ key: string; panel: FakePanel; callbacks: EditorTabCallbacks }> = [];
  createPanel(descriptor: { key: string }, callbacks: EditorTabCallbacks): EditorTabPanelHandle {
    const panel = new FakePanel();
    this.created.push({ key: descriptor.key, panel, callbacks });
    return panel;
  }
}

const catalog = (): ApiReferenceCatalog => ({
  version: 1,
  typescript: "5.9.3",
  modules: [
    {
      id: "node:path",
      family: "node",
      name: "path",
      documentation: "Utilities for working with file and directory paths.",
      members: [
        {
          name: "join",
          kind: "function",
          signature: "join(...paths: string[]): string",
          documentation: "Joins all given path segments together.",
          params: [{ name: "paths", text: "The path segments to join." }],
          returns: "The joined path."
        },
        {
          name: "PlatformPath",
          kind: "interface",
          signature: "interface PlatformPath",
          members: [{ name: "sep", kind: "variable", signature: "sep: string", deprecated: "Use the exported constant." }]
        }
      ]
    },
    {
      id: "js.JSON",
      family: "js",
      name: "JSON",
      members: [{
        name: "JSON",
        kind: "namespace",
        signature: "namespace JSON",
        documentation: "An intrinsic object that converts values to and from JSON.",
        members: [{
          name: "parse",
          kind: "function",
          signature: "parse(text: string): any",
          documentation: "Parses a JSON string.",
          example: 'JSON.parse("{}")'
        }]
      }]
    }
  ]
});

/** A sidebar state with one built-in API, so the data source can be exercised
 * without a workspace. */
function state(): SidebarState {
  return {
    methods: [{ id: "ask", title: "Ask", description: "Ask something.", kind: "command", source: "builtin", input: [], output: { kind: "ask" } }],
    diagnostics: [],
    mcpServers: [],
    globalDiagnostics: [],
    resourceRoots: {},
    agentProfiles: [],
    agentSelection: { profileId: "codex", model: "" },
    settings: {}
  } as unknown as SidebarState;
}

const teardown: string[] = [];
afterEach(async () => {
  for (const directory of teardown.splice(0)) await rm(directory, { recursive: true, force: true });
});

describe("API reference catalog", () => {
  it("parses a catalog and rejects a truncated, future or malformed one", () => {
    expect(parseApiReference(JSON.stringify(catalog()))?.modules).toHaveLength(2);
    expect(parseApiReference("not json")).toBeUndefined();
    expect(parseApiReference(JSON.stringify({ ...catalog(), version: 99 }))).toBeUndefined();
    expect(parseApiReference(JSON.stringify({ version: 1, modules: [] }))).toBeUndefined();
    // A module whose members are unusable is dropped rather than shown empty.
    const broken = { version: 1, modules: [{ id: "node:path", family: "node", name: "path", members: [{ name: "join", kind: "function" }] }] };
    expect(parseApiReference(JSON.stringify(broken))).toBeUndefined();
    const mixed = { version: 1, modules: [
      { id: "node:path", family: "node", name: "path", members: [{ name: "join", kind: "function", signature: "join(): string" }] },
      { id: "js.JSON", family: "javascript", name: "JSON", members: [{ name: "JSON", kind: "namespace", signature: "namespace JSON" }] },
      { id: "js.Math", family: "js", name: "Math", members: [] }
    ] };
    expect(parseApiReference(JSON.stringify(mixed))?.modules.map((module) => module.id)).toEqual(["node:path"]);
  });

  it("lists one entry per module, grouped as node or js and read-only", () => {
    const entries = apiReferenceEntries(catalog());
    expect(entries.map((entry) => [entry.group, entry.name, entry.displayName])).toEqual([
      ["node", "node:path", "path"],
      ["js", "js.JSON", "JSON"]
    ]);
    expect(new Set(entries.map((entry) => entry.id)).size).toBe(2);
    for (const entry of entries) {
      expect(entry.kind).toBe("api");
      expect(entry.reference).toBeDefined();
      // A reference is a declaration, not a resource file: nothing to open or run.
      expect(entry.source).toEqual({ kind: "directory" });
      expect(entry.api).toBeUndefined();
    }
    expect(entries[0]!.description).toBe("Utilities for working with file and directory paths.");
    // A module with one member needs no count: its row shows that declaration.
    expect(entries[1]!.description).toBeUndefined();
    expect(apiReferenceEntries(undefined)).toEqual([]);
  });

  it("shows node and js as their own groups beside Top level", () => {
    const document = buildResourceList({ kind: "api", scope: "global", entries: apiReferenceEntries(catalog()) });
    const html = renderResourceList(document, { apiTree: true });
    expect(html).toMatch(/data-resource-node="node"[\s\S]*>path</);
    expect(html).toMatch(/data-resource-node="js"[\s\S]*>JSON</);
    // A member is searchable even though the row is the module that documents it.
    expect(html).toMatch(/data-resource-search-text="js\.JSON[^"]*parse/);
    // A reference row carries the highlighted declarations a callable row shows.
    expect(html).toContain('class="resource-entry-signature"><span class="tok-function">parse</span>(<span class="tok-propertyName">text</span>: <span class="tok-typeName">string</span>): <span class="tok-typeName">any</span>');
    expect(html).toContain('class="tok-typeName">string</span>');
    const top = html.slice(html.indexOf('data-resource-node="."'), html.indexOf('data-resource-node="js"'));
    expect(top).not.toContain("node:path");
  });

  it("escapes declaration text inside nested reference members and parameter lists", () => {
    const entry = apiReferenceEntries(catalog())[0]!;
    const member = entry.reference!.members[1]!.members![0]!;
    const nested = { ...member, name: 'a"b', params: [{ name: "<x>", text: "<img src=x>" }], returns: "A & B" };
    const reference = { ...entry.reference!, members: [{ ...entry.reference!.members[1]!, members: [nested] }] };

    const html = renderResourceDefinition({ entry: { ...entry, reference }, content: "", source: entry.source });

    expect(html).toContain('data-resource-member="a&quot;b"');
    expect(html).toContain("<dt><code>&lt;x&gt;</code></dt><dd>&lt;img src=x&gt;</dd>");
    expect(html).toContain("A &amp; B");
    expect(html).not.toContain("<img");
  });

  it("renders every member's own signature and JSDoc on the detail page", () => {
    const entry = apiReferenceEntries(catalog())[0]!;
    const html = renderResourceDefinition({ entry, content: "", source: entry.source });
    /** The page's text without its token spans, so a signature reads as declared. */
    const text = (page: string) => page.replace(/<[^>]+>/g, "");
    expect(html).toContain('<code>node:path</code>');
    expect(html).toContain('data-resource-copy="node:path"');
    // Members are grouped, and each one carries the declaration's signature and docs.
    expect(html).toContain("Functions");
    expect(text(html)).toContain("join(...paths: string[]): string");
    expect(text(html)).toContain("interface PlatformPath");
    expect(text(html)).toContain("sep: string");
    // The signature is coloured by the same lexical highlighter as the source preview,
    // and a declaration also colours its name and parameters.
    expect(html).toContain('<code class="resource-api-member-signature"><span class="tok-keyword">interface</span> <span class="tok-typeName">PlatformPath</span></code>');
    expect(html).toContain('<code class="resource-api-member-signature"><span class="tok-function">join</span>(...<span class="tok-propertyName">paths</span>: <span class="tok-typeName">string</span>[]): <span class="tok-typeName">string</span></code>');
    expect(html).toContain("Joins all given path segments together.");
    expect(html).toContain("The path segments to join.");
    expect(html).toContain("The joined path.");
    expect(html).toContain("Deprecated");
    // The nested namespace of a global is expanded, and an example is kept as code.
    const jsonEntry = apiReferenceEntries(catalog())[1]!;
    const json = renderResourceDefinition({ entry: jsonEntry, content: "", source: jsonEntry.source });
    expect(json).toContain("An intrinsic object that converts values to and from JSON.");
    expect(text(json)).toContain("parse(text: string): any");
    expect(json).toContain("JSON.parse(&quot;{}&quot;)");
    // A reference has no Dext call to insert and no source file to show.
    expect(html).not.toContain("insertResourceReference");
    expect(html).not.toContain("Source</h3>");
  });

  it("reads the catalog once and keeps a missing one absent without caching the failure", async () => {
    const directory = await mkdtemp(join(tmpdir(), "dext-api-reference-"));
    teardown.push(directory);
    const file = join(directory, "api-reference.json");
    await writeFile(file, JSON.stringify(catalog()), "utf8");
    const source = createApiReferenceSource(file);
    expect((await source())?.modules).toHaveLength(2);
    // A second read is served from the cache, so a rewritable file cannot change it.
    await writeFile(file, JSON.stringify({ version: 1, modules: [] }), "utf8");
    expect((await source())?.modules).toHaveLength(2);

    const missing = createApiReferenceSource(join(directory, "absent.json"));
    expect(await missing()).toBeUndefined();
    // The absent file is retried: the next build's catalog is picked up.
    await writeFile(join(directory, "absent.json"), JSON.stringify(catalog()), "utf8");
    expect((await missing())?.modules).toHaveLength(2);
  });

  it("reads the brotli catalog the VSIX ships", async () => {
    const directory = await mkdtemp(join(tmpdir(), "dext-api-reference-"));
    teardown.push(directory);
    const file = join(directory, "api-reference.json.br");
    await writeFile(file, brotliCompressSync(Buffer.from(JSON.stringify(catalog()), "utf8")));
    const source = createApiReferenceSource(file);
    expect((await source())?.modules.map((module) => module.id)).toEqual(["node:path", "js.JSON"]);

    const corrupt = join(directory, "corrupt.json.br");
    await writeFile(corrupt, Buffer.from("not brotli"));
    expect(await createApiReferenceSource(corrupt)()).toBeUndefined();
  });

  it("adds the reference to the Dext page and returns its definition without a file read", async () => {
    const dataSource = createApiDataSource({ methods: () => state().methods, reference: async () => catalog() });
    const listed = await dataSource.list(["api"], "");
    expect(listed.map((entry) => entry.name)).toContain("node:path");
    expect(await dataSource.list(["api"], "json")).toHaveLength(1);
    const document = await dataSource.definition("api:global:node:path.json");
    expect(document?.entry.reference?.id).toBe("node:path");
    expect(document?.content).toBe("");

    // Without the catalog the page lists the callable APIs alone.
    const without = createApiDataSource({ methods: () => state().methods });
    expect((await without.list(["api"], "")).map((entry) => entry.name)).toEqual(["ask"]);
  });

  it("groups resource operations under api and labels the creation destination optional", async () => {
    const dataSource = createApiDataSource({ methods: () => BUILTIN_METHODS.map(method => ({ ...method, source: "builtin" })) });
    const entries = await dataSource.list(["api"], "");
    expect(entries.filter(entry => entry.group === "api").map(entry => entry.name).sort()).toEqual([
      "api.check", "api.create", "api.delete", "api.edit", "api.flow", "api.format", "api.list", "api.refactor", "api.references", "api.verify"
    ]);
    const create = entries.find(entry => entry.name === "api.create")!;
    expect(create.api?.parameters).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "type", required: false, defaultValue: '"api"' }),
      expect.objectContaining({ name: "scope", required: false, defaultValue: '"project"' })
    ]));
  });

  it("keeps Resources file-only while the Dext page lists built-in contracts and references", async () => {
    const methods = vi.fn(() => [
      ...state().methods,
      { ...state().methods[0]!, id: "mcp.files.read", source: "project" as const }
    ]);
    const reference = vi.fn(async () => catalog());
    const readFile = vi.fn(async () => "export function ask() {}");
    const files = createFileResourceDataSource({
      roots: () => ({ global: "/global", project: "/project/.dext" }),
      listFiles: async kind => kind === "api" ? [
        { name: "ask", path: "ask.ts", scope: "global" },
        { name: "git.commit", path: "git/commit.ts", scope: "project" }
      ] : [],
      readFile
    });
    const apis = createApiDataSource({ methods, reference });
    expect((await files.list(["api"], "")).map(entry => entry.id)).toEqual([
      "api:global:ask.ts", "api:project:git/commit.ts"
    ]);
    expect((await files.definition("api:global:ask.ts"))?.content).toContain("export function ask");
    expect(methods).not.toHaveBeenCalled();
    expect(reference).not.toHaveBeenCalled();
    readFile.mockClear();
    const listed = await apis.list(["api"], "");
    // A builtin contract and the declarations beside it, never a file API or a project MCP tool.
    expect(listed.map(entry => entry.name)).toEqual(["ask", "node:path", "js.JSON"]);
    expect((await apis.definition("api:global:ask.ts"))?.entry.source.path).toBeUndefined();
    expect(readFile).not.toHaveBeenCalled();
    expect(await apis.definition("api:project:git/commit.ts")).toBeUndefined();
  });

  it("shows ui.render in the existing ui group and documents the recursive node types in its detail", async () => {
    const method = BUILTIN_METHODS.find((entry) => entry.id === "ui.render")!;
    const dext = [
      { name: "UiNode", kind: "type", signature: 'type UiNode = { type: "Trace"; children: UiTraceLine[] };' },
      { name: "UiTable", kind: "type", signature: "type UiTable = { columns: UiTableColumn[]; pagination?: UiTablePage };",
        example: "await ui.open(interactiveTable)" },
      { name: "UiTableColumn", kind: "type", signature: "type UiTableColumn = { key: string };" },
      { name: "UiTablePage", kind: "type", signature: "type UiTablePage = { pageSize: number };" },
      { name: "UiTraceLine", kind: "type", signature: "type UiTraceLine = { children: UiTraceLineChild[] };" },
      { name: "UiTraceLineChild", kind: "type", signature: 'type UiTraceLineChild = { type: "Text"; text: string };' }
    ] as const;
    const apis = createApiDataSource({
      methods: () => [{ ...method, source: "builtin" }],
      reference: async () => ({ ...catalog(), dext })
    });
    const [entry] = await apis.list(["api"], "");
    expect(entry).toMatchObject({
      name: "ui.render", group: "ui", api: { returnType: "UiRenderView", parameters: [{ name: "nodes", type: "list[ui.Node]" }] }
    });
    const detail = (await apis.definition(entry!.id))!;
    const html = renderResourceDefinition({ ...detail, source: detail.entry.source });
    expect(html).toContain("insertResourceReference");
    expect(html).toContain("<h3>Parameters</h3>");
    expect(detail.entry.apiTypes?.find(type => type.name === "UiTable")).not.toHaveProperty("example");
    expect(dext[1].example).toBe("await ui.open(interactiveTable)");
    for (const type of dext) {
      expect(html).toContain(`data-resource-member="${type.name}"`);
      expect(html.replace(/<[^>]+>/g, "").replaceAll("&quot;", '"')).toContain(type.signature);
    }
  });

  it("copies a specifier through the host rather than the Webview clipboard", async () => {
    const host = new FakeHost();
    const manager = new EditorTabManager(host);
    const copyText = vi.fn();
    const provider = new ResourceBrowserProvider({
      manager,
      restorer: new EditorTabRestorer(manager),
      dataSource: createApiDataSource({ methods: () => state().methods, reference: async () => catalog() }),
      scope: "project",
      copyText
    });
    await provider.handleMessage(provider.listTabKey, { type: "resourceCopy", text: "node:path", viewState: { query: "", scrollTop: 0 } });
    expect(copyText).toHaveBeenCalledWith("node:path");
  });

  // The shipped catalog is a build artifact (dist/ is not committed), so a
  // checkout that has not been built yet skips this; `npm run check`'s
  // `generateApiReference --check` proves the built file still matches.
  it.skipIf(!existsSync(join(process.cwd(), "dist", "api-reference.json")))("documents the shipped catalog from the declarations", async () => {
    const text = await readFile(join(process.cwd(), "dist", "api-reference.json"), "utf8");
    const shipped = parseApiReference(text);
    expect(shipped).toBeDefined();
    const ids = new Set(shipped!.modules.map((module) => module.id));
    for (const id of ["node:path", "node:fs", "node:fs/promises", "js.JSON", "js.Array"]) expect(ids).toContain(id);
    const module = (id: string) => shipped!.modules.find((candidate) => candidate.id === id)!;
    const joinMember = module("node:path").members.find((member) => member.name === "join")!;
    expect(joinMember.signature).toContain("join(");
    expect(joinMember.documentation).toBeTruthy();
    const json = module("js.JSON").members[0]!;
    const parse = json.members!.find((member) => member.name === "parse")!;
    expect(parse.signature).toContain("parse(");
    expect(parse.documentation).toBeTruthy();
    expect(module("js.Array").members[0]!.members!.some((member) => member.name === "map")).toBe(true);
    const ui = shipped!.dext?.find((member) => member.name === "ui");
    expect(ui?.members?.find(member => member.name === "show")?.signature).toContain("Promise<UiShowResult<T>>");
    expect(shipped!.dext?.map(type => type.name)).not.toContain("UiSubmission");
    expect(shipped!.dext?.map(type => type.name)).not.toContain("UiLiveHandle");
    const components = ui?.members?.filter(member => /^[A-Z]/.test(member.name)) ?? [];
    expect(ui?.members?.find(member => member.name === "motion")?.signature).toContain("UiMotion<K>");
    expect(ui?.members?.find(member => member.name === "field")?.signature).toContain("field(name: string): UiFieldReference");
    expect(components.map(member => member.name).sort()).toEqual(Object.keys(builders).sort());
    for (const member of components) expect(member.documentation, member.name).toBeTruthy();
    expect(ui?.members?.find((member) => member.name === "render")).toMatchObject({
      signature: "render(node: UiNode): Promise<UiRenderView>\nrender(options: { nodes: UiNode[]; }): Promise<UiRenderView>"
    });
    const nodes = shipped!.dext?.find((member) => member.name === "UiNode");
    expect(nodes?.signature).toContain("UiTraceLine");
    expect(nodes?.signature).toContain("UiTooltip");
    expect(nodes?.signature).not.toContain("UiSlider");
    expect(shipped!.dext?.find((member) => member.name === "UiTrace")?.signature).toContain("children: UiTraceLine[]");
    const apis = createApiDataSource({
      methods: () => BUILTIN_METHODS.map((method) => ({ ...method, source: "builtin" })),
      reference: async () => shipped
    });
    const open = (await apis.definition("api:global:ui/open.ts"))!;
    expect(open.entry.api?.signature).toContain("ui.open<const T extends UiSurface>(view: T, handlers?: UiOpenHandlers<T>): Promise<UiOpenView<T>>");
    expect(open.entry.apiExample).toContain("await view.closed");
    expect(open.entry.apiExample).toContain("controls.setErrors");
    expect(open.entry.apiTypes?.find(type => type.name === "UiChangeEvent")?.example).toContain("await controls.updateFields");
    expect(open.entry.apiTypes?.find(type => type.name === "UiTable")?.example).toContain("await view.validateField");
    expect(open.entry.apiTypes?.find(type => type.name === "UiComponentEvent")?.example).toContain("await view.updateComponent");
    expect(open.entry.apiTypes?.map(type => type.name)).toEqual(expect.arrayContaining(["UiFieldUpdates", "UiFieldPatch", "UiOpenResult", "UiOpenAction"]));
    expect(open.entry.apiTypes?.find(type => type.name === "UiOpenControls")?.signature).toContain("setErrors(errors: UiFieldErrors<T>)");
    expect(open.entry.apiTypes?.map(type => type.name)).toEqual(expect.arrayContaining(["UiView", "UiOpenView", "UiOpenHandlers", "UiOpenAction", "UiValues"]));
    const show = (await apis.definition("api:global:ui/show.ts"))!;
    expect(show.entry.apiExample).toContain("ui.show(ui.Dialog(");
    expect(show.entry.apiExample).toContain("ui.Video(");
    expect(show.entry.apiTypes?.map(type => type.name)).toEqual(expect.arrayContaining(["UiNumberInput", "UiPasswordInput", "UiSearchInput", "UiMenu", "UiSwitch", "UiSlider", "UiEditor", "UiControl", "UiButton", "UiSurface", "UiShowResult"]));
    const detail = (await apis.definition("api:global:ui/render.ts"))!;
    const html = renderResourceDefinition({ ...detail, source: detail.entry.source });
    expect(html).toContain("omit undefined object properties");
    expect(show.entry.description).toContain("omit undefined object properties");
    expect(open.entry.description).toContain("Use null in updateField or setValues");
    const displayNames = ["Grid", "Box", "Card", "ScrollArea", "Tree", "List", "Pagination", "KeyValue", "Popover", "Drawer",
      "Toast", "Skeleton", "Diff", "FileTree", "TerminalOutput", "Flex", "FlexItem", "Toolbar", "Disclosure", "Tabs", "Tab", "Table", "Progress", "Tooltip", "Image", "Video", "Canvas", "CanvasShape", "CanvasRect", "Stack", "Inline", "Section", "Empty", "Trace", "TraceLine", "TraceIcon", "TraceTitle", "TraceDescription",
      "Text", "Markdown", "Code", "CodeBlock", "Separator", "Badge", "Spinner", "Loading", "Alert"];
    for (const name of [...displayNames.map((node) => `Ui${node}`), "UiNode", "UiLayoutChild", "UiTraceLineChild", "UiGap"]) {
      expect(html).toContain(`data-resource-member="${name}"`);
      expect(html).toContain(`href="#ui-type-${name}"`);
    }
    expect(html.replace(/<[^>]+>/g, "")).toContain("children: UiTraceLineChild[]");
    expect(html).toContain('Defaults to &quot;sm&quot;.');
    for (const candidate of shipped!.modules) expect(candidate.members.length).toBeGreaterThan(0);
  });
});
