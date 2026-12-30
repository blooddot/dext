import { describe, expect, it, vi } from "vitest";
import { ResourceBrowserProvider } from "../src/features/resources/host/resourceBrowserProvider.js";
import { createApiDataSource } from "../src/features/resources/host/resourceEditorProvider.js";
import { BUILTIN_METHODS } from "../src/features/dextApi/domain/builtins.js";
import { EditorTabManager, type EditorTabCallbacks, type EditorTabPanelHandle } from "../src/platform/editor-tabs/editorTabManager.js";
import { EditorTabRestorer } from "../src/platform/editor-tabs/editorTabSerializer.js";
import type { ResourceEditorDataSource, ResourceEntry } from "../src/features/resources/contracts/resourceDocuments.js";

class FakePanel implements EditorTabPanelHandle {
  html = "";
  revealed = 0;
  dispose(): void {}
  reveal(): void { this.revealed += 1; }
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

const apiEntry = (name: string): ResourceEntry => ({
  id: `api:project:${name}`, kind: "api", scope: "project", name, path: `${name}.ts`, group: ".",
  source: { kind: "project", path: `.dext/api/${name}.ts` }
});

const dataSource = (): ResourceEditorDataSource => ({
  list: async (_kind, query) => [apiEntry("Task.Query"), apiEntry("User.Get")].filter((entry) => !query || entry.name.toLowerCase().includes(query.toLowerCase())),
  definition: async (id) => id === "api:project:Task.Query"
    ? { entry: apiEntry("Task.Query"), content: "export async function Query(): Promise<AskResult> { ... }" }
    : undefined
});

const setup = () => {
  const host = new FakeHost();
  const manager = new EditorTabManager(host);
  const restorer = new EditorTabRestorer(manager);
  return { host, manager, restorer };
};

describe("Resources editor tab", () => {
  it("runs checks through Code and refreshes the resource list without a second scan for findings", async () => {
    const { host, manager, restorer } = setup();
    const files = dataSource();
    const list = vi.spyOn(files, "list");
    const onCommand = vi.fn();
    const provider = new ResourceBrowserProvider({ manager, restorer, dataSource: files, scope: "project", onCommand });
    await provider.showList();

    await provider.handleMessage(provider.listTabKey, { type: "resourceCommand", command: "dext.checkNamespace", path: "Task" });

    expect(host.created[0]!.panel.html).toContain('data-resource-command="dext.listResources"');
    expect(onCommand).toHaveBeenCalledWith("dext.checkNamespace", { scope: "project", path: "Task" });
    expect(list).toHaveBeenLastCalledWith(["api", "mcp", "rule", "skill"], "", undefined, { scope: "project", checkNamespace: "Task" });
  });

  it("checks only the current API scope and opens a single check in the detail page", async () => {
    const { host, manager, restorer } = setup();
    const files = dataSource();
    const list = vi.spyOn(files, "list");
    const provider = new ResourceBrowserProvider({ manager, restorer, dataSource: files, scope: "project" });
    await provider.showList();
    const panel = host.created[0]!.panel;
    for (const action of ["checkApis", "checkApi", "refactorApi"]) {
      expect(panel.html).toContain(`data-resource-command="dext.${action}"`);
    }
    expect(panel.html).not.toContain("formatApi");
    expect(panel.html).toContain("resource-scope-switch");
    await provider.handleMessage(provider.listTabKey, { type: "resourceCommand", command: "dext.checkApis" });
    expect(list).toHaveBeenLastCalledWith(["api", "mcp", "rule", "skill"], "", "project", { scope: "project" });
    await provider.handleMessage(provider.listTabKey, { type: "resourceCommand", command: "dext.checkNamespace", path: "Task" });
    expect(list).toHaveBeenLastCalledWith(["api", "mcp", "rule", "skill"], "", "project", { scope: "project", checkNamespace: "Task" });
    await provider.handleMessage(provider.listTabKey, { type: "resourceCommand", command: "dext.checkApi", id: "api:project:Task.Query" });
    expect(panel.html).toContain("resource-definition");
    expect(panel.html).not.toContain("resource-scope-switch");
    expect(panel.html).not.toContain("formatApi");
    const header = panel.html.match(/<header[^>]*class="resource-toolbar"[^>]*>[\s\S]*?<\/header>/)?.[0] ?? "";
    expect([...header.matchAll(/data-resource-command="dext\.(\w+)"/g)].map(match => match[1])).toEqual([
      "openResourceSource", "editResourceDocument", "refactorApi", "apiFlow"
    ]);
    await provider.handleMessage(provider.listTabKey, { type: "resourceNavigate", direction: "back" });
    expect(panel.html).toContain("resource-scope-switch");
  });

  it("opens the guide only from UI Kit and ignores any supplied path or editor content", async () => {
    const { manager, restorer } = setup();
    const openUiGuide = vi.fn();
    const provider = new ResourceBrowserProvider({ manager, restorer, dataSource: dataSource(), scope: "project", openUiGuide });
    const { key } = await provider.showList();
    const request = { type: "resourceGalleryAction", requestId: "1", action: "guide", path: "other.md", code: "invalid" };

    await provider.handleMessage(key, request);
    expect(openUiGuide).not.toHaveBeenCalled();
    await provider.handleMessage(key, { type: "resourceOpen", id: "ui:gallery" });
    await provider.handleMessage(key, request);

    expect(openUiGuide).toHaveBeenCalledExactlyOnceWith();
  });

  it("validates edited UI Kit code before copying or inserting and ignores stale actions", async () => {
    const { host, manager, restorer } = setup();
    const copyText = vi.fn(), insertExample = vi.fn(), postMessage = vi.fn();
    const provider = new ResourceBrowserProvider({ manager, restorer, dataSource: dataSource(), scope: "project", copyText, insertExample });
    const { key } = await provider.showList();
    const panel = host.created[0]!.panel;
    expect(panel.html).toContain('data-resource-open="ui:gallery"');
    Object.assign(panel, { postMessage });
    await provider.handleMessage(key, { type: "resourceOpen", id: "ui:gallery" });
    expect(postMessage).toHaveBeenLastCalledWith({ type: "resourcePage", html: expect.stringContaining("data-ui-gallery") });
    const snippet = 'await ui.render(ui.Progress({ label: "Build", value: 79 }));';
    const code = 'import { ui } from "dext";\n\n' + snippet;
    const request = { type: "resourceGalleryAction", requestId: "1", action: "copy", code };

    await provider.handleMessage(key, request);
    expect(copyText).toHaveBeenCalledWith(code);
    expect(postMessage).toHaveBeenLastCalledWith({ type: "resourceGalleryResult", requestId: "1", ok: true });
    await provider.handleMessage(key, { ...request, action: "insert" });
    expect(insertExample).toHaveBeenCalledWith(code, snippet);
    await provider.handleMessage(key, { ...request, code: code.replace("79", "-1") });
    expect(postMessage).toHaveBeenLastCalledWith({ type: "resourceGalleryResult", requestId: "1", ok: false });
    await provider.handleMessage(key, { ...request, code: code + " runSomething();" });
    await provider.handleMessage(key, { type: "resourceNavigate", direction: "home" });
    expect(postMessage).toHaveBeenLastCalledWith({ type: "resourcePage", html: expect.stringContaining("resource-panel") });
    await provider.handleMessage(key, request);
    expect(copyText).toHaveBeenCalledTimes(1);
  });

  it("keeps UI Kit independent of scope requests and restores the originating resource list", async () => {
    const { host, manager, restorer } = setup();
    const source = dataSource();
    const list = vi.spyOn(source, "list");
    const provider = new ResourceBrowserProvider({ manager, restorer, dataSource: source, scope: "project" });
    const { key } = await provider.showList();
    const panel = host.created[0]!.panel;
    await provider.handleMessage(key, { type: "resourceScope", scope: "global" });
    await provider.handleMessage(key, { type: "resourceOpen", id: "ui:gallery", viewState: { query: "review", scrollTop: 91 } });
    expect(panel.html).toContain("data-ui-gallery");
    expect(panel.html).not.toContain("resource-scope-switch");
    const render = vi.spyOn(panel, "setHtml");

    await provider.handleMessage(key, { type: "resourceScope", scope: "global" });
    await provider.handleMessage(key, { type: "resourceScope", scope: "builtin" });

    expect(render).not.toHaveBeenCalled();
    expect(list).toHaveBeenCalledTimes(2);
    expect(provider.currentScope).toBe("global");
    await provider.handleMessage(key, { type: "resourceNavigate", direction: "home" });
    expect(panel.html).toContain('data-resource-scope="global" class="is-active"');
    expect(panel.html).toContain('data-resource-search value="review"');
    expect(panel.html).toContain('data-resource-scroll="91"');
  });

  it("returns from UI Kit to the open resource detail, then to its list", async () => {
    const { host, manager, restorer } = setup();
    const provider = new ResourceBrowserProvider({ manager, restorer, dataSource: dataSource(), scope: "project" });
    const { key } = await provider.showList("Task");
    await provider.showDetail("api:project:Task.Query");
    await provider.handleMessage(key, { type: "resourceOpen", id: "ui:gallery", viewState: { scrollTop: 120 } });

    await provider.handleMessage(key, { type: "resourceNavigate", direction: "home" });
    const panel = host.created[0]!.panel;
    expect(panel.html).toContain('aria-current="page">Task.Query');
    expect(panel.html).toContain('data-resource-scroll="120"');
    await provider.handleMessage(key, { type: "resourceNavigate", direction: "home" });
    expect(panel.html).toContain('data-resource-search value="Task"');
  });

  it("keeps the visible scope when selected again during a pending switch", async () => {
    const { host, manager, restorer } = setup();
    const provider = new ResourceBrowserProvider({ manager, restorer, dataSource: dataSource(), scope: "project" });
    await provider.showList();
    const panel = host.created[0]!.panel;
    const postMessage = vi.fn();
    Object.assign(panel, { postMessage });
    const render = vi.spyOn(panel, "setHtml");

    const pending = provider.handleMessage(provider.listTabKey, { type: "resourceScope", scope: "global" });
    await provider.handleMessage(provider.listTabKey, { type: "resourceScope", scope: "project" });
    await pending;
    expect(provider.currentScope).toBe("project");
    expect(postMessage).not.toHaveBeenCalled();

    await provider.handleMessage(provider.listTabKey, { type: "resourceScope", scope: "global" });
    expect(postMessage).toHaveBeenCalledExactlyOnceWith({
      type: "resourcePage", html: expect.stringContaining('data-resource-scope="global" class="is-active"')
    });
    expect(render).not.toHaveBeenCalled();
  });

  it("ignores commands from other page kinds and reloads its list after refresh", async () => {
    const { host, manager, restorer } = setup();
    const onCommand = vi.fn();
    const source = dataSource();
    const list = vi.spyOn(source, "list");
    const provider = new ResourceBrowserProvider({ manager, restorer, dataSource: source, scope: "project", onCommand });
    await provider.showList();
    await provider.handleMessage("dext.editor:history", { type: "resourceCommand", command: "dext.newResource", kind: "mcp" });
    expect(onCommand).not.toHaveBeenCalled();
    await provider.handleMessage(provider.listTabKey, { type: "resourceCommand", command: "dext.reloadMethods", query: "user" });
    expect(onCommand).toHaveBeenCalledOnce();
    expect(list).toHaveBeenLastCalledWith(["api", "mcp", "rule", "skill"], "", undefined, { scope: "project" });
    expect(host.created[0]!.panel.html).toContain("Task.Query");
  });

  it("reuses the list page and searches in place", async () => {
    const { host, manager, restorer } = setup();
    const provider = new ResourceBrowserProvider({ manager, restorer, dataSource: dataSource(), scope: "project" });
    expect((await provider.showList()).created).toBe(true);
    expect(host.created).toHaveLength(1);
    expect(host.created[0]!.panel.html).toContain('data-resource-kind="api"');
    await provider.showList("user");
    expect(host.created).toHaveLength(1);
    expect(host.created[0]!.panel.html).toContain("User.Get");
    expect(host.created[0]!.panel.html).toContain('data-resource-search value="user"');
    // Filtering happens in the page so clearing the search can reveal all entries again.
    expect(host.created[0]!.panel.html).toContain("Task.Query");
  });

  it("opens the same detail target once and reports a lost resource", async () => {
    const { host, manager, restorer } = setup();
    const provider = new ResourceBrowserProvider({ manager, restorer, dataSource: dataSource(), scope: "project" });
    expect((await provider.showDetail("api:project:Task.Query")).created).toBe(true);
    expect((await provider.showDetail("api:project:Task.Query")).created).toBe(false);
    expect(host.created).toHaveLength(1);
    expect(host.created[0]!.panel.html).toContain("insertResourceReference");
    await expect(provider.showDetail("api:project:Gone")).rejects.toThrow(/no longer available/);
  });

  it("browses details in the list tab and restores search and scroll through back/forward", async () => {
    const { host, manager, restorer } = setup();
    const provider = new ResourceBrowserProvider({ manager, restorer, dataSource: dataSource(), scope: "project" });
    await provider.showList();
    const panel = host.created[0]!.panel;
    expect(panel.html).toContain('title="Back" disabled');
    await provider.handleMessage(provider.listTabKey, { type: "resourceOpen", id: "api:project:Task.Query", viewState: { query: "Task", scrollTop: 240 } });
    expect(host.created).toHaveLength(1);
    expect(manager.activeKeys).toEqual([provider.listTabKey]);
    expect(panel.html).toContain('aria-current="page">Task.Query');
    await provider.handleMessage(provider.listTabKey, { type: "resourceNavigate", direction: "back", viewState: { scrollTop: 80 } });
    expect(panel.html).toContain('data-resource-search value="Task"');
    expect(panel.html).toContain('data-resource-scroll="240"');
    expect(panel.html).toContain('title="Back" disabled');
    expect(panel.html).not.toContain('title="Forward" disabled');
    await provider.handleMessage(provider.listTabKey, { type: "resourceNavigate", direction: "forward" });
    expect(panel.html).toContain('data-resource-scroll="80"');
    expect(panel.html).toContain('title="Forward" disabled');
  });

  it("drops forward history after a new destination and refreshes the current detail", async () => {
    const { host, manager, restorer } = setup();
    const source = dataSource();
    const definition = vi.spyOn(source, "definition");
    const onCommand = vi.fn();
    const provider = new ResourceBrowserProvider({ manager, restorer, dataSource: source, scope: "project", onCommand });
    await provider.showList();
    await provider.showDetail("api:project:Task.Query");
    await provider.handleMessage(provider.listTabKey, { type: "resourceNavigate", direction: "back" });
    await provider.showList("user");
    expect(host.created[0]!.panel.html).toContain('title="Forward" disabled');
    await provider.showDetail("api:project:Task.Query");
    await provider.handleMessage(provider.listTabKey, { type: "resourceCommand", command: "dext.reloadMethods" });
    expect(onCommand).toHaveBeenCalledOnce();
    expect(definition).toHaveBeenCalledTimes(3);
    expect(host.created[0]!.panel.html).toContain('aria-current="page">Task.Query');
    expect(host.created).toHaveLength(1);
  });

  it("keeps navigation available if a previously visited API disappears", async () => {
    const { host, manager, restorer } = setup();
    const source = dataSource();
    const provider = new ResourceBrowserProvider({ manager, restorer, dataSource: source, scope: "project" });
    await provider.showList();
    await provider.showDetail("api:project:Task.Query");
    await provider.handleMessage(provider.listTabKey, { type: "resourceNavigate", direction: "back" });
    source.definition = async () => undefined;
    await provider.handleMessage(provider.listTabKey, { type: "resourceNavigate", direction: "forward" });
    expect(host.created[0]!.panel.html).toContain('data-resource-error="1"');
    await provider.handleMessage(provider.listTabKey, { type: "resourceNavigate", direction: "back" });
    expect(host.created[0]!.panel.html).toContain('data-resource-search');
  });

  it("does not let a slow detail overwrite a later list navigation", async () => {
    const { host, manager, restorer } = setup();
    const source = dataSource();
    let finish!: (value: Awaited<ReturnType<ResourceEditorDataSource["definition"]>>) => void;
    source.definition = () => new Promise(resolve => { finish = resolve; });
    const provider = new ResourceBrowserProvider({ manager, restorer, dataSource: source, scope: "project" });
    const pending = provider.showDetail("api:project:Task.Query");
    await provider.showList("User");
    const html = host.created[0]!.panel.html;
    finish({ entry: apiEntry("Task.Query"), content: "late detail" });
    await pending;
    expect(host.created).toHaveLength(1);
    expect(host.created[0]!.panel.html).toBe(html);
    expect(html).toContain('data-resource-search value="User"');
  });
});

describe("Resources page scopes", () => {
  it("opens the compatible ui.render example from the Dext list", async () => {
    const { host, manager, restorer } = setup();
    const builtinDataSource = createApiDataSource({
      methods: () => BUILTIN_METHODS.map((method) => ({ ...method, source: "builtin" })),
      reference: async () => ({
        version: 1, typescript: "fixture", modules: [],
        dext: [{ name: "UiNode", kind: "type", signature: 'type UiNode = { type: "Text"; text: string }' }]
      })
    });
    const provider = new ResourceBrowserProvider({ manager, restorer, dataSource: dataSource(), builtinDataSource, scope: "project" });
    await provider.showList();
    await provider.handleMessage(provider.listTabKey, { type: "resourceScope", scope: "builtin" });
    const panel = host.created[0]!.panel;
    expect(panel.html).toContain('data-resource-open="api:global:ui/render.ts"');
    await provider.handleMessage(provider.listTabKey, { type: "resourceOpen", id: "api:global:ui/render.ts" });
    expect(panel.html).toContain('aria-current="page">ui.render');
    expect(panel.html).toContain('<section data-ui="section" class="resource-api-reference"><h3>Types</h3>');
    expect(panel.html).toContain('<h3>Example</h3><pre class="resource-api-example"><code>import { ui } from ');
    expect(panel.html).toContain('package.json');
    expect(host.created).toHaveLength(1);
  });

  it("keeps categories, refresh and the existing resource operations", async () => {
    const { host, manager, restorer } = setup();
    const provider = new ResourceBrowserProvider({ manager, restorer, dataSource: dataSource(), scope: "project" });
    await provider.showList();
    expect(host.created[0]!.panel.html).toContain('data-resource-group="API"');
    expect(host.created[0]!.panel.html).toContain("reloadMethods");
    await provider.handleMessage(provider.listTabKey, { type: "refresh" });
    expect(host.created).toHaveLength(1);
  });

  it("lists the built-in APIs on the Dext page and file resources on the others", async () => {
    const { host, manager, restorer } = setup();
    const fileEntry: ResourceEntry = { ...apiEntry("git.commit"), id: "api:project:git/commit.ts", path: "git/commit.ts", group: "git" };
    const listed: string[] = [];
    const files: ResourceEditorDataSource = {
      list: async (_kinds, query) => { listed.push(`files:${query}`); return [fileEntry]; },
      definition: async () => undefined
    };
    const builtin = createApiDataSource({
      methods: () => [
        { id: "ask", title: "Ask", description: "Ask something.", kind: "command", source: "builtin", input: [], output: { kind: "ask" } },
        // A project MCP tool is a callable too, but the Dext page lists what Dext ships.
        { id: "mcp.files.read", title: "Read", description: "Read a file.", kind: "command", source: "project", input: [], output: { kind: "ask" } }
      ]
    });
    const provider = new ResourceBrowserProvider({ manager, restorer, dataSource: files, builtinDataSource: builtin, scope: "project" });
    await provider.showList();
    expect(host.created[0]!.panel.html).toContain('data-resource-open="api:project:git/commit.ts"');
    await provider.handleMessage(provider.listTabKey, { type: "resourceScope", scope: "builtin" });
    const html = host.created[0]!.panel.html;
    expect(html).toContain('data-resource-scope="builtin" class="is-active" aria-pressed="true">Dext</button>');
    expect(html).toContain("<h1>APIs</h1>");
    expect(html).toContain('data-resource-open="api:global:ask.ts"');
    expect(html).not.toContain("mcp.files.read");
    expect(html).not.toContain("git.commit");
    // The Dext page has no resource directory of its own to open.
    expect(html).not.toContain("openResourceDirectory");
    expect(listed).toEqual(["files:"]);
    // Switching back reads the file scope again rather than the built-in catalogue.
    await provider.handleMessage(provider.listTabKey, { type: "resourceScope", scope: "project" });
    expect(host.created[0]!.panel.html).toContain('data-resource-open="api:project:git/commit.ts"');
    expect(listed).toEqual(["files:", "files:"]);
  });

  it("rejects a page this workspace does not offer", async () => {
    const { host, manager, restorer } = setup();
    const provider = new ResourceBrowserProvider({
      manager, restorer, dataSource: dataSource(), scope: "global",
      availableScopes: () => ["global", "builtin"], builtinDataSource: createApiDataSource({ methods: () => [] })
    });
    await provider.showList();
    await provider.handleMessage(provider.listTabKey, { type: "resourceScope", scope: "project" });
    expect(provider.currentScope).toBe("global");
    expect(host.created[0]!.panel.html).not.toContain('data-resource-scope="project"');
  });
});
