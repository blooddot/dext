import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as vscode from "vscode";
import { workspaceHandbooks } from "../src/app/handbook.js";
import { DextApplication } from "../src/app/application.js";
import { DextKernelHost } from "../src/runner/dextHost.js";
import { conversation, createConversationHarness } from "./conversationHarness.js";
import { createResourceCode, refactorCode } from "../src/features/resources/contracts/resourceSession.js";
import { UiInteractionBroker } from "../src/features/conversations/host/uiInteractionBroker.js";
import { UI_LIMITS, validateUiFormResult, type UiInteractionState } from "../src/shared/ui/contracts/uiForm.js";
import type { UiInteraction } from "../src/shared/contracts/types.js";
import { BUILTIN_METHODS } from "../src/features/dextApi/domain/builtins.js";
import { DextRuntime } from "../src/features/dextApi/host/runtime.js";
import { ContextResolver } from "../src/features/dextApi/host/contextResolver.js";
import type { AgentStructuredRequest } from "../src/features/agents/contracts/agentRunner.js";
import { requestApiRefactor } from "../src/features/resources/presentation/resourceRefactorForm.js";
import { refactorFindingInstruction } from "../src/features/resources/domain/apiRefactorQuality.js";
import { API_REFACTOR_RULES } from "../src/features/resources/contracts/apiRefactorRules.js";
import { MethodRegistry } from "../src/features/dextApi/domain/registry.js";
import { moduleDraft } from "../src/features/resources/contracts/moduleDraft.js";
import { MODULE_DRAFT_SCHEMA, type ResourceDocument, resourceFileName, resourceFiles, resourcePathSegments, resourcePrompt, type ResourceSession } from "../src/features/resources/contracts/resourceSession.js";
import { buildResourceList, isMcpApiId, renderResourceList, resourceCategory } from "../src/features/resources/presentation/resourceDocuments.js";
import { createFileResourceDataSource } from "../src/features/resources/host/resourceEditorProvider.js";
import { createRequire } from "node:module";
import { checkApiRefactor } from "../src/features/resources/host/apiRefactorCheck.js";
import { compareApiBehavior } from "../src/features/resources/host/apiBehavior.js";
import ts from "typescript";
import { apiIndexChange } from "../src/features/resources/host/apiIndex.js";
import { ResourceOperations } from "../src/features/resources/host/resourceOperations.js";
import { describeApiSource } from "../src/features/dextApi/host/apiSource.js";
import { describeApiFlow } from "../src/features/dextApi/host/apiFlow.js";
import { SkillCatalog } from "../src/features/dextApi/host/skillCatalog.js";
import { skillEntryId, type ResourceEntry } from "../src/features/resources/contracts/resourceDocuments.js";
import { importSkillPack, type ImportSkillPackOptions, SKILL_FILE_MAX_BYTES, SKILL_PACK_MAX_FILES, SKILL_PACK_MAX_BYTES, SKILL_SUPPORT_FILE_MAX_BYTES } from "../src/features/resources/host/skillImporter.js";

vi.mock("vscode", () => {
  class FileSystemError extends Error { code = "FileNotFound"; }
  const uri = (path: string) => ({ scheme: "file", fsPath: path, toString: () => path });
  const missing = (error: unknown): never => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new FileSystemError();
    throw error;
  };
  return {
    env: { language: "en" },
    window: { activeColorTheme: { kind: 2 } },
    extensions: { all: [] },
    FileSystemError, FileType: { File: 1, Directory: 2 },
    RelativePattern: class RelativePattern {},
    Uri: { file: uri, joinPath: (root: { fsPath: string }, ...parts: string[]) => uri(join(root.fsPath, ...parts)) },
    workspace: { workspaceFolders: undefined, findFiles: async () => [], getConfiguration: () => ({ get: () => undefined }), fs: {
      readDirectory: async (value: { fsPath: string }) => readdir(value.fsPath, { withFileTypes: true }).then((entries) => entries.map((entry) => [entry.name, entry.isDirectory() ? 2 : 1])).catch(missing),
      readFile: async (value: { fsPath: string }) => readFile(value.fsPath).catch(missing),
      stat: async (value: { fsPath: string }) => stat(value.fsPath).catch(missing),
      createDirectory: async (value: { fsPath: string }) => mkdir(value.fsPath, { recursive: true }),
      delete: async (value: { fsPath: string }) => rm(value.fsPath).catch(missing),
      writeFile: async (value: { fsPath: string }, content: Uint8Array) => writeFile(value.fsPath, content)
    } }
  };
});

let root: string;
let application: DextApplication;
beforeEach(async () => {
  Object.assign(vscode.workspace, { textDocuments: [], workspaceFolders: undefined, isTrusted: false });
  root = await mkdtemp(join(tmpdir(), "dext-resources-"));
  const registry = new MethodRegistry();
  registry.registerMany(BUILTIN_METHODS, "builtin");
  application = Object.create(DextApplication.prototype) as DextApplication;
  Object.assign(application, {
    workspaceTrusted: false, availableChapters: [], resourceWrite: Promise.resolve(),
    storage: { globalStorageUri: { fsPath: root }, attachmentPrompt: (input: string) => `${input}\nResolved attachment context` },
    registry, reload: vi.fn(), skills: new SkillCatalog()
  });
});
afterEach(async () => { vi.unstubAllEnvs(); vi.restoreAllMocks(); await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });

describe("Code resource operations", () => {
  const target = { scope: "global", path: "team/run.ts" } as const;
  const rule = { scope: "global", type: "rule", path: "review.md" } as const;
  const helper = { scope: "global", path: "team/util.ts" } as const;

  function setup() {
    const app = new DextApplication(undefined, undefined, vscode.Uri.file(root));
    const changed = vi.fn(async () => {});
    app.resourceOperations = new ResourceOperations({
      source: createFileResourceDataSource({
        roots: () => ({ global: root }), listFiles: kind => app.listResources(kind),
        readFile: entry => readFile(entry.source.path!, "utf8"),
        describeApi: describeApiSource, describeApiFlow: (text, name) => describeApiFlow(text, undefined, name)
      }),
      root: scope => vscode.Uri.joinPath(app.resourceRoot("api", scope), "..").fsPath,
      graph: scope => app.readApiGraph(scope), readIndex: (scope, path) => app.readApiIndex(scope, path),
      deleteApi: (...args) => app.deleteApi(...args), changed
    });
    return { app, changed };
  }

  async function modules() {
    await mkdir(join(root, "api/team"), { recursive: true });
    await writeFile(join(root, "api/team/index.ts"), 'import { run } from "./run.ts"; import { read } from "./read.ts"; export const team = { run, read };');
    await writeFile(join(root, "api/team/util.ts"), "export function value(){ return 1; }");
    await writeFile(join(root, "api/team/read.ts"), 'import { value } from "./util.ts"; export function read(){ return value(); }');
    await writeFile(join(root, "api/team/run.ts"), 'import { value } from "./util.ts"; function sum(a,b,c,d,e,f){ return a+b+c+d+e+f; } export function run(){ return sum(1,2,3,4,5,value()); }');
  }

  it("returns public entries, private modules, static callers and Structure issues through Code", { timeout: 30_000 }, async () => {
    const { app } = setup();
    await modules();
    const kernel = new DextKernelHost({ workspaceRoot: root, runnerDirectory: join(process.cwd(), "src/runner"),
      execute: (invocation, metadata, context) => app.runtime.execute(invocation, context, metadata) });
    try {
      const response = await kernel.runSource([
        'import { api } from "dext";',
        'const {items} = await api.list({type:"api"});',
        'if(items.length !== 2 || items.some(item=>!item.public)) throw Error(JSON.stringify(items));',
        'const list = await api.list({scope:"global", type:"api", modules:true});',
        'const helper = list.items.find(item=>!item.public);',
        'if(!helper || helper.path !== "team/util.ts") throw Error(JSON.stringify(list));',
        'const {callers} = await api.references({path:helper.path, scope:helper.scope});',
        'if(callers.filter(item=>item.direct && item.public).length !== 2) throw Error(JSON.stringify(callers));',
        'const flow = await api.flow({scope:"global",path:"team/run.ts"});',
        'if(flow.entry !== "run" || !flow.functions.some(fn=>fn.calls.includes("sum"))) throw Error(JSON.stringify(flow));',
        'await api.check({namespace:helper.namespace, scope:helper.scope, echo:true});'
      ].join("\n"));
      expect(response).toMatchObject({ executions: expect.arrayContaining([expect.objectContaining({result: expect.objectContaining({
        kind: "apiCheck", checked: expect.arrayContaining([target.path, helper.path]),
        issues: expect.arrayContaining([expect.objectContaining({ rule: "many-parameters", function: "sum", path: target.path })])
      })})]) });
    } finally { kernel.dispose(); }
  });

  it("rejects conflicting checks and missing modules before any editor action", async () => {
    const { app } = setup();
    const api = app.runtime.api().api;
    await expect(api.check({ ...target, namespace: "team" })).rejects.toThrow("Choose either path or namespace");
    await expect(api.check(target)).rejects.toThrow("API or namespace not found");
    await expect(api.references(target)).rejects.toThrow("API module not found");
    await expect(api.delete(rule)).rejects.toThrow("Confirm deletion");
  });

  it("cancels formatting a shared module without sending edits to the editor", async () => {
    const { app } = setup();
    await modules();
    const ui: UiInteraction = { form: async form => {
      expect(form.title).toBe("Format shared modules");
      return { kind: "ui", type: "form", status: "cancelled", answers: {} };
    } };

    const { result } = await app.runtime.api({ ui }).api.format(helper);

    expect(result).toMatchObject({ kind: "apiFormat", status: "cancelled", changed: [], skipped: [helper.path] });
  });

  it.each([true, false])("requires a review before removing a rule (confirmed = %s)", async confirmed => {
    const { app, changed } = setup();
    await mkdir(join(root, "rules"));
    await writeFile(join(root, "rules/review.md"), "Original");
    const ui: UiInteraction = { form: async form => {
      expect(JSON.stringify(form)).toContain("rules/review.md");
      return { kind: "ui", type: "form", answers: {}, ...(confirmed
        ? { status: "submitted", action: "submit" } as const : { status: "cancelled" } as const) };
    } };

    const { result } = await app.runtime.api({ ui }).api.delete(rule);

    expect(result).toMatchObject({ kind: "apiDelete", status: confirmed ? "deleted" : "cancelled", targets: confirmed ? ["rules/review.md"] : [] });
    expect(await readdir(join(root, "rules"))).toEqual(confirmed ? [] : ["review.md"]);
    expect(changed).toHaveBeenCalledTimes(Number(confirmed));
  });

  it.each([true, false])("removes the API export only when the reviewed source is unchanged (changed = %s)", async modified => {
    const { app, changed } = setup();
    const dir = join(root, "api/team");
    const file = join(dir, "run.ts");
    const index = join(dir, "index.ts");
    const original = 'import { run } from "./run.ts";\nexport const team = { run };\n';
    await mkdir(dir, { recursive: true });
    await writeFile(file, "export function run() { return 1; }");
    await writeFile(index, original);
    const ui: UiInteraction = { form: async form => {
      expect(JSON.stringify(form)).toContain("api/team/index.ts");
      if (modified) await writeFile(file, "export function run() { return 2; }");
      return { kind: "ui", type: "form", status: "submitted", action: "submit", answers: {} };
    } };

    const removal = app.runtime.api({ ui }).api.delete(target);

    if (modified) {
      await expect(removal).rejects.toThrow("This resource changed on disk");
      expect(await readFile(file, "utf8")).toContain("return 2");
      expect(await readFile(index, "utf8")).toBe(original);
      expect(changed).not.toHaveBeenCalled();
    } else {
      await expect(removal).resolves.toMatchObject({ result: { status: "deleted", targets: ["api/team/run.ts"] } });
      await expect(stat(file)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readFile(index, "utf8")).not.toContain("run");
      expect(changed).toHaveBeenCalledOnce();
    }
  });

  it.each([true, false])("keeps the original rule until Apply (generate = %s)", async generate => {
    const { app } = setup();
    await mkdir(join(root, "rules"));
    await writeFile(join(root, "rules/review.md"), "Original");
    const agent = vi.spyOn(app.runtime, "executeConversation").mockImplementation(async mode => ({
      invocation: { kind: "invocation", method: mode, source: "chat", arguments: [] }, method: app.registry.get(mode)!,
      result: { kind: "ask", text: JSON.stringify({ name: "review", content: "Revised" }) }, durationMs: 0
    }));
    const ui: UiInteraction = { form: async () => generate
      ? { kind: "ui", type: "form", status: "submitted", action: "submit", answers: { input: { type: "input", value: "Revise" } } }
      : { kind: "ui", type: "form", status: "cancelled", answers: {} } };

    const { result } = await app.runtime.api({ ui, draftCodeResource: async call => (await app.draftCodeResource(call)).result }).api.edit(rule);

    expect(result).toMatchObject({ kind: "apiEdit", status: generate ? "draft" : "cancelled", path: rule.path });
    expect(agent).toHaveBeenCalledTimes(Number(generate));
    expect(await readFile(join(root, "rules/review.md"), "utf8")).toBe("Original");
  });
});

describe("resource documents", () => {
  it.each([
    ["ask", false], ["plan", false], ["plan", true]
  ] as const)("omits automatic handbook hints in %s (executePlan: %s) and preserves explicit references", async (mode, executePlan) => {
    const send = vi.fn(async () => ({ method: { id: mode }, result: { kind: mode, text: "OK" } }));
    Object.assign(application, { workspaceTrusted: true, handbook: workspaceHandbooks.en, availableChapters: workspaceHandbooks.en.chapters,
      availableGuide: vscode.Uri.file(join(root, ".dext/handbook/ui-guide.md")), runtime: { executeConversation: send } });

    await application.executeConversation(mode, "Inspect the project", { executePlan });
    await application.executeConversation(mode, "Read @.dext/HANDBOOK.md", { executePlan });

    expect(send).toHaveBeenNthCalledWith(1, mode, expect.not.stringMatching(/HANDBOOK\.md|\.dext\/handbook\/|ui-guide\.md/), expect.anything(), expect.anything(), undefined);
    expect(send).toHaveBeenNthCalledWith(2, mode, expect.stringContaining("Read @.dext/HANDBOOK.md"), expect.anything(), expect.anything(), undefined);
  });

  it("directs Agent edits of custom APIs to the available handbook and preserves the user request", async () => {
    const send = vi.fn(async () => ({ method: { id: "agent" }, result: { kind: "agent", text: "OK" } }));
    Object.assign(application, { workspaceTrusted: true, handbook: workspaceHandbooks.en, availableChapters: workspaceHandbooks.en.chapters,
      availableGuide: vscode.Uri.file(join(root, ".dext/handbook/ui-guide.md")), runtime: { executeConversation: send } });

    await application.executeConversation("agent", "Edit .dext/api/team/run.ts");

    expect(send).toHaveBeenCalledWith("agent", expect.stringContaining("displays content or requests user input, first read .dext/handbook/ui-guide.md"), expect.anything(), expect.anything(), undefined);
    expect(send).toHaveBeenCalledWith("agent", expect.stringMatching(/Before creating or modifying Dext API modules.*\.dext\/handbook\/workflows\.md[\s\S]*Edit .dext/), expect.anything(), expect.anything(), undefined);
  });

  it("includes the conditional UI guide reference in API drafts without embedding the guide", async () => {
    const execute = vi.fn(async () => ({ result: { kind: "ask", text: JSON.stringify({
      name: "example", content: "export function example() { return 1; }"
    }) } }));
    Object.assign(application, {
      workspaceTrusted: true, handbook: workspaceHandbooks.en, availableGuide: vscode.Uri.file(join(root, ".dext/handbook/ui-guide.md")),
      runtime: { executeConversation: execute }
    });

    await application.draftResource({ type: "api", scope: "global" }, "Create an API");

    expect(execute).toHaveBeenCalledWith("ask", expect.stringMatching(/\.dext\/handbook\/ui-guide\.md.*visual checklist.*narrow and wide/), expect.anything());
    expect(execute).toHaveBeenCalledWith("ask", expect.not.stringContaining("# Dext UI Guide"), expect.anything());
  });

  it("syncs the handbook without project APIs and sends only its path when drafting a Dext resource", async () => {
    vi.stubEnv("VSCODE_NLS_CONFIG", JSON.stringify({ osLocale: "zh-cn", resolvedLanguage: "en" }));
    Object.assign(vscode.workspace, { isTrusted: true, workspaceFolders: [{ uri: vscode.Uri.file(root) }] });
    const app = new DextApplication(undefined, undefined, vscode.Uri.file(join(root, "storage")));
    const directory = join(root, ".dext");
    const handbook = join(directory, "HANDBOOK.md");
    const guide = join(directory, "handbook/ui-guide.md");
    const send = vi.spyOn(app.runtime, "executeConversation").mockImplementation(async mode => ({
      invocation: { kind: "invocation", method: mode, source: "chat", arguments: [] },
      method: app.registry.get(mode)!,
      result: { kind: "ask", text: JSON.stringify({ name: "review.md", content: "Check the tests." }) },
      durationMs: 0
    }));
    try {
      await mkdir(join(directory, "handbook"), { recursive: true });
      const oldWorkflows = join(directory, "handbook", "code-workflows.md");
      await writeFile(oldWorkflows, "<!-- Generated by Dext. Do not edit. -->\n# Code workflows\n");
      await writeFile(join(directory, "UI-GUIDE.md"), "<!-- Generated by Dext. Do not edit. -->\n# Dext UI Guide\n");
      Object.assign(vscode.workspace, { textDocuments: [{ isDirty: true, uri: vscode.Uri.file(oldWorkflows) }] });
      await app.reload({ backgroundTypeFiles: true });
      await app.draftResource({ type: "rule", scope: "project" }, "Create a review rule");
      expect((await readdir(directory)).sort()).toEqual(["HANDBOOK.md", "handbook"]);
      expect(await readFile(oldWorkflows, "utf8")).toContain("# Code workflows");
      Object.assign(vscode.workspace, { textDocuments: [] });
      expect(await readFile(guide, "utf8")).toBe(workspaceHandbooks.zh.guide.content);
      expect((await app.uiGuide()).uri?.fsPath).toBe(guide);
      expect(send.mock.calls[0]?.[1]).not.toContain("ui-guide.md");
      const content = await readFile(handbook, "utf8");
      expect(content).toContain("# Dext 使用手册");
      expect(content).not.toContain(root);
      expect(app.outputLanguage()).toBeUndefined();
      const rules = join(directory, "handbook", "resources.md");
      expect(await readFile(rules, "utf8")).toContain("# Skills 与规则");
      expect(send.mock.calls[0]?.[1]).toContain(".dext/handbook/resources.md");
      expect(send.mock.calls[0]?.[1]).not.toContain("# Dext 使用手册");

      await writeFile(handbook, content.replaceAll("\n", "\r\n"));
      await writeFile(guide, workspaceHandbooks.zh.guide.content.replaceAll("\n", "\r\n"));
      const write = vi.spyOn(vscode.workspace.fs, "writeFile");
      await app.reload();
      expect(write).not.toHaveBeenCalled();
      await expect(readFile(oldWorkflows)).rejects.toMatchObject({ code: "ENOENT" });
      await writeFile(handbook, content + "stale");
      await app.reload();
      expect(await readFile(handbook, "utf8")).toBe(content);

      vi.stubEnv("VSCODE_NLS_CONFIG", JSON.stringify({ osLocale: "en" }));
      app.applyOutputLanguageSettings();
      await app.draftResource({ type: "rule", scope: "project" }, "Create a review rule");
      expect(await readFile(handbook, "utf8")).toBe(workspaceHandbooks.en.index.content);
      expect(await readFile(guide, "utf8")).toBe(workspaceHandbooks.en.guide.content);
      expect(await readFile(rules, "utf8")).toContain("# Skills and rules");
      expect(send.mock.calls[1]?.[1]).toContain(".dext/handbook/resources.md");
    } finally {
      await app.dispose();
    }
  });

  it.each([false, true])("preserves a handwritten guide and omits its Agent reference (trusted: %s)", async isTrusted => {
    Object.assign(vscode.workspace, { isTrusted, workspaceFolders: [{ uri: vscode.Uri.file(root) }] });
    const app = new DextApplication(undefined, undefined, vscode.Uri.file(join(root, "storage")));
    const guide = join(root, ".dext/handbook/ui-guide.md");
    const send = vi.spyOn(app.runtime, "executeConversation").mockResolvedValue({
      invocation: { kind: "invocation", method: "agent", source: "chat", arguments: [] },
      method: app.registry.get("agent")!, result: { kind: "agent", text: "Done" }, durationMs: 0
    });
    try {
      await mkdir(join(root, ".dext", "handbook"), { recursive: true });
      await writeFile(guide, "# Private notes");
      const read = vi.spyOn(vscode.workspace.fs, "readFile");

      await app.reload();
      await app.executeConversation("agent", "Edit an API");

      if (!isTrusted) expect(read).not.toHaveBeenCalledWith(expect.objectContaining({ fsPath: guide }));
      expect(await readFile(guide, "utf8")).toBe("# Private notes");
      expect((await app.uiGuide()).uri).toBeUndefined();
      expect((await app.uiGuide()).content).toContain("# Dext ");
      expect((await app.uiGuide()).content).toContain("ui.Dialog");
      const bundled = (await app.uiGuide()).content;
      expect(bundled).not.toMatch(/\]\(\.\/ui-(guide|examples)\.md/);
      expect(bundled).toContain("ui.motion(");
      expect(bundled).toContain("**Custom frames**");
      expect(send.mock.calls[0]?.[1]).not.toContain("ui-guide.md");
      expect(send.mock.calls[0]?.[1].includes(".dext/handbook/workflows.md")).toBe(isTrusted);
    } finally {
      await app.dispose();
    }
  });

  it.each([false, true])("keeps a user handbook private and intact (workspace trusted: %s)", async isTrusted => {
    Object.assign(vscode.workspace, { isTrusted, workspaceFolders: [{ uri: vscode.Uri.file(root) }] });
    const app = new DextApplication(undefined, undefined, vscode.Uri.file(join(root, "storage")));
    const handbook = join(root, ".dext", "HANDBOOK.md");
    const ruleChapter = join(root, ".dext", "handbook", "resources.md");
    const send = vi.spyOn(app.runtime, "executeConversation").mockResolvedValue({
      invocation: { kind: "invocation", method: "ask", source: "chat", arguments: [] },
      method: app.registry.get("ask")!, result: { kind: "ask", text: JSON.stringify({ name: "review.md", content: "Review" }) }, durationMs: 0
    });
    try {
      await mkdir(join(root, ".dext", "handbook"), { recursive: true });
      await writeFile(handbook, "# Team notes");
      await writeFile(ruleChapter, "# Private rules");
      const read = vi.spyOn(vscode.workspace.fs, "readFile");
      await app.reload();
      if (!isTrusted) expect(read).not.toHaveBeenCalledWith(expect.objectContaining({ fsPath: handbook }));
      expect(await readFile(handbook, "utf8")).toBe("# Team notes");
      expect(await readFile(ruleChapter, "utf8")).toBe("# Private rules");
      expect(!!(await app.uiGuide()).uri).toBe(isTrusted);
      await app.draftResource({ type: "rule", scope: "global" }, "Create a review rule");
      expect(send.mock.calls[0]?.[1]).not.toContain("HANDBOOK.md");
      expect(send.mock.calls[0]?.[1]).not.toContain("resources.md");
    } finally {
      await app.dispose();
    }
  });

  it("reads only changed Node declarations and falls back to the workspace package when the project package disappears", async () => {
    Object.assign(vscode.workspace, { workspaceFolders: [{ uri: vscode.Uri.file(root) }] });
    const projectTypes = join(root, ".dext", "node_modules", "@types", "node");
    const workspaceTypes = join(root, "node_modules", "@types", "node");
    await mkdir(projectTypes, { recursive: true });
    await mkdir(workspaceTypes, { recursive: true });
    const first = join(projectTypes, "first.d.ts");
    const second = join(projectTypes, "second.d.ts");
    await writeFile(first, "declare const first: 1;");
    await writeFile(second, "declare const second: 2;");
    await writeFile(join(workspaceTypes, "fallback.d.ts"), "declare const fallback: true;");
    const app = new DextApplication(undefined, undefined, vscode.Uri.file(root));
    const read = vi.spyOn(vscode.workspace.fs, "readFile");

    try {
      const initial = await app.composerTypes();
      expect(initial.nodeTypes.map(({ path }) => path)).toEqual(["first.d.ts", "second.d.ts"]);
      expect(read).toHaveBeenCalledTimes(2);
      read.mockClear();
      expect((await app.composerTypes()).nodeTypes).toEqual(initial.nodeTypes);
      expect(read).not.toHaveBeenCalled();

      await writeFile(second, "declare const second: string;");
      expect((await app.composerTypes()).nodeTypes.at(-1)?.content).toContain("second: string");
      expect(read).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ fsPath: second }));
      await rm(first);
      await rm(second);
      expect((await app.composerTypes()).nodeTypes.map(({ path }) => path)).toEqual(["fallback.d.ts"]);
    } finally {
      await app.dispose();
    }
  });

  it("discovers unregistered project API files and reads their source without executing them", async () => {
    Object.assign(vscode.workspace, { workspaceFolders: [{ uri: vscode.Uri.file(root) }] });
    Object.assign(application, { workspaceTrusted: true });
    const project = join(root, ".dext");
    await mkdir(join(project, "api/git"), { recursive: true });
    await mkdir(join(project, "rules/team"), { recursive: true });
    await mkdir(join(project, "skills/release"), { recursive: true });
    await mkdir(join(project, "mcp"), { recursive: true });
    await mkdir(join(root, "api"), { recursive: true });
    const content = 'throw new Error("Must never execute during discovery");\nexport function commit() {}\n';
    await writeFile(join(project, "api/git/commit.ts"), content);
    await writeFile(join(project, "api/dext.d.ts"), 'declare module "dext" {}');
    await writeFile(join(root, "api/ask.ts"), 'export function ask() {}');
    await writeFile(join(project, "rules/team/style.md"), '# Style');
    await writeFile(join(project, "skills/release/SKILL.md"), '# Release');
    await writeFile(join(project, "mcp/config.jsonc"), '{"name":"different-name"}');
    const dataSource = createFileResourceDataSource({
      roots: () => ({ project, global: root }),
      listFiles: kind => application.listResources(kind),
      readFile: entry => readFile(entry.source.path!, "utf8")
    });
    const apis = await dataSource.list(["api"], "");
    expect(apis.filter(entry => entry.scope === "project").map(entry => entry.name)).toEqual(["git.commit"]);
    expect(apis.filter(entry => entry.name === "ask")).toHaveLength(1);
    expect(apis.find(entry => entry.id === "api:global:ask.ts")?.source.kind).toBe("global");
    const document = await dataSource.definition("api:project:git/commit.ts");
    expect(document?.content).toBe(content);
    expect(document?.entry.source.path?.replaceAll("\\", "/")).toBe(`${project.replaceAll("\\", "/")}/api/git/commit.ts`);
    const other = await dataSource.list(["rule", "skill", "mcp"], "");
    expect(other.map(entry => entry.id)).toEqual(expect.arrayContaining([
      "rule:project:team/style.md", "skill:project:release/SKILL.md", "mcp:project:config.jsonc"
    ]));
    expect(other.find(entry => entry.id === "rule:project:team/style.md")?.group).toBe("team");
    expect(other.find(entry => entry.id === "skill:project:release/SKILL.md")?.group).toBe(".");
    expect((await dataSource.definition("mcp:project:config.jsonc"))?.content).toContain("different-name");
    await rm(join(project, "api/git/commit.ts"));
    expect(await dataSource.list(["api"], "git.commit")).toEqual([]);
    expect(await dataSource.definition("api:project:git/commit.ts")).toBeUndefined();
    Object.assign(application, { workspaceTrusted: false });
    expect((await dataSource.list(["rule", "skill", "mcp"], "")).filter(entry => entry.scope === "project")).toEqual([]);
  });

  it("initializes the workspace package once and preserves it on API reload", async () => {
    Object.assign(vscode.workspace, { workspaceFolders: [{ uri: vscode.Uri.file(root) }] });
    Object.assign(application, { workspaceImportsDext: async () => true });
    await mkdir(join(root, ".dext", "api"), { recursive: true });
    const writer = application as unknown as { writeWorkspaceDextProject(methods: []): Promise<void> };
    await writer.writeWorkspaceDextProject([]);
    const path = join(root, ".dext", "package.json");
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ type: "module", devDependencies: { "@types/node": "^22" } });
    const content = '{"type":"module","dependencies":{"parse5":"7.3.0"},"scripts":{"test":"node --test"}}\n';
    await writeFile(path, content);
    await writeFile(join(root, ".dext", "api", "dext.d.ts"), "outdated");
    await writer.writeWorkspaceDextProject([]);
    expect(await readFile(path, "utf8")).toBe(content);
    expect(await readFile(join(root, ".dext", "api", "dext.d.ts"), "utf8")).toContain('declare module "dext"');
  });

  it("keeps Top level APIs separate from node and ui namespaces", () => {
    const entry = (name: string): ResourceEntry => ({
      id: `api:global:${name}`, kind: "api", scope: "global", name, path: `${name.replaceAll(".", "/")}.ts`,
      group: name.includes(".") ? name.slice(0, name.lastIndexOf(".")) : ".", source: { kind: "directory" }
    });
    const html = renderResourceList(buildResourceList({ kind: "api", scope: "global", entries: [entry("ask"), entry("node.path"), entry("ui.input")] }), { apiTree: true });
    expect(html).toMatch(/data-resource-node="\."[\s\S]*Top level[\s\S]*ask/);
    expect(html).toMatch(/data-resource-node="node"/);
    expect(html).toMatch(/data-resource-node="ui"/);
    expect(html.indexOf('data-resource-node="node"')).toBeGreaterThan(html.indexOf('data-resource-node="."'));
    const top = html.slice(html.indexOf('data-resource-node="."'), html.indexOf('data-resource-node="node"'));
    expect(top).not.toContain("node.path");
  });

  it("offers the open-directory button only when the page host enables it", () => {
    const document = buildResourceList({ kind: "api", scope: "project", entries: [] });
    expect(renderResourceList(document)).not.toContain("openResourceDirectory");
    const html = renderResourceList(document, { openResourceDirectory: true });
    const button = html.match(/<button\b[^>]*data-resource-command="dext\.openResourceDirectory"[^>]*>/)?.[0];
    expect(button).toContain('title="Open project resources folder"');
    expect(button).toContain('aria-label="Open project resources folder"');
  });

  it("files MCP tool APIs under the MCP category", () => {
    const api = (name: string, kind: ResourceEntry["kind"] = "api"): ResourceEntry => ({
      id: `${kind}:project:${name}`, kind, scope: "project", name, path: `${name}.ts`, group: ".",
      source: { kind: "project" }
    });
    expect(resourceCategory(api("mcp.files.read"))).toBe("mcp");
    expect(resourceCategory(api("mcp.files.read", "mcp"))).toBe("mcp");
    expect(resourceCategory(api("dev.feat"))).toBe("api");
    // `mcp` on its own is an ordinary namespace, not an MCP tool id.
    expect(resourceCategory(api("mcp.files"))).toBe("api");
    expect(isMcpApiId("mcp.files.read")).toBe(true);
    expect(isMcpApiId("mcpx.files.read")).toBe(false);
  });

  it.each([
    ["api", "team.lookup", "team/lookup.ts"], ["mcp", "server", "server.jsonc"],
    ["rule", "review.md", "review.md"], ["skill", "release", "release/SKILL.md"]
  ] as const)("maps %s names to their real resource paths", (type, name, path) => {
    expect(resourceFileName(type, name)).toBe(path);
  });

  it("rejects traversal, mismatched types, and unsafe names", () => {
    for (const path of ["../outside.md", "C:/outside.md", "safe/../outside.md", "safe\\outside.md", "rule.ts"]) {
      expect(() => resourcePathSegments("rule", path)).toThrow();
    }
    expect(() => resourceFileName("skill", "../bad")).toThrow();
    expect(() => resourceFileName("api", "a..b")).toThrow();
  });


  it.each([
    ["api", "sample", 'export async function sample(input: string): Promise<AskResult> {\n  return await ask({ input });\n}\n', "api/sample.ts"],
    ["rule", "review.md", "Review changes.\n", "rules/review.md"],
    ["skill", "release", "# Release\nVerify first.\n", "skills/release/SKILL.md"],
    ["mcp", "server", '{"name":"server","transport":"stdio","command":"node","tools":[]}\n', "mcp/server.jsonc"]
  ] as const)("creates %s only at the confirmed destination and refuses duplicates", async (type, name, content, path) => {
    const resource: ResourceSession = { type, scope: "global", draft: { name, content } };
    const saved = await application.saveResource(resource);
    expect(saved.content).toBe(content);
    expect(await readFile(join(root, path), "utf8")).toBe(content);
    await expect(application.saveResource(resource)).rejects.toThrow("already exists");
  });

  it("updates the selected file and rejects edits made after it was loaded", async () => {
    const resource: ResourceSession = { type: "rule", scope: "global", draft: { name: "review", content: "Original" } };
    resource.target = await application.saveResource(resource);
    resource.draft = { name: "review", content: "Revised" };
    resource.target = await application.saveResource(resource);
    expect(await readFile(join(root, "rules/review.md"), "utf8")).toBe("Revised\n");
    await writeFile(join(root, "rules/review.md"), "Changed by editor\n");
    resource.draft.content = "Stale draft";
    await expect(application.saveResource(resource)).rejects.toThrow("changed on disk");
    expect(await readFile(join(root, "rules/review.md"), "utf8")).toBe("Changed by editor\n");
  });

  it("serializes concurrent saves so two tabs cannot overwrite the same version", async () => {
    const original: ResourceSession = { type: "rule", scope: "global", draft: { name: "review", content: "Original" } };
    const target = await application.saveResource(original);
    const first: ResourceSession = { type: "rule", scope: "global", target, draft: { name: "review", content: "First tab" } };
    const second: ResourceSession = { ...first, draft: { name: "review", content: "Second tab" } };
    const results = await Promise.allSettled([application.saveResource(first), application.saveResource(second)]);
    expect(results.map((result) => result.status)).toEqual(["fulfilled", "rejected"]);
    expect(await readFile(join(root, "rules/review.md"), "utf8")).toBe("First tab\n");
  });

  it("refuses to overwrite unsaved editor changes", async () => {
    const resource: ResourceSession = { type: "rule", scope: "global", draft: { name: "review", content: "Original" } };
    resource.target = await application.saveResource(resource);
    Object.assign(vscode.workspace, { textDocuments: [{ uri: { toString: () => join(root, "rules/review.md") }, isDirty: true }] });
    resource.draft = { name: "review", content: "Revised" };
    await expect(application.saveResource(resource)).rejects.toThrow("unsaved editor changes");
    expect(await readFile(join(root, "rules/review.md"), "utf8")).toBe("Original\n");
  });

  it("sends only project and global pack members and their commands to the composer", async () => {
    const global = join(root, "storage");
    const project = join(root, ".dext");
    Object.assign(vscode.workspace, { isTrusted: true, workspaceFolders: [{ uri: vscode.Uri.file(root) }] });
    for (const [base, id] of [[project, "local"], [global, "shared"], [project, "loose"]] as const) {
      const directory = join(base, "skills", id);
      await mkdir(join(directory, "commands"), { recursive: true });
      await writeFile(join(directory, "SKILL.md"), `# ${id}\n`);
      await writeFile(join(directory, "commands", `${id}.md`), `Run ${id}.\n`);
      if (id === "loose") continue;
      const pack = join(base, "skill-packs", id);
      await mkdir(pack, { recursive: true });
      await writeFile(join(pack, "pack.json"), JSON.stringify({ skills: [{ id }] }));
    }
    const app = new DextApplication(undefined, undefined, vscode.Uri.file(global));
    try {
      await app.reload();
      const state = app.state();

      expect(state.skills?.map((item) => item.id)).toEqual(["local", "shared"]);
      expect(state.skillCommands?.map((item) => item.id)).toEqual(["local", "shared"]);
      await expect(app.skills.describeForConversation("loose", root, "codex")).resolves.toMatchObject({ id: "loose" });
    } finally {
      await app.dispose();
    }
  });

  it("tags canonical Skills with the pack that owns them", async () => {
    Object.assign(vscode.workspace, { workspaceFolders: [{ uri: vscode.Uri.file(root) }] });
    Object.assign(application, { workspaceTrusted: true });
    await mkdir(join(root, ".dext", "skills", "release"), { recursive: true });
    await mkdir(join(root, ".dext", "skill-packs", "demo"), { recursive: true });
    await writeFile(join(root, ".dext", "skills", "release", "SKILL.md"), "# Release\n");
    await writeFile(join(root, ".dext", "skill-packs", "demo", "pack.json"), JSON.stringify({
      name: "demo", version: 2, source: "https://github.com/acme/demo", upstreamVersion: "1.2.3", commit: "abc1234",
      importedAt: "2026-10-26T00:00:00.000Z",
      skills: [{ id: "release", name: "release", description: "Release", directory: "skills/release", agent: "shared", file: "skills/release/SKILL.md", commands: [], warnings: [] }],
      commands: [], analysis: { mode: "deterministic", selected: ["skills/release"], excluded: [], skipped: [] }
    }));
    expect(await application.listResources("skill")).toEqual([{
      name: "release", path: "release/SKILL.md", scope: "project",
      pack: { id: "demo", name: "demo", upstreamVersion: "1.2.3", commit: "abc1234", updatable: true }
    }]);
  });

  it.each(["success", "local edit", "trash failure"])("protects installed Skill files during an upgrade with %s", async scenario => {
    Object.assign(vscode.workspace, { workspaceFolders: [{ uri: vscode.Uri.file(root) }] });
    Object.assign(application, { workspaceTrusted: true });
    const project = join(root, ".dext");
    await mkdir(join(project, "skill-packs", "demo"), { recursive: true });
    await mkdir(join(project, "skills", "alpha"), { recursive: true });
    await mkdir(join(project, "skills", "beta"), { recursive: true });
    const oldManifest = {
      name: "demo", version: 2, source: "https://github.com/acme/demo", upstreamVersion: "1.0.0", commit: "old",
      importedAt: "2026-10-01T00:00:00.000Z",
      skills: [
        { id: "alpha", name: "alpha", description: "Alpha", directory: "skills/alpha", agent: "shared", file: "skills/alpha/SKILL.md", commands: [], warnings: [] },
        { id: "beta", name: "beta", description: "Beta", directory: "skills/beta", agent: "shared", file: "skills/beta/SKILL.md", commands: [], warnings: [] }
      ],
      commands: [], analysis: { mode: "deterministic", selected: ["skills/alpha", "skills/beta"], excluded: [], skipped: [] }
    };
    await writeFile(join(project, "skill-packs", "demo", "pack.json"), JSON.stringify(oldManifest));
    await writeFile(join(project, "skills", "alpha", "SKILL.md"), "# Alpha v1\n");
    await writeFile(join(project, "skills", "beta", "SKILL.md"), "# Beta\n");
    const nextManifest = {
      ...oldManifest, upstreamVersion: "2.0.0", commit: "new",
      skills: [
        oldManifest.skills[0]!,
        { id: "gamma", name: "gamma", description: "Gamma", directory: "skills/gamma", agent: "shared", file: "skills/gamma/SKILL.md", commands: [], warnings: [] }
      ]
    };
    const imported = {
      draft: { name: "alpha", content: "# Alpha v2", files: [
        { path: "skills/alpha/reference.md", content: "Alpha reference v2" },
        { path: "skills/gamma/SKILL.md", content: "# Gamma\n" },
        { path: "skill-packs/demo/pack.json", content: `${JSON.stringify(nextManifest, null, 2)}\n` },
        { path: "skill-packs/demo/SOURCE.md", content: "# Demo\n" }
      ] },
      report: "# Demo", manifest: nextManifest, primarySkillId: "alpha"
    };
    const importPack = vi.fn(async () => imported);
    Object.assign(application, { importSkillPack: importPack });
    const confirm = vi.fn(async () => true);
    const trash = vi.fn(async (path: string) => rm(path, { recursive: true, force: true }));
    if (scenario === "local edit") {
      const plan = await application.prepareSkillUpgrade("demo", "project");
      await writeFile(join(project, "skills", "alpha", "SKILL.md"), "local edit");
      await expect(plan.commit({ confirm, dirtyPaths: () => [], trash })).rejects.toThrow("changed while confirming");
      expect(trash).not.toHaveBeenCalled();
      return;
    }
    if (scenario === "trash failure") {
      trash.mockImplementationOnce(path => rm(path, { recursive: true, force: true })).mockRejectedValueOnce(new Error("trash unavailable"));
      await expect(application.upgradeSkillPack("demo", "project", { confirm, dirtyPaths: () => [], trash })).rejects.toThrow("previous pack was restored");
      expect(await readFile(join(project, "skills", "alpha", "SKILL.md"), "utf8")).toBe("# Alpha v1\n");
      return;
    }
    const result = await application.upgradeSkillPack("demo", "project", { confirm, dirtyPaths: () => [], trash });
    expect(result).toMatchObject({ updated: true, name: "demo", from: "v1.0.0", to: "v2.0.0" });
    expect(importPack).toHaveBeenCalledWith("https://github.com/acme/demo", expect.objectContaining({ analyzer: expect.any(Function) }));
    expect(confirm).toHaveBeenCalledOnce();
    expect(trash.mock.calls.map(([path]) => path.replaceAll("\\", "/"))).toEqual([
      `${project}/skills/alpha`.replaceAll("\\", "/"),
      `${project}/skills/beta`.replaceAll("\\", "/"),
      `${project}/skill-packs/demo`.replaceAll("\\", "/")
    ]);
    await expect(readFile(join(project, "skills", "beta", "SKILL.md"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(join(project, "skills", "alpha", "SKILL.md"), "utf8")).toBe("# Alpha v2\n");
    expect(await readFile(join(project, "skills", "gamma", "SKILL.md"), "utf8")).toBe("# Gamma\n");
    expect(await readFile(join(project, "skill-packs", "demo", "pack.json"), "utf8")).toContain('"upstreamVersion": "2.0.0"');
  });

  it("does not rewrite or ask to confirm a pack already at the latest commit", async () => {
    Object.assign(vscode.workspace, { workspaceFolders: [{ uri: vscode.Uri.file(root) }] });
    Object.assign(application, { workspaceTrusted: true });
    const project = join(root, ".dext");
    await mkdir(join(project, "skill-packs", "demo"), { recursive: true });
    await mkdir(join(project, "skills", "alpha"), { recursive: true });
    const installed = {
      name: "demo", version: 2, source: "https://github.com/acme/demo", upstreamVersion: "1.0.0", commit: "same",
      importedAt: "2026-10-01T00:00:00.000Z",
      skills: [{ id: "alpha", name: "alpha", description: "Alpha", directory: "skills/alpha", agent: "shared", file: "skills/alpha/SKILL.md", commands: [], warnings: [] }],
      commands: [], analysis: { mode: "deterministic", selected: ["skills/alpha"], excluded: [], skipped: [] }
    };
    await writeFile(join(project, "skill-packs", "demo", "pack.json"), JSON.stringify(installed));
    await writeFile(join(project, "skills", "alpha", "SKILL.md"), "# Alpha\n");
    Object.assign(application, {
      importSkillPack: vi.fn(async () => ({ draft: { name: "alpha", content: "# Alpha\n" }, report: "", manifest: installed, primarySkillId: "alpha" }))
    });
    const confirm = vi.fn(async () => true);
    const result = await application.upgradeSkillPack("demo", "project", { confirm, dirtyPaths: () => [], trash: vi.fn() });
    expect(result).toMatchObject({ updated: false, from: "v1.0.0", to: "v1.0.0" });
    expect(confirm).not.toHaveBeenCalled();
    expect(await readFile(join(project, "skills", "alpha", "SKILL.md"), "utf8")).toBe("# Alpha\n");
  });

  it("installs hooks a same-commit pack was imported without", async () => {
    Object.assign(vscode.workspace, { workspaceFolders: [{ uri: vscode.Uri.file(root) }] });
    Object.assign(application, { workspaceTrusted: true });
    const project = join(root, ".dext");
    await mkdir(join(project, "skill-packs", "demo"), { recursive: true });
    await mkdir(join(project, "skills", "alpha"), { recursive: true });
    const installed = {
      name: "demo", version: 2, source: "https://github.com/acme/demo", upstreamVersion: "1.0.0", commit: "same",
      importedAt: "2026-10-01T00:00:00.000Z",
      skills: [{ id: "alpha", name: "alpha", description: "Alpha", directory: "skills/alpha", agent: "shared", file: "skills/alpha/SKILL.md", commands: [], warnings: [] }],
      commands: [], analysis: { mode: "deterministic", selected: ["skills/alpha"], excluded: [], skipped: [] }
    };
    await writeFile(join(project, "skill-packs", "demo", "pack.json"), JSON.stringify(installed));
    await writeFile(join(project, "skills", "alpha", "SKILL.md"), "# Alpha\n");
    const nextManifest = {
      ...installed,
      hooks: [{ agent: "claude", event: "SessionStart", command: "node activate.js", source: "hooks/hooks.json", root: "" }]
    };
    Object.assign(application, {
      importSkillPack: vi.fn(async () => ({
        draft: {
          name: "alpha", content: "# Alpha\n", files: [
            { path: "skill-packs/demo/upstream/hooks/hooks.json", content: "{}\n" },
            { path: "skill-packs/demo/pack.json", content: `${JSON.stringify(nextManifest, null, 2)}\n` },
            { path: "skill-packs/demo/SOURCE.md", content: "# Demo\n" }
          ]
        },
        report: "# Demo", manifest: nextManifest, primarySkillId: "alpha"
      }))
    });
    const confirm = vi.fn(async () => true);
    const trash = vi.fn(async (path: string) => rm(path, { recursive: true, force: true }));
    const result = await application.upgradeSkillPack("demo", "project", { confirm, dirtyPaths: () => [], trash });
    // The commit is unchanged, but the pack gained the files its hooks read.
    expect(result).toMatchObject({ updated: true });
    expect(confirm).toHaveBeenCalledOnce();
    expect(await readFile(join(project, "skill-packs", "demo", "upstream", "hooks", "hooks.json"), "utf8")).toBe("{}\n");
  });

  it("refreshes release metadata without replacing a pack whose files are unchanged", async () => {    Object.assign(vscode.workspace, { workspaceFolders: [{ uri: vscode.Uri.file(root) }] });
    Object.assign(application, { workspaceTrusted: true });
    const project = join(root, ".dext");
    await mkdir(join(project, "skill-packs", "demo"), { recursive: true });
    await mkdir(join(project, "skills", "alpha"), { recursive: true });
    const installed = {
      name: "demo", version: 2, source: "https://github.com/acme/demo", releaseTag: "v5.3.2", upstreamVersion: "5.3.2", commit: "09c434a",
      importedAt: "2026-10-26T00:00:00.000Z",
      skills: [{ id: "alpha", name: "alpha", description: "Alpha", directory: "skills/alpha", agent: "shared", file: "skills/alpha/SKILL.md", commands: [], warnings: [] }],
      commands: [], analysis: { mode: "deterministic", selected: ["skills/alpha"], excluded: [], skipped: [] }
    };
    await writeFile(join(project, "skill-packs", "demo", "pack.json"), JSON.stringify(installed));
    await writeFile(join(project, "skills", "alpha", "SKILL.md"), "# Alpha\n");
    const nextManifest = { ...installed, commit: "16352ac", importedAt: "2026-10-27T00:00:00.000Z" };
    Object.assign(application, {
      importSkillPack: vi.fn(async () => ({
        draft: {
          name: "alpha", content: "# Alpha\n", files: [
            { path: "skill-packs/demo/pack.json", content: `${JSON.stringify(nextManifest, null, 2)}\n` },
            { path: "skill-packs/demo/SOURCE.md", content: "# Demo release\n" }
          ]
        },
        report: "# Demo release", manifest: nextManifest, primarySkillId: "alpha"
      }))
    });
    const confirm = vi.fn(async () => true);
    const trash = vi.fn();
    const preview = await application.prepareSkillUpgrade("demo", "project");
    expect(preview.item.status).toBe("available");
    expect(await readFile(join(project, "skill-packs", "demo", "pack.json"), "utf8")).toBe(JSON.stringify(installed));
    const result = await preview.commit({ confirm, dirtyPaths: () => [], trash });
    expect(result).toMatchObject({ updated: false, refreshed: true, from: "v5.3.2", to: "v5.3.2" });
    expect(confirm).not.toHaveBeenCalled();
    expect(trash).not.toHaveBeenCalled();
    expect(await readFile(join(project, "skills", "alpha", "SKILL.md"), "utf8")).toBe("# Alpha\n");
    const written = JSON.parse(await readFile(join(project, "skill-packs", "demo", "pack.json"), "utf8")) as { commit?: string };
    expect(written.commit).toBe("16352ac");
    expect(await readFile(join(project, "skill-packs", "demo", "SOURCE.md"), "utf8")).toBe("# Demo release\n");
  });

  it("explains a same-version replacement by commit instead of repeating the version", async () => {
    Object.assign(vscode.workspace, { workspaceFolders: [{ uri: vscode.Uri.file(root) }] });
    Object.assign(application, { workspaceTrusted: true });
    const project = join(root, ".dext");
    await mkdir(join(project, "skill-packs", "demo"), { recursive: true });
    await mkdir(join(project, "skills", "alpha"), { recursive: true });
    const installed = {
      name: "demo", version: 2, source: "https://github.com/acme/demo", releaseTag: "v5.3.2", upstreamVersion: "5.3.2", commit: "09c434a",
      importedAt: "2026-10-26T00:00:00.000Z",
      skills: [{ id: "alpha", name: "alpha", description: "Alpha", directory: "skills/alpha", agent: "shared", file: "skills/alpha/SKILL.md", commands: [], warnings: [] }],
      commands: [], analysis: { mode: "deterministic", selected: ["skills/alpha"], excluded: [], skipped: [] }
    };
    await writeFile(join(project, "skill-packs", "demo", "pack.json"), JSON.stringify(installed));
    await writeFile(join(project, "skills", "alpha", "SKILL.md"), "# Alpha main\n");
    const nextManifest = { ...installed, commit: "16352ac", importedAt: "2026-10-27T00:00:00.000Z" };
    Object.assign(application, {
      importSkillPack: vi.fn(async () => ({
        draft: {
          name: "alpha", content: "# Alpha release\n", files: [
            { path: "skill-packs/demo/pack.json", content: `${JSON.stringify(nextManifest, null, 2)}\n` },
            { path: "skill-packs/demo/SOURCE.md", content: "# Demo release\n" }
          ]
        },
        report: "# Demo release", manifest: nextManifest, primarySkillId: "alpha"
      }))
    });
    let detail = "";
    const confirm = vi.fn(async (plan: { detail: string }) => { detail = plan.detail; return true; });
    const trash = vi.fn(async (path: string) => rm(path, { recursive: true, force: true }));
    const result = await application.upgradeSkillPack("demo", "project", { confirm, dirtyPaths: () => [], trash });
    expect(result).toMatchObject({ updated: true, from: "v5.3.2", to: "v5.3.2", commitFrom: "09c434a", commitTo: "16352ac" });
    expect(confirm).toHaveBeenCalledOnce();
    expect(detail).toContain("Version v5.3.2 is unchanged");
    expect(detail).toContain("commit 09c434a");
    expect(detail).toContain("16352ac");
    expect(detail).not.toContain("From v5.3.2 to v5.3.2");
    expect(await readFile(join(project, "skills", "alpha", "SKILL.md"), "utf8")).toBe("# Alpha release\n");
  });

  it("blocks an update with unsaved files inside the pack", async () => {
    Object.assign(vscode.workspace, { workspaceFolders: [{ uri: vscode.Uri.file(root) }] });
    Object.assign(application, { workspaceTrusted: true });
    const project = join(root, ".dext");
    await mkdir(join(project, "skill-packs", "demo"), { recursive: true });
    await mkdir(join(project, "skills", "alpha"), { recursive: true });
    const installed = {
      name: "demo", version: 2, source: "https://github.com/acme/demo", commit: "old",
      importedAt: "2026-10-01T00:00:00.000Z",
      skills: [{ id: "alpha", name: "alpha", description: "Alpha", directory: "skills/alpha", agent: "shared", file: "skills/alpha/SKILL.md", commands: [], warnings: [] }],
      commands: [], analysis: { mode: "deterministic", selected: ["skills/alpha"], excluded: [], skipped: [] }
    };
    await writeFile(join(project, "skill-packs", "demo", "pack.json"), JSON.stringify(installed));
    await writeFile(join(project, "skills", "alpha", "SKILL.md"), "# Alpha\n");
    Object.assign(application, {
      importSkillPack: vi.fn(async () => ({
        draft: { name: "alpha", content: "# Alpha 2\n", files: [{ path: "skill-packs/demo/pack.json", content: "{}" }] },
        report: "", manifest: { ...installed, commit: "new" }, primarySkillId: "alpha"
      }))
    });
    const confirm = vi.fn(async () => true);
    await expect(application.upgradeSkillPack("demo", "project", {
      confirm, dirtyPaths: () => [join(project, "skills", "alpha", "SKILL.md")], trash: vi.fn()
    })).rejects.toThrow("unsaved files");
    expect(confirm).not.toHaveBeenCalled();
  });

  it("lists nested resources and reads MCP names independently of filenames", async () => {
    await mkdir(join(root, "api/team"), { recursive: true });
    await writeFile(join(root, "api/team/lookup.ts"), "export function lookup() { return 1; }\n");
    await writeFile(join(root, "api/team/ignore.md"), "Not an API");
    await mkdir(join(root, "mcp"));
    await writeFile(join(root, "mcp/settings.jsonc"), '{"name":"server","transport":"stdio","command":"node","tools":[]}');
    expect(await application.listResources("api")).toEqual([{ name: "team.lookup", path: "team/lookup.ts", scope: "global" }]);
    expect(await application.readResource("mcp", "global", "settings.jsonc", "settings")).toMatchObject({ name: "server", path: "settings.jsonc" });
  });

  it("discovers nested MCP manifests and classifies them by directory", async () => {
    await mkdir(join(root, "mcp/git"), { recursive: true });
    await writeFile(join(root, "mcp/git/server.jsonc"), '{"name":"server","transport":"stdio","command":"node","tools":[]}');
    expect(await application.listResources("mcp")).toEqual([{ name: "server", path: "git/server.jsonc", scope: "global" }]);
    expect(resourcePathSegments("mcp", "git/server.jsonc")).toEqual(["git", "server.jsonc"]);
    const dataSource = createFileResourceDataSource({
      roots: () => ({ global: root }),
      listFiles: kind => application.listResources(kind),
      readFile: entry => readFile(entry.source.path!, "utf8")
    });
    const [manifest] = await dataSource.list(["mcp"], "");
    expect(manifest).toMatchObject({ kind: "mcp", name: "server", path: "git/server.jsonc", group: "git" });
    expect((await dataSource.definition("mcp:global:git/server.jsonc"))?.content).toContain('"name":"server"');
  });

  it("documents the single-purpose wrapper rule when creating an API", () => {
    const prompt = resourcePrompt({ type: "api", scope: "global" }, "Create an API");
    expect(prompt).toContain("only one of ask, agent, plan, skill, template or terminal once");
    expect(prompt).toContain("Compose wrappers and helpers in the entry function");
    expect(prompt).toContain("template()");
    expect(prompt).not.toContain("askForPlan");
  });

  it("blocks a new API that mixes top-level API calls", async () => {
    application.setApiFlowAnalyzer((content, name) => describeApiFlow(content, undefined, name));
    const resource: ResourceSession = { type: "api", scope: "global", draft: {
      name: "mixed",
      content: 'import { ask, agent } from "dext";\nexport function mixed() { return Promise.all([ask({}), agent({})]); }'
    } };
    await expect(application.saveResource(resource)).rejects.toThrow(/mixed/);
    await expect(application.saveResource(resource)).rejects.toThrow(/ask and agent/);
    await expect(application.saveResource(resource)).rejects.toThrow(/one named wrapper|own named wrapper/);
    expect(await readdir(root)).toEqual([]);
  });

  it("only warns when an existing API breaks the wrapper rule", async () => {
    const resource: ResourceSession = { type: "api", scope: "global", draft: {
      name: "legacy",
      content: 'import { ask } from "dext";\nexport function legacy() { return ask({}); }'
    } };
    resource.target = await application.saveResource(resource);
    application.setApiFlowAnalyzer((content, name) => describeApiFlow(content, undefined, name));
    resource.draft = {
      name: "legacy",
      content: 'import { ask, agent } from "dext";\nexport function legacy() { return Promise.all([ask({}), agent({})]); }'
    };
    await expect(application.saveResource(resource)).resolves.toMatchObject({ name: "legacy" });
  });

  it("surfaces flow issues in the generated draft text", async () => {
    application.setApiFlowAnalyzer((content, name) => describeApiFlow(content, undefined, name));
    const content = 'import { ask, agent } from "dext";\nexport function mixed() { return Promise.all([ask({}), agent({})]); }';
    const execute = vi.fn(async () => ({ result: { kind: "ask", text: JSON.stringify({ name: "mixed", content }) } }));
    Object.assign(application, { runtime: { executeConversation: execute } });
    const result = await application.draftResource({ type: "api", scope: "global" }, "Create an API");
    expect(result.draft.content).toBe(content);
    const text = result.response.kind === "workflow" ? (result.response.executions[0]!.result as { text: string }).text : "";
    expect(text).toContain("API flow issues:");
    expect(text).toContain("mixed");
    expect(text).toContain("wrapper");
    expect(await readdir(root)).toEqual([]);
  });

  it("uses a conversation schema for resource drafts without duplicating the format instruction", async () => {
    const execute = vi.fn(async () => ({ result: { kind: "ask", text: JSON.stringify({ name: "review.md", content: "Body", files: null }) } }));
    Object.assign(application, { runtime: { supportsConversationSchema: () => true, executeConversation: execute } });
    const result = await application.draftResource({ type: "rule", scope: "global" }, "Create");
    expect(result.draft.content).toBe("Body");
    expect(execute).toHaveBeenCalledWith("ask", expect.not.stringContaining("Return exactly one JSON object"),
      expect.anything(), { outputSchema: expect.objectContaining({ required: ["name", "content"] }) });
  });

  it("uses edits saved in the opened file for the next revision and retires creation undo", async () => {
    const execute = vi.fn(async () => ({ result: { kind: "ask", text: JSON.stringify({ name: "review", content: "Revised" }) } }));
    Object.assign(application, { runtime: { executeConversation: execute } });
    const target = await application.saveResource({ type: "rule", scope: "global", draft: { name: "review", content: "Original" } });
    const resource: ResourceSession = { type: "rule", scope: "global", target, saved: true, created: true };
    await writeFile(join(root, "rules/review.md"), "My manual edit");

    const { draft } = await application.draftResource(resource, "Revise my edit");

    expect(execute).toHaveBeenCalledWith("ask", expect.stringContaining("My manual edit"), expect.anything());
    expect(resource.created).toBeUndefined();
    expect((await application.saveResource({ ...resource, draft })).content).toBe("Revised\n");
  });

  it("generates a read-only draft using the current content and attachment context without writing files", async () => {
    const execute = vi.fn(async () => ({ result: { kind: "ask", text: JSON.stringify({ name: "review", content: "Revised rule" }) } }));
    Object.assign(application, { runtime: { executeConversation: execute } });
    const resource: ResourceSession = { type: "rule", scope: "global", target: { name: "review", path: "review.md", content: "Original rule" } };
    const result = await application.draftResource(resource, "Make it concise", { agentSessionId: "one" });
    expect(execute.mock.calls[0]).toEqual(["ask", expect.stringContaining("Original rule"), { agentSessionId: "one" }]);
    expect(execute.mock.calls[0]).toEqual(["ask", expect.stringContaining("Resolved attachment context"), expect.anything()]);
    expect(result.draft.content).toBe("Revised rule");
    expect(await readdir(root)).toEqual([]);
    resource.draft = result.draft;
    expect(resourcePrompt(resource, "Continue")).toContain("Revised rule");
  });

  it("rejects import outside a pristine new Skill before calling the model", async () => {
    const execute = vi.fn();
    Object.assign(application, { runtime: { executeConversation: execute } });
    const cases: ResourceSession[] = [
      { type: "rule", scope: "global" },
      { type: "skill", scope: "global", target: { name: "review", path: "review/SKILL.md", content: "# Review" } },
      { type: "skill", scope: "global", draft: { name: "review", content: "# Review" } }
    ];
    for (const resource of cases) {
      await expect(application.draftSkillImport(resource, "https://github.com/acme/skills"))
        .rejects.toThrow("Import is only available for a new Skill with no existing draft.");
    }
    expect(execute).not.toHaveBeenCalled();
  });

  it("builds an imported Skill pack draft without calling the model and renders the report first", async () => {
    const execute = vi.fn();
    Object.assign(application, { runtime: { executeConversation: execute } });
    const manifest = {
      name: "demo",
      version: 1 as const,
      source: "https://github.com/acme/demo",
      importedAt: "2026-10-26T00:00:00.000Z",
      skills: [
        { id: "demo", name: "Demo", description: "Example skill", directory: "skills/demo", commands: [], warnings: [] },
        { id: "demo-audit", name: "Audit", description: "Audit code", directory: "skills/demo-audit", commands: [], warnings: [] }
      ],
      commands: [],
      analysis: { mode: "deterministic" as const, selected: ["skills/demo", "skills/demo-audit"], excluded: [], skipped: [] }
    };
    const imported = {
      primarySkillId: "demo",
      report: "# demo skill pack\n\nDiscovery: deterministic",
      manifest,
      draft: {
        name: "demo",
        content: "---\nname: demo\ndescription: Example skill\n---\n# Demo\n",
        files: [
          { path: "skills/demo-audit/SKILL.md", content: "---\nname: Audit\n---\n# Audit\n" },
          { path: "skill-packs/demo/pack.json", content: JSON.stringify(manifest) },
          { path: "skill-packs/demo/SOURCE.md", content: "# demo skill pack" }
        ]
      }
    };
    const importSkillPack = vi.fn(async () => imported);
    Object.assign(application, { importSkillPack });
    const resource: ResourceSession = { type: "skill", scope: "global" };
    const result = await application.draftSkillImport(resource, "https://github.com/acme/demo");
    expect(importSkillPack).toHaveBeenCalledWith("https://github.com/acme/demo", expect.objectContaining({
      analyzer: expect.any(Function)
    }));
    expect(execute).not.toHaveBeenCalled();
    expect(resource.origin).toBe("import");
    expect(result.draft).toEqual(imported.draft);
    const { text } = result.result;
    expect(text.indexOf("Discovery: deterministic")).toBeLessThan(text.indexOf("- skills/demo/SKILL.md"));
    expect(text).toContain("- skills/demo-audit/SKILL.md");
    expect(text).toContain("- skill-packs/demo/pack.json");

    // Retrying an import turn replaces its own unsaved draft.
    resource.draft = result.draft;
    await expect(application.draftSkillImport(resource, "https://github.com/acme/demo"))
      .resolves.toMatchObject({ draft: imported.draft });
  });

  function useSkillArchive(files: Map<string, Uint8Array>): string {
    const url = "https://github.com/acme/demo";
    const source = { kind: "repo" as const, owner: "acme", repo: "demo", path: "", repositoryUrl: url };
    Object.assign(application, {
      importSkillPack: (input: string, options: ImportSkillPackOptions) =>
        importSkillPack(input, { ...options, archive: { source, ref: "main", commit: "abc1234", files } })
    });
    return url;
  }

  it("previews public Skills inline and preserves deselections when a same-commit upgrade finds a companion", async () => {
    const files = new Map([
      ["demo/SKILL.md", new TextEncoder().encode("# Demo\n\nDraw charts.")],
      ["extra/SKILL.md", new TextEncoder().encode("# Extra\n\nExtra charts.")],
      ["private/SKILL.md", new TextEncoder().encode("---\nmetadata: {internal: true}\n---\nMaintenance.")]
    ]);
    const url = useSkillArchive(files);
    const signal = new AbortController().signal;
    const form = vi.fn<UiInteraction["form"]>(async (definition) => validateUiFormResult(definition, {
      kind: "ui", type: "form", status: "submitted", answers: { skills0: { type: "checkbox", selected: ["demo"] } }
    }));
    const resource: ResourceSession = { type: "skill", scope: "global" };

    const { draft } = await application.draftSkillImport(resource, url, { ui: { form }, signal });
    expect(form.mock.calls[0]?.[1]).toBe(signal);
    expect(form.mock.calls[0]?.[0]).toMatchObject({
      presentation: "inline", notify: true, submit_label: "Continue import",
      selectionReview: { skipped: [expect.stringContaining("private · Internal Skill")] },
      fields: [{ type: "checkbox", default: ["demo", "extra"], options: [
        { label: "demo", value: "demo", description: "Draw charts.", detail: expect.stringMatching(/repository name[\s\S]*demo\/SKILL.md/) },
        { label: "extra", value: "extra", description: "Extra charts.", detail: expect.stringContaining("extra/SKILL.md") }
      ] }]
    });
    await application.saveResource({ ...resource, draft });
    expect(await readdir(join(root, "skills"))).toEqual(["demo"]);

    files.set("new/SKILL.md", new TextEncoder().encode("# New\n\nNew charts."));
    const confirm = vi.fn(async () => true);
    const result = await application.upgradeSkillPack("demo", "global", {
      confirm, dirtyPaths: () => [], trash: async (path) => rm(path, { recursive: true })
    });
    expect(result.updated).toBe(true);
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ detail: expect.stringContaining("Added Skills: new.") }));
    expect(form).toHaveBeenCalledOnce();
    expect((await readdir(join(root, "skills"))).sort()).toEqual(["demo", "new"]);
    expect(await readFile(join(root, "skill-packs/demo/SOURCE.md"), "utf8")).toContain("extra: Not selected by the user.");
  });

  it("cancels the inline Skill review without creating a draft or writing files", async () => {
    const url = useSkillArchive(new Map([["a/SKILL.md", Buffer.from("# A")], ["b/SKILL.md", Buffer.from("# B")]]));
    const resource: ResourceSession = { type: "skill", scope: "global" };
    await expect(application.draftSkillImport(resource, url, { ui: {
      form: async () => ({ kind: "ui", type: "form", status: "cancelled", answers: {} })
    } })).rejects.toThrow("Skill import stopped by user");
    expect(resource.origin).toBeUndefined();
    expect(await readdir(root)).toEqual([]);
  });

  it("opens the GitHub review from the creation form and drafts only the confirmed Skill", async () => {
    const url = useSkillArchive(new Map(Array.from({ length: 12 }, (_, index) =>
      [`tool-${index}/SKILL.md`, Buffer.from("# Tool")])));
    const broker = new UiInteractionBroker();
    const events: UiInteractionState[] = [];
    const ui: UiInteraction = {
      form: async () => { throw new Error("Expected a live review"); },
      open: (form, handlers, signal) => broker.open("session", "turn", form, handlers, signal, event => events.push(event))
    };
    const reply = (action: string, selected: string[]) => {
      const { requestId, revision } = events.at(-1)!;
      return broker.respond("session", "turn", requestId, {
        kind: "ui", type: "form", status: "submitted", action, answers: { skills0: { type: "checkbox", selected } }
      }, revision);
    };
    const method = { ...BUILTIN_METHODS.find(entry => entry.id === "api.create")!, source: "builtin" as const };
    const pending = application.draftCodeResource({
      method, invocation: { kind: "invocation", method: method.id, arguments: [], source: "code" },
      arguments: {}, context: [], metadata: { ui }
    });
    try {
      const form = events[0]!;
      expect(form.form.title).toBe("Create resource");
      const answers = { type: { type: "select", selected: ["import"] }, scope: { type: "select", selected: ["global"] } };
      expect(broker.respond("session", "turn", form.requestId, {
        kind: "ui", type: "form", status: "changed", name: "type", answers
      }, form.revision)).toBe(true);
      expect(broker.respond("session", "turn", form.requestId, {
        kind: "ui", type: "form", status: "submitted", action: "submit", answers: { ...answers, url: { type: "input", value: url } }
      }, events.at(-1)!.revision)).toBe(true);
      await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ revision: 0, status: "waiting",
        form: { fields: expect.arrayContaining([expect.objectContaining({ id: "skills0" })]) } }));
      expect(reply("preview", ["tool-1", "tool-9"])).toBe(true);
      await Promise.resolve();
      expect(events.at(-1)).toMatchObject({ status: "waiting", feedback: "Last preview (2)\ntool-1\ntool-9", busy: false });
      expect(reply("submit", ["tool-8"])).toBe(true);
      expect((await pending).resource).toMatchObject({ type: "skill", scope: "global", origin: "import", saved: false, draft: { name: "tool-8" } });
      expect(events.at(-1)?.feedback).toBeUndefined();
    } finally {
      broker.dispose();
      await pending.catch(() => undefined);
    }
  });

  it("lets the user choose only the last Skill across multiple checkbox groups", async () => {
    const url = useSkillArchive(new Map(Array.from({ length: UI_LIMITS.options + 1 }, (_, index) =>
      [`tool-${index.toString().padStart(3, "0")}/SKILL.md`, Buffer.from("# Tool")])));
    const last = `tool-${UI_LIMITS.options}`;
    const form = vi.fn<UiInteraction["form"]>(async (definition) => {
      const submit = { kind: "ui", type: "form", status: "submitted" };
      expect(() => validateUiFormResult(definition, { ...submit, answers: {} })).toThrow("Select at least one option");
      return validateUiFormResult(definition, { ...submit, answers: { skills1: { type: "checkbox", selected: [last] } } });
    });
    const { draft } = await application.draftSkillImport({ type: "skill", scope: "global" }, url, { ui: { form } });
    expect(form).toHaveBeenCalledOnce();
    expect(draft.name).toBe(last);
    expect(draft.files?.some(({ path }) => path.startsWith("skills/"))).toBe(false);
  });

  it("routes the ambiguity analyzer through structured output or an Ask fallback and emits one status", async () => {
    const imported = {
      primarySkillId: "review",
      report: "report",
      manifest: {} as never,
      draft: {
        name: "review", content: "# Review\n",
        files: [{ path: "skill-packs/p/pack.json", content: "{}" }]
      }
    };
    let analyzer: ((request: unknown) => Promise<unknown>) | undefined;
    Object.assign(application, {
      importSkillPack: vi.fn(async (_input: string, options: { analyzer: (request: unknown) => Promise<unknown> }) => {
        analyzer = options.analyzer;
        return imported;
      }),
      agents: {
        currentSelection: () => ({ profileId: "codex", model: "gpt-5", reasoningEffort: "high", speed: "standard", serviceTier: "default" }),
        list: () => [{ id: "codex", provider: "codex", label: "Codex", command: "codex", models: ["gpt-5"] }]
      }
    });
    const registry = new MethodRegistry();
    registry.registerMany(BUILTIN_METHODS, "builtin");
    const runtime = new DextRuntime(registry, new ContextResolver({
      selection: async () => undefined, activeFile: async () => undefined,
      file: async () => undefined, symbol: async () => undefined, dir: async () => undefined
    }));
    runtime.setAgentProfiles([
      { id: "codex", provider: "codex", label: "Codex", command: "codex", models: ["gpt-5"] },
      { id: "deepseek-harness", provider: "deepseek-harness", label: "Harness", command: "dsh", models: [] }
    ]);
    const answer = JSON.stringify({ packName: "p", skillDirectories: ["skills/review"], excluded: [], confidence: "high", summary: "ok" });
    const structured = vi.fn<(request: AgentStructuredRequest) => Promise<string>>().mockResolvedValue(answer);
    const asked = vi.fn(async () => answer);
    runtime.setAgentRunner({ run: vi.fn(), runStructured: structured, runConversation: asked });
    const onAgentEvent = vi.fn();
    Object.assign(application, { runtime });
    await application.draftSkillImport({ type: "skill", scope: "global" }, "https://github.com/acme/skills", {
      onAgentEvent,
      model: "gpt-5", reasoningEffort: "high", speed: "standard", serviceTier: "default"
    });
    const selection = await analyzer!({
      repository: "https://github.com/acme/skills",
      sourceUrl: "https://github.com/acme/skills",
      candidates: [{ directory: "skills/review", id: "review", fileCount: 1, shallow: "ok" }]
    });
    expect(selection).toMatchObject({ packName: "p", skillDirectories: ["skills/review"] });
    expect(structured).toHaveBeenCalledOnce();
    expect(asked).not.toHaveBeenCalled();
    expect(onAgentEvent).toHaveBeenCalledOnce();
    expect(onAgentEvent.mock.calls[0]?.[0]).toMatchObject({ title: "Analyzing repository structure" });
    const metadata = structured.mock.calls[0]?.[0];
    expect(metadata).toMatchObject({ profile: { id: "codex" }, model: "gpt-5", reasoningEffort: "high", speed: "standard", serviceTier: "default" });
    expect(metadata).not.toHaveProperty("ui");
    expect(metadata).not.toHaveProperty("conversationContext");

    // Harness cannot use the provider structured-output channel, so it asks.
    Object.assign(application, {
      agents: {
        currentSelection: () => ({ profileId: "deepseek-harness" }),
        list: () => [{ id: "deepseek-harness", provider: "deepseek-harness", label: "Harness", command: "dsh", models: [] }]
      }
    });
    await application.draftSkillImport({ type: "skill", scope: "global" }, "https://github.com/acme/skills");
    await analyzer!({
      repository: "https://github.com/acme/skills", sourceUrl: "https://github.com/acme/skills",
      candidates: [{ directory: "skills/review", id: "review", fileCount: 1, shallow: "ok" }]
    });
    expect(asked).toHaveBeenCalledOnce();
    expect(structured).toHaveBeenCalledOnce();

    // An unsupported structured channel falls back to Ask.
    runtime.setAgentRunner({ run: vi.fn(), runConversation: asked });
    Object.assign(application, {
      agents: {
        currentSelection: () => ({ profileId: "codex" }),
        list: () => [{ id: "codex", provider: "codex", label: "Codex", command: "codex", models: [] }]
      }
    });
    await application.draftSkillImport({ type: "skill", scope: "global" }, "https://github.com/acme/skills");
    await analyzer!({
      repository: "https://github.com/acme/skills", sourceUrl: "https://github.com/acme/skills",
      candidates: [{ directory: "skills/review", id: "review", fileCount: 1, shallow: "ok" }]
    });
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it("rejects invalid imports before analysis and a bare GitHub URL in a Skill description", async () => {
    const execute = vi.fn();
    const importSkillPack = vi.fn();
    Object.assign(application, { runtime: { executeConversation: execute }, importSkillPack });
    await expect(application.draftSkillImport({ type: "skill", scope: "global" }, "describe a skill"))
      .rejects.toThrow("Import needs a single public GitHub");
    expect(importSkillPack).not.toHaveBeenCalled();
    await expect(application.draftResource({ type: "skill", scope: "global" }, "https://github.com/acme/demo"))
      .rejects.toThrow("Choose Skill from GitHub");
    expect(execute).not.toHaveBeenCalled();
  });

  it("preflights existing pack and skill targets again before writing", async () => {
    const imported = {
      primarySkillId: "demo",
      report: "report",
      manifest: {} as never,
      draft: {
        name: "demo",
        content: "---\nname: demo\n---\n# Demo\n",
        files: [
          { path: "skills/demo-audit/SKILL.md", content: "# Audit\n" },
          { path: "skill-packs/demo/pack.json", content: "{}" }
        ]
      }
    };
    Object.assign(application, { importSkillPack: vi.fn(async () => imported) });
    await mkdir(join(root, "skill-packs", "demo"), { recursive: true });
    await expect(application.draftSkillImport({ type: "skill", scope: "global" }, "https://github.com/acme/demo"))
      .rejects.toThrow("already installed");

    await rm(join(root, "skill-packs"), { recursive: true, force: true });
    await mkdir(join(root, "skills", "demo-audit"), { recursive: true });
    await expect(application.draftSkillImport({ type: "skill", scope: "global" }, "https://github.com/acme/demo"))
      .rejects.toThrow("Skill 'demo-audit' already exists");

    // A target created between draft and Create is re-checked and nothing is staged.
    await rm(join(root, "skills"), { recursive: true, force: true });
    Object.assign(application, { importSkillPack: vi.fn(async () => imported) });
    const resource: ResourceSession = { type: "skill", scope: "global", origin: "import" };
    await mkdir(join(root, "skill-packs", "demo"), { recursive: true });
    await expect(application.saveResource({ ...resource, draft: imported.draft })).rejects.toThrow("already installed");
    await expect(readdir(join(root, "skills"))).rejects.toThrow();
  });

  it("writes every pack file and reloads a grouped skill catalog", async () => {
    const manifest = {
      name: "demo",
      version: 1 as const,
      source: "https://github.com/acme/demo",
      importedAt: "2026-10-26T00:00:00.000Z",
      skills: [
        { id: "demo", name: "Demo", description: "Example skill", directory: "skills/demo", commands: [], warnings: [] },
        { id: "demo-audit", name: "Audit", description: "Audit code", directory: "skills/demo-audit", commands: [], warnings: [] }
      ],
      commands: [],
      analysis: { mode: "deterministic" as const, selected: ["skills/demo", "skills/demo-audit"], excluded: [], skipped: [] }
    };
    const draft = {
      name: "demo",
      content: "---\nname: demo\ndescription: Example skill\n---\n# Demo\n",
      files: [
        { path: "skills/demo-audit/SKILL.md", content: "---\nname: Audit\ndescription: Audit code\n---\n# Audit\n" },
        { path: "skill-packs/demo/pack.json", content: `${JSON.stringify(manifest, null, 2)}\n` },
        { path: "skill-packs/demo/SOURCE.md", content: "# pack\n" }
      ]
    };
    const saved = await application.saveResource({ type: "skill", scope: "global", origin: "import", draft });
    expect(saved.path).toBe("demo/SKILL.md");
    expect(await readFile(join(root, "skills/demo/SKILL.md"), "utf8")).toContain("name: demo");
    expect(await readFile(join(root, "skills/demo-audit/SKILL.md"), "utf8")).toContain("name: Audit");
    expect(await readFile(join(root, "skill-packs/demo/pack.json"), "utf8")).toContain('"demo-audit"');

    await application.skills.reload(root, [], join(root, "skills"));
    expect(application.skills.list()).toMatchObject([
      { id: "demo", packId: "demo", packName: "demo" },
      { id: "demo-audit", packId: "demo", packName: "demo" }
    ]);
  });

  it("imports and saves large skill data files without truncation", async () => {
    const library = {
      "sections.json": JSON.stringify("x".repeat(276_144)),
      "sites.json": JSON.stringify("x".repeat(869_071)),
      "photos.json": JSON.stringify("x".repeat(160_630))
    };
    const imported = await importSkillPack("https://github.com/Leonxlnx/taste-skill.git", { archive: {
      source: { kind: "repo", owner: "Leonxlnx", repo: "taste-skill", path: "", repositoryUrl: "https://github.com/Leonxlnx/taste-skill" },
      ref: "main", commit: "abc1234", files: new Map(Object.entries({
        "skills/taste-skill/SKILL.md": `---\nname: taste-skill\ndescription: Design a page.\n---\n# Taste\n${"界".repeat(100_000)}`,
        ...Object.fromEntries(Object.entries(library).map(([name, content]) => [`skills/taste-skill/library/${name}`, content]))
      }).map(([path, content]) => [path, new TextEncoder().encode(content)]))
    } });
    const saved = await application.saveResource({ type: "skill", scope: "global", origin: "import", draft: imported.draft });
    expect(saved.path).toBe("taste-skill/SKILL.md");
    for (const [name, content] of Object.entries(library)) {
      expect(await readFile(join(root, "skills/taste-skill/library", name), "utf8")).toBe(content);
    }
    const target = await application.readResource("skill", "global", saved.path, saved.name);
    expect(target.content).toBe(imported.draft.content);
    expect((await application.saveResource({ type: "skill", scope: "global", target, draft: target })).content).toBe(target.content);
  });

  it("accepts a 1 MiB SKILL.md and rejects oversized UTF-8 instructions on save and reopen", async () => {
    const draft = { name: "large", content: "x".repeat(SKILL_FILE_MAX_BYTES) };
    const saved = await application.saveResource({ type: "skill", scope: "global", draft });
    expect((await application.readResource("skill", "global", saved.path, saved.name)).content).toBe(draft.content);
    for (const content of [draft.content + "x", "界".repeat(Math.floor(SKILL_FILE_MAX_BYTES / 3) + 1)]) {
      await expect(application.saveResource({ type: "skill", scope: "global", draft: { name: "oversize", content } })).rejects.toThrow("too large");
      await writeFile(join(root, "skills/large/SKILL.md"), content);
      await expect(application.readResource("skill", "global", saved.path, saved.name)).rejects.toThrow("too large");
    }
    await expect(application.saveResource({ type: "rule", scope: "global", draft: { name: "large", content: "x".repeat(200_001) } })).rejects.toThrow("too large");
  });

  it("adds a namespace member, restores the original on undo and removes only the selected export on delete", async () => {
    const resource = bundle();
    const file = join(root, "api/docs/index.ts");
    const previous = 'import { sync } from "./sync.ts";\r\n\r\nexport const docs = { sync };\r\n';
    await mkdir(join(root, "api/docs"), { recursive: true });
    await writeFile(file, previous);

    const target = await application.saveResource(resource);
    const index = await readFile(file, "utf8");
    expect(index).toContain('import { review } from "./review.ts";');
    expect(index).toContain("export const docs = { sync, review };");
    expect(apiIndexChange(target.path, index)).toBeUndefined();
    await application.undoResourceCreation({ type: "api", scope: "global", created: true, target });
    expect(await readFile(file, "utf8")).toBe(previous);

    const created = await application.saveResource(resource);
    await application.deleteApi("global", created.path, created.content, index);
    expect(await readFile(file, "utf8")).toBe(previous);
    await expect(stat(join(root, "api/docs/review.ts"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("preserves an unfamiliar namespace without partially creating an API", async () => {
    const file = join(root, "api/docs/index.ts");
    await mkdir(join(root, "api/docs"), { recursive: true });
    await writeFile(file, "export const docs = buildExports();");

    await expect(application.saveResource(bundle())).rejects.toThrow("Cannot safely edit api/docs/index.ts");
    expect(await readdir(join(root, "api/docs"))).toEqual(["index.ts"]);
  });

  it("rejects a second public function in a new API file", async () => {
    const resource = bundle();
    application.setApiFlowAnalyzer((text, name) => describeApiFlow(text, undefined, name));
    resource.draft!.content += "\nexport function other() {}";
    await expect(application.saveResource(resource)).rejects.toThrow("one public API function");
    expect(await readdir(root)).toEqual([]);
  });

  it.each(["api/docs/other.ts", "api/docs/review/index.ts", "rules/new.md", "api/docs/review/a.d.ts", "api/docs/review/../bad.ts"])(
    "keeps split drafts inside the private directory and rejects %s", path => {
      expect(() => resourceFiles([{ path, content: "x" }], { apiHelpers: "api/docs/review/" })).toThrow(/Invalid/);
    }
  );

  it("type-checks virtual helpers and entry signatures before applying a split without running the module", async () => {
    const compiler = createRequire(join(root, "check.js")).resolve("typescript", { paths: [process.cwd()] });
    const config = { compilerOptions: { strict: true, noEmit: true, allowImportingTsExtensions: true, types: [], target: "ES2022" } };
    await writeFile(join(root, "tsconfig.json"), JSON.stringify(config));
    const original = 'throw new Error("never execute");\nexport function review(input: string): number { return input.length; }';
    const target = await application.saveResource({ type: "api", scope: "global", draft: { name: "docs.review", content: original } });
    const file = "api/docs/review/values.ts";
    const content = 'import { lengthOf } from "./review/values.ts";\nthrow new Error("never execute");\nexport function review(input: string): number { return lengthOf(input); }';
    const draft = { name: target.name, content, files: [{ path: file, content: "export function lengthOf(input: string) { return input.length; }" }] };
    expect(checkApiRefactor({ root, compiler, target, draft })).toEqual([]);
    const changed = { ...draft, content: content.replace('throw new Error("never execute");', "") };
    expect(checkApiRefactor({ root, compiler, target, draft: changed })[0]).toContain("API behavior differs");
    const invalid = { ...draft, content: content.replace("input: string", "input: number") };
    const errors = checkApiRefactor({ root, compiler, target, draft: invalid });
    expect(errors).toEqual(expect.arrayContaining([expect.stringContaining("TS2345"), expect.stringContaining("signature changed")]));
    expect(await readFile(join(root, "api/docs/review.ts"), "utf8")).toEqual(target.content);
    await expect(stat(join(root, file))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each([true, false])("repairs refactors against the original before preview and rechecks Apply (schema %s)", async structured => {
    const name = "docs.review";
    const content = "export function review(n: number) { return n >= 10; }";
    const target = { name, content, path: "docs/review.ts" };
    const resource: ResourceSession = { type: "api", scope: "global", target, refactor: "single" };
    const reply = (code: string) => ({ result: { kind: "ask", text: JSON.stringify({ name, content: code }) } });
    const fixed = "function ready(value: number) { return value >= 10; }\nexport function review(n: number) { return ready(n); }";
    const execute = vi.fn(async () => reply(fixed))
      .mockResolvedValueOnce(reply(content.replace(">=", ">")))
      .mockResolvedValueOnce(reply(content.replace("10", "11")));
    Object.assign(application, { runtime: { executeConversation: execute, supportsConversationSchema: () => structured },
      checkRefactorTypes: (_scope: string, original: typeof target, draft: { name: string; content: string }) => compareApiBehavior(ts, original, draft) });
    application.setApiFlowAnalyzer((text, entry) => describeApiFlow(text, undefined, entry));
    const onAgentEvent = vi.fn();
    const { draft } = await application.draftResource(resource, "Extract comparison", { onAgentEvent });
    expect(execute).toHaveBeenCalledTimes(3);
    for (const call of execute.mock.calls) {
      for (const rule of Object.values(API_REFACTOR_RULES)) expect(call).toContainEqual(expect.stringContaining(rule));
    }
    expect(execute.mock.calls[1]).toContainEqual(expect.stringContaining("API behavior differs"));
    expect(execute.mock.calls[2]).toContainEqual(expect.stringContaining("n >= 10"));
    expect(onAgentEvent).toHaveBeenCalledTimes(2);
    expect(draft.content).toBe(fixed);
    const tampered = { ...draft, content: fixed.replace("10", "11") };
    await expect(application.saveResource({ ...resource, draft: tampered })).rejects.toThrow("API behavior differs");
    expect(execute).toHaveBeenCalledTimes(3);
    expect(await readdir(root)).toEqual([]);
  });

  it.each([
    { outcome: "cancel review", error: undefined, finalTask: undefined },
    { outcome: "success", error: undefined, finalTask: "Refactor draft ready" },
    { outcome: "script failure", error: "later failure", finalTask: "Refactor draft ready" },
    { outcome: "stop during repair", error: "Execution was cancelled.", finalTask: "API refactor stopped" }
  ])("records refactor progress and publishes a draft only on success ($outcome)", { timeout: 30_000 }, async ({ outcome, error, finalTask }) => {
    const app = new DextApplication(undefined, undefined, vscode.Uri.file(root));
    const content = "export function review(n: number) { return n >= 10; }";
    const improved = "function ready(n: number) { return n >= 10; }\nexport function review(n: number) { return ready(n); }";
    const target = { name: "docs.review", path: "docs/review.ts", content };
    const resource: ResourceSession = { type: "api", scope: "global", refactor: "single", target };
    const path = join(root, "api", target.path);
    await mkdir(join(root, "api/docs"), { recursive: true });
    await writeFile(path, content);
    const instructions = 'Extract the comparison\nKeep the literal ` ${n} " and backslash \\';
    app.setApiFlowAnalyzer((text, entry) => describeApiFlow(text, undefined, entry));
    Object.assign(app, { checkRefactorTypes: (_scope: string, original: typeof target, draft: ResourceDocument) => compareApiBehavior(ts, original, draft) });
    let attempts = 0;
    vi.spyOn(app.runtime, "executeConversation").mockImplementation(async (mode, prompt, metadata) => {
      expect(prompt).toContain(instructions);
      const frame = harness.messages.filter(message => message.type === "display").at(-1);
      expect(frame?.step.response?.result).toMatchObject({ kind: "view", nodes: [{ type: "Card", title: "Refactoring API",
        children: expect.arrayContaining([expect.objectContaining({ type: "Inline", children: [
          { type: "Text", text: attempts ? "Repair draft · 1" : "Generating the draft" },
          { type: "Badge", text: "In progress", status: "in_progress" }
        ] })]) }] });
      const draft = { name: target.name, content: attempts++ ? improved : content.replace("10", "11") };
      if (outcome === "stop during repair" && attempts === 2) {
        harness.coordinator.abortTurn(harness.coordinator.turnOf("refactor")!);
        metadata?.signal?.throwIfAborted();
      }
      return { invocation: { kind: "invocation", method: mode, source: "chat", arguments: [] },
        method: app.registry.get(mode)!, result: { kind: "ask", text: JSON.stringify(draft) }, durationMs: 0 };
    });
    const kernel = new DextKernelHost({ workspaceRoot: root, runnerDirectory: join(process.cwd(), "src/runner"),
      execute: (invocation, metadata, context) => app.runtime.execute(invocation, context, metadata) });
    const harness = createConversationHarness({
      executeInput: (source, execution) => kernel.runSource(source, { execution, ...(execution.signal && { signal: execution.signal }) }),
      draftCodeResource: (call, current) => app.draftCodeResource(call, current)
    });
    try {
      await harness.seed([conversation("refactor")]);
      const session = harness.controller.active();
      const source = refactorCode(resource, instructions) + (outcome === "script failure" ? '\nthrow new Error("later failure");' : "");
      const run = harness.coordinator.execute(session, "code", outcome === "success" ? 'import { api } from "dext"; await api.refactor();' : source);
      const waitForm = (title: string) => vi.waitFor(() => {
        const message = harness.messages.find(m => m.type === "agentEvent" && m.event.uiInteraction?.form.title === title && m.event.uiInteraction.status === "waiting");
        if (message?.type !== "agentEvent" || !message.event.uiInteraction) throw new Error(session.turns[0]?.error ?? "Waiting for " + title);
        return message.event.uiInteraction;
      }, { timeout: 12_000 });
      const form = await waitForm("Refactor API");
      expect(attempts).toBe(0);
      const response = { kind: "ui", type: "form", status: "submitted", action: "submit" } as const;
      expect(harness.interactions.respondUi(session.id, form.turnId, form.requestId, { ...response, answers: {
        scope: { type: "select", selected: ["global"] }, path: { type: "input", value: target.path },
        range: { type: "select", selected: ["single"] }, mode: { type: "select", selected: ["single"] }, shared: { type: "input", value: "false" }
      } }, form.revision)).toBe(true);
      const review = await waitForm("Review refactor");
      expect(attempts).toBe(0);
      if (outcome === "cancel review") {
        expect(harness.interactions.respondUi(session.id, review.turnId, review.requestId, {
          kind: "ui", type: "form", status: "cancelled", answers: {}
        }, review.revision)).toBe(true);
        await run;
        expect(attempts).toBe(0);
        expect(session.resource).toBeUndefined();
        expect(session.turns[0]?.response?.executions.at(-1)?.result).toMatchObject({ text: "Refactoring cancelled." });
        expect(harness.messages.some(message => message.type === "display")).toBe(false);
        return;
      }
      expect(harness.interactions.respondUi(session.id, review.turnId, review.requestId, { ...response, answers: {
        input: { type: "input", value: instructions }
      } }, review.revision)).toBe(true);
      await run;

      const turn = (await harness.history.session(session.id))!.turns[0]!;
      expect(turn.error).toBe(error);
      expect(session.resource?.draft?.content).toBe(outcome === "success" ? improved : undefined);
      expect(attempts).toBe(2);
      const displays = harness.messages.filter(message => message.type === "display");
      expect(new Set(displays.map(message => message.index))).toEqual(new Set([0]));
      expect(displays[0]?.step.response?.result).toMatchObject({ nodes: [{ title: "Refactoring API" }] });
      const terminal = turn.response?.steps?.filter(step => step.method === "ui.render");
      expect(terminal).toHaveLength(1);
      expect(terminal?.[0]?.response?.result).toMatchObject({ kind: "view", nodes: [{ title: finalTask }] });
      const forms = harness.messages.flatMap(message => message.type === "agentEvent" && message.event.uiInteraction ? [message.event.uiInteraction.form.title] : []);
      expect([...new Set(forms)]).toEqual(["Refactor API", "Review refactor"]);
      expect(await readFile(path, "utf8")).toBe(content);
    } finally {
      kernel.dispose();
      harness.dispose();
      await app.dispose();
    }
  });

  it.each([
    { type: "api", name: "team.review", content: "export function review() { return 1; }", path: "api/team/review.ts" },
    { type: "rule", name: "review", content: "Review test coverage.", path: "rules/review.md" },
    { type: "skill", name: "review", content: "---\nname: review\ndescription: Review tests\n---\n# Review", path: "skills/review/SKILL.md" },
    { type: "rule", name: "retry", content: "Draft", path: "rules/retry.md", failure: "later failure" },
    { type: "api", name: "cancel", content: "", path: "api/cancel.ts", cancel: true }
  ] as const)("saves a generated $type from Code only after success ($path)", { timeout: 30_000 }, async sample => {
    const app = new DextApplication(undefined, undefined, vscode.Uri.file(root));
    const scope = sample.type === "rule" ? "project" : "global";
    const resourceRoot = scope === "project" ? join(root, ".dext") : root;
    Object.assign(vscode.workspace, { workspaceFolders: [{ uri: vscode.Uri.file(root) }] });
    Object.assign(app, { workspaceTrusted: true });
    const input = 'Review "coverage"\nKeep ` and ${code} literal.';
    const generate = vi.spyOn(app.runtime, "executeConversation").mockImplementation(async (mode, prompt) => {
      expect(mode).toBe("ask");
      expect(prompt).toContain(input);
      return { invocation: { kind: "invocation", method: mode, source: "chat", arguments: [] },
        method: app.registry.get(mode)!, result: { kind: "ask", text: JSON.stringify({ name: sample.name, content: sample.content }) }, durationMs: 0 };
    });
    const kernel = new DextKernelHost({ workspaceRoot: root, runnerDirectory: join(process.cwd(), "src/runner"),
      execute: (invocation, metadata, context) => app.runtime.execute(invocation, context, metadata) });
    const harness = createConversationHarness({
      executeInput: (source, execution) => kernel.runSource(source, { execution }),
      draftCodeResource: (call, current) => app.draftCodeResource(call, current),
      finishResourceDraft: async (_id, resource, _response, signal) => ({
        ...resource, target: await app.saveResource(resource, signal), saved: true, created: true
      })
    });
    try {
      await harness.seed([conversation("create")]);
      const session = harness.controller.active();
      const source = "cancel" in sample ? 'import { api } from "dext"; await api.create();' : createResourceCode("rule", "global", "Initial description");
      const run = harness.coordinator.execute(session, "code", source + ("failure" in sample ? '\nthrow new Error("later failure");' : ""));

      const form = await vi.waitFor(() => {
        const message = harness.messages.find(m => m.type === "agentEvent" && m.event.uiInteraction?.status === "waiting");
        if (message?.type !== "agentEvent" || !message.event.uiInteraction) throw new Error(session.turns[0]?.error ?? "Waiting for Create resource");
        return message.event.uiInteraction;
      }, { timeout: 20_000 });
      expect(form.form.title).toBe("Create resource");
      expect(generate).not.toHaveBeenCalled();
      expect(harness.messages.some(message => message.type === "display")).toBe(false);
      expect(form.form.fields).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: "type", default: ["cancel" in sample ? "api" : "rule"] }),
        expect.objectContaining({ id: "scope", default: ["cancel" in sample ? "project" : "global"] })
      ]));
      const reply = "cancel" in sample ? { status: "cancelled", answers: {} } : { status: "submitted", action: "submit", answers: {
        type: { type: "select", selected: [sample.type] }, scope: { type: "select", selected: [scope] }, input: { type: "input", value: input }
      } };
      expect(harness.interactions.respondUi(session.id, form.turnId, form.requestId, { kind: "ui", type: "form", ...reply }, form.revision)).toBe(true);
      await run;
      if ("cancel" in sample) {
        expect(generate).not.toHaveBeenCalled();
        expect(session.resource).toBeUndefined();
        expect(session.turns[0]?.response?.executions.at(-1)?.result).toMatchObject({ text: "Creation cancelled." });
        return;
      }
      const turn = session.turns[0]!;
      expect(turn.error).toBe("failure" in sample ? sample.failure : undefined);
      expect(turn.response?.steps?.[0]?.response?.result).toMatchObject({ kind: "view", nodes: [{ type: "Card", title: ({ api: "API", skill: "Skill", rule: "Rule" }[sample.type]) + " draft ready" }] });
      if ("failure" in sample) {
        expect(session.resource).toBeUndefined();
        await expect(stat(join(resourceRoot, sample.path))).rejects.toMatchObject({ code: "ENOENT" });
      } else {
        expect(session.resource).toMatchObject({ type: sample.type, scope, saved: true, target: { name: sample.name } });
        expect((await readFile(join(resourceRoot, sample.path), "utf8")).trimEnd()).toBe(sample.content);
        if (sample.type === "api") expect(await readFile(join(root, "api/team/index.ts"), "utf8")).toContain("review");
      }
    } finally {
      kernel.dispose();
      harness.dispose();
      await app.dispose();
    }
  });

  it("keeps checked findings across review pages when refactoring a pinned target", async () => {
    const broker = new UiInteractionBroker();
    const events: UiInteractionState[] = [];
    const host: UiInteraction = {
      form: async () => { throw new Error("Expected a live review"); },
      open: (form, handlers, signal) => broker.open("s", "t", form, handlers, signal, state => events.push(state))
    };
    const target = { path: "dev/cases.ts", name: "dev.cases", content: "" };
    const findings = Array.from({ length: 41 }, (_, index) => ({ path: "api/" + target.path, issue: {
      function: "helper" + index, line: index + 1, rule: "long-function" as const, severity: "warning" as const,
      message: "60 lines.", suggestion: "Separate independent steps."
    } }));
    const pending = requestApiRefactor(host, {}, false, { type: "api", scope: "global", refactor: "single", target },
      async () => ({ target, structure: { main: undefined, findings, missingEntries: [], module: false } }));
    try {
      const submit = (state: UiInteractionState, selected: string[]) => broker.respond("s", "t", state.requestId, {
        kind: "ui", type: "form", status: "submitted", action: "submit", answers: { findings: { type: "checkbox", selected } }
      }, state.revision);
      const page = (count: string) => vi.waitFor(() => {
        const state = events.at(-1);
        expect(state?.form.fields.find(field => field.id === "findings")?.label).toContain(count);
        return state!;
      });
      expect(submit(await page("1–40 of 41"), ["2"])).toBe(true);
      expect(submit(await page("41–41 of 41"), ["0"])).toBe(true);

      const result = await pending;
      expect(result?.input).toBe([findings[2]!, findings[40]!].map(finding => "- " + refactorFindingInstruction(finding)).join("\n"));
      expect(result?.resource.target).toBe(target);
    } finally {
      broker.dispose();
    }
  });

  it.each([true, false])("uses only the selected Structure findings after review and supplies all current findings without a review (reviewed %s)", async reviewed => {
    const content = "function prepareTask(a,b,c,d,e,f,g,h) { return a; }\nfunction casePages(a,b,c,d,e,f) { return b + c; }\nexport function cases() { return prepareTask(1,2,3,4,5,6,7,8) + casePages(1,2,3,4,5,6); }";
    const target = { name: "dev.cases", path: "dev/cases.ts", content };
    const resource: ResourceSession = { type: "api", scope: "global", refactor: "single", target };
    application.setApiFlowAnalyzer((text, name) => describeApiFlow(text, undefined, name));
    const run = vi.fn(async (mode: string, prompt: string) => {
      expect(mode).toBe("ask");
      expect(prompt).toContain("User request:");
      return { result: { kind: "ask", text: JSON.stringify(target) } };
    });
    Object.assign(application, { runtime: { executeConversation: run }, checkRefactorTypes: async () => [] });
    const check = await application.refactorStructure(target);
    const instruction = refactorFindingInstruction(check.findings[0]!);
    const input = reviewed ? "Refactor dev.cases\n- " + instruction : "Review the helper";

    await application.draftResource(resource, input, {}, undefined, reviewed ? check : undefined);

    expect(run).toHaveBeenCalledOnce();
    const task = run.mock.calls[0]![1].split("User request:").at(-1)!;
    expect(task).toContain(input);
    expect(task.match(/\[warning\/many-parameters\]/g)).toHaveLength(reviewed ? 1 : 2);
    expect(task.includes(refactorFindingInstruction(check.findings[1]!))).toBe(!reviewed);
    expect(task).toContain("api/dev/cases.ts · prepareTask (line 1): 8 parameters. Group related inputs where it clarifies their purpose.");
  });

  it("stops after two unsuccessful repairs without exposing or writing a failed draft", async () => {
    const target = { name: "docs.review", path: "docs/review.ts", content: "export function review() { return 1; }" };
    const resource: ResourceSession = { type: "api", scope: "global", target, refactor: "single" };
    const execute = vi.fn(async () => ({ result: { kind: "ask", text: JSON.stringify({ name: target.name, content: "export function other() {}" }) } }));
    Object.assign(application, { runtime: { executeConversation: execute } });
    await expect(application.draftResource(resource, "Extract")).rejects.toThrow(/after 2 repairs.*\nThe API must export review/);
    expect(execute).toHaveBeenCalledTimes(3);
    expect(resource.draft).toBeUndefined();
    expect(await readdir(root)).toEqual([]);
  });

  it("repairs behavior and structure together and reports remaining single-file warnings before Apply", async () => {
    const name = "docs.review";
    const header = "// documentation\n".repeat(300);
    const helper = "async function run(input: string) { return ask({ input }); }\n";
    const duplicate = helper.replace("run", "other");
    const entry = "export async function review(input: string) {\n  await run(input);\n  return await run(input);\n}";
    const long = entry.replace("  await", "// explanation\n".repeat(38) + "  await");
    const content = header + helper + duplicate + long.replace("return await run", "return await other");
    const target = { name, path: "docs/review.ts", content };
    const resource: ResourceSession = { type: "api", scope: "global", target, refactor: "single" };
    const fixed = header + helper + entry;
    const reply = (code: string) => ({ result: { kind: "ask", text: JSON.stringify({ name, content: code }) } });
    const execute = vi.fn(async () => reply(fixed))
      .mockResolvedValueOnce(reply(header + helper + long.replace("return await run(input)", "return await run('changed')")))
      .mockResolvedValueOnce(reply(content));
    Object.assign(application, { runtime: { executeConversation: execute },
      checkRefactorTypes: (_scope: string, original: typeof target, draft: { name: string; content: string }) => compareApiBehavior(ts, original, draft) });
    application.setApiFlowAnalyzer((text, entry) => describeApiFlow(text, undefined, entry));
    const onAgentEvent = vi.fn();

    const { draft, response } = await application.draftResource(resource, "Merge duplicates", { onAgentEvent });

    expect(onAgentEvent).toHaveBeenNthCalledWith(1, expect.objectContaining({ text: expect.stringMatching(/42 lines[\s\S]*API behavior differs/) }));
    expect(execute.mock.calls[1]).toContainEqual(expect.stringContaining("Keep these improvements:\n\napi/docs/review.ts · other (duplicate-body)"));
    expect(onAgentEvent).toHaveBeenNthCalledWith(2, expect.objectContaining({ text: expect.stringContaining("Same body as run") }));
    expect(draft.content).toBe(fixed);
    const result = response.executions[0]!.result;
    const text = result.kind === "ask" ? result.text : "";
    expect(text).toContain("| Entry lines | 42 | 4 |");
    expect(text).toContain("| Duplicate bodies | 1 | 0 |");
    expect(text).toContain("| Structure warnings | 3 | 1 |");
    expect(text).toContain("Remaining advisory warnings:");
    expect(text).toContain("305 lines in this file");
    await expect(application.saveResource({ ...resource, draft: { ...draft, content } })).rejects.toThrow("Same body as run");
    await expect(application.saveResource({ ...resource, refactor: "split", draft })).rejects.toThrow("305 lines in this file");
    expect(await readdir(root)).toEqual([]);
  });

  it("reports newly introduced warnings and oversized private modules while permitting private exports", async () => {
    const name = "docs.review";
    const content = "export function review() { return 1; }";
    const target = { name, path: "docs/review.ts", content };
    const resource: ResourceSession = { type: "api", scope: "global", target, refactor: "split" };
    const helper = { path: "api/docs/review/data.ts", content: "// constants\n".repeat(300) + "export const value = 1;" };
    const extra = { path: "api/docs/review/helpers.ts", content: "export function count(a,b,c,d,e,f) { return 1; }" };
    const reply = (files: typeof helper[]) => ({ result: { kind: "ask", text: JSON.stringify({ name, content, files }) } });
    const execute = vi.fn(async () => reply([{ ...extra, content: "export function count() { return 1; }" }]))
      .mockResolvedValueOnce(reply([helper, extra]));
    Object.assign(application, { runtime: { executeConversation: execute }, checkRefactorTypes: async () => [] });
    application.setApiFlowAnalyzer((text, entry) => describeApiFlow(text, undefined, entry));
    const onAgentEvent = vi.fn();
    const { draft } = await application.draftResource(resource, "Split", { onAgentEvent });
    expect(onAgentEvent).toHaveBeenCalledWith(expect.objectContaining({ text: expect.stringMatching(/data.ts.*301 lines[\s\S]*helpers.ts.*6 parameters/) }));
    expect(onAgentEvent).toHaveBeenCalledTimes(1);
    expect(draft.files?.map(f => f.path)).toEqual([extra.path]);
  });

  it("cancelling a failed refactor check prevents a repair turn", async () => {
    const controller = new AbortController();
    const target = { name: "docs.review", path: "docs/review.ts", content: "export function review() { return 1; }" };
    const resource: ResourceSession = { type: "api", scope: "global", target, refactor: "single" };
    const execute = vi.fn(async () => ({ result: { kind: "ask", text: JSON.stringify(target) } }));
    Object.assign(application, { runtime: { executeConversation: execute }, checkRefactorTypes: () => {
      controller.abort();
      return ["TS2322"];
    } });
    application.setApiFlowAnalyzer((text, entry) => describeApiFlow(text, undefined, entry));
    await expect(application.draftResource(resource, "Extract", { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("preserves the namespace index during refactoring and rechecks all files when applying", async () => {
    const path = "docs/review.ts";
    await mkdir(join(root, "api/docs"), { recursive: true });
    await writeFile(join(root, "api", path), "export function review() { return 1; }");
    const index = 'import { review } from "./review.ts"; export const docs = { review };';
    await writeFile(join(root, "api/docs/index.ts"), index);
    const helper = { path: "api/docs/review/values.ts", content: "export function one() { return 1; }" };
    const content = 'import { one } from "./review/values.ts";\nexport function review() { return one(); }';
    const checkRefactorTypes = vi.fn(async (): Promise<string[]> => []);
    const execute = vi.fn(async () => ({ result: { kind: "ask", text: JSON.stringify({ name: "docs.review", content, files: [helper] }) } }));
    Object.assign(application, { runtime: { executeConversation: execute }, checkRefactorTypes });
    application.setApiFlowAnalyzer((text, name) => describeApiFlow(text, undefined, name));
    const target = (await application.readApiGraph("global")).target(path, "dependencies", false);
    const resource: ResourceSession = { type: "api", scope: "global", target, refactor: "split" };
    await mkdir(join(root, "api/docs/review"), { recursive: true });
    await writeFile(join(root, "api/docs/review/unrelated.ts"), helper.content);
    execute.mockResolvedValueOnce({ result: { kind: "ask", text: JSON.stringify({ name: target.name, content,
      files: [{ ...helper, path: "api/docs/review/unrelated.ts" }] }) } });
    await expect(application.draftResource(resource, "Extract helpers")).rejects.toThrow("Existing module outside this refactor");
    const { draft } = await application.draftResource(resource, "Extract helpers");
    expect(draft.apiIndex).toBeUndefined();
    expect(await readdir(join(root, "api/docs"))).toEqual(["index.ts", "review", "review.ts"]);
    checkRefactorTypes.mockResolvedValueOnce(["TS2322"]);
    await expect(application.saveResource({ ...resource, draft })).rejects.toThrow("TS2322");
    await application.saveResource({ ...resource, draft });
    expect(await readFile(join(root, helper.path), "utf8")).toBe(helper.content);
    expect(await readFile(join(root, "api/docs/index.ts"), "utf8")).toBe(index);
    expect(((await application.readApiGraph("global")).target(path, "dependencies", false)).files).toEqual([helper]);
    expect(checkRefactorTypes).toHaveBeenCalledTimes(3);
  });

  it("previews a directory merge, repairs missing imports and rolls back when the second removal fails", async () => {
    await mkdir(join(root, "api/team/number"), { recursive: true });
    const index = 'export { run } from "./run.ts";';
    const caller = 'import { one } from "./number/a.ts"; import { two } from "./number/b.ts"; export function run() { return one() + two(); }';
    const a = "export function one() { return 1; }";
    const b = "export function two() { return 2; }";
    const original = { "index.ts": index, "run.ts": caller, "number/a.ts": a, "number/b.ts": b };
    for (const [path, content] of Object.entries(original)) await writeFile(join(root, "api/team", path), content);
    const target = (await application.readApiGraph("global")).target("team/number/a.ts", { directory: "team/number" },
      false, { cleanup: true });
    const resource: ResourceSession = { type: "api", scope: "global", target, refactor: "modules" };
    const merged = { path: "api/team/run/numbers.ts", content: a + "\n" + b };
    const updated = { path: "api/team/run.ts", content: 'import { one, two } from "./run/numbers.ts"; export function run() { return one() + two(); }' };
    const actions = { moves: [{ from: "api/team/number/a.ts", to: merged.path }], deletes: ["api/team/number/b.ts"] };
    const reply = (files: typeof merged[]) => ({ result: { kind: "ask", text: JSON.stringify({ ...actions, files }) } });
    const execute = vi.fn(async () => reply([merged, updated])).mockResolvedValueOnce(reply([merged]));
    Object.assign(application, { runtime: { executeConversation: execute, supportsConversationSchema: () => true },
      checkRefactorTypes: (_scope: string, original: typeof target, draft: ResourceDocument) => compareApiBehavior(ts, original, draft) });
    application.setApiFlowAnalyzer((text, name) => describeApiFlow(text, undefined, name));

    const { draft, response } = await application.draftResource(resource, "Merge related modules");

    expect(execute.mock.calls[0]).toContainEqual({ outputSchema: MODULE_DRAFT_SCHEMA });
    expect(execute.mock.calls[1]).toContainEqual(expect.stringContaining("still references removed module"));
    expect(response.executions[0]?.result).toMatchObject({ text: expect.stringContaining("Move api/team/number/a.ts → api/team/run/numbers.ts") });
    expect(response.executions[0]?.result).toMatchObject({ text: expect.stringContaining("Delete api/team/number/b.ts") });
    await expect(stat(join(root, merged.path))).rejects.toMatchObject({ code: "ENOENT" });
    await writeFile(join(root, updated.path), caller + "\n");
    await expect(application.saveResource({ ...resource, draft })).rejects.toThrow("references changed on disk");
    await writeFile(join(root, updated.path), caller);
    const remove = vi.spyOn(vscode.workspace.fs, "delete").mockImplementationOnce(async uri => rm(uri.fsPath))
      .mockRejectedValueOnce(new Error("trash unavailable"));
    await expect(application.saveResource({ ...resource, draft })).rejects.toThrow("trash unavailable");
    remove.mockRestore();
    for (const [path, content] of Object.entries(original)) expect(await readFile(join(root, "api/team", path), "utf8")).toBe(content);
    await expect(stat(join(root, merged.path))).rejects.toMatchObject({ code: "ENOENT" });
    const saved = await application.saveResource({ ...resource, draft });
    expect(saved.path).toBe("team/run/numbers.ts");
    expect(await readdir(join(root, "api/team/number"))).toEqual([]);
    for (const { path, content } of [merged, updated]) expect(await readFile(join(root, path), "utf8")).toBe(content);
    expect(await readFile(join(root, "api/team/index.ts"), "utf8")).toBe(index);
  });

  it("checks changed imports against a virtual filesystem without moved files and protects caller bodies", async () => {
    const compiler = createRequire(join(root, "check.js")).resolve("typescript", { paths: [process.cwd()] });
    await writeFile(join(root, "tsconfig.json"), JSON.stringify({ compilerOptions: {
      noEmit: true, allowImportingTsExtensions: true, types: [], target: "ES2022", moduleResolution: "Bundler"
    } }));
    await mkdir(join(root, "api/team/lib"), { recursive: true });
    const caller = 'import { one } from "./lib/a.ts"; export function run() { return one(); }';
    await writeFile(join(root, "api/team/index.ts"), 'export { run } from "./run.ts";');
    await writeFile(join(root, "api/team/run.ts"), caller);
    await writeFile(join(root, "api/team/lib/a.ts"), "export function one() { return 1; }");
    const target = (await application.readApiGraph("global")).target("team/lib/a.ts", "single", false, { cleanup: false });
    const check = (content: string) => checkApiRefactor({ root, compiler, target, draft: moduleDraft(target, {
      files: [{ path: "api/team/run.ts", content }], moves: [{ from: "api/team/lib/a.ts", to: "api/team/run/a.ts" }], deletes: []
    }) });

    const updated = caller.replace("lib", "run");
    expect(check(updated)).toEqual([]);
    expect(check(updated.replace("return one()", "return 1"))).toEqual(["Only import declarations may change in api/team/run.ts."]);
    expect(check(caller).join()).toContain("TS2307");
  });

  it("checks inferred signatures of all callers when only a shared module has changed", async () => {
    const compiler = createRequire(join(root, "check.js")).resolve("typescript", { paths: [process.cwd()] });
    const config = { compilerOptions: { strict: true, noEmit: true, allowImportingTsExtensions: true, types: [], target: "ES2022",
      paths: { "dext/api/*": ["./api/*.ts"] } } };
    await writeFile(join(root, "tsconfig.json"), JSON.stringify(config));
    for (const name of ["first", "second"]) {
      await mkdir(join(root, "api", name), { recursive: true });
      const source = name === "first" ? "./data.ts" : "dext/api/first/data";
      await writeFile(join(root, "api", name, "run.ts"), `import { value } from "${source}"; export function run() { return value(); }`);
      await writeFile(join(root, "api", name, "index.ts"), `import { run } from "./run.ts"; export const ${name} = { run };`);
    }
    const content = "export function value() { return 1; }";
    await writeFile(join(root, "api/first/data.ts"), content);
    const target = (await application.readApiGraph("global")).target("first/data.ts", "single", true);

    expect(checkApiRefactor({ root, compiler, target, draft: { ...target, content: content + "\n" } })).toEqual([]);
    const errors = checkApiRefactor({ root, compiler, target, draft: { ...target, content: content.replace("1", "true") } });

    expect(errors).toEqual(expect.arrayContaining([expect.stringContaining("first/run.ts: The public API signature changed"),
      expect.stringContaining("second/run.ts: The public API signature changed"), expect.stringContaining("API behavior differs")]));
  });

  it("applies a private module without registering it and blocks a stale namespace draft when a new caller appears", async () => {
    await mkdir(join(root, "api/team/lib"), { recursive: true });
    const content = "export function value() { return 1; }";
    const index = 'import { run } from "./run.ts"; export const team = { run };';
    await writeFile(join(root, "api/team/index.ts"), index);
    await writeFile(join(root, "api/team/run.ts"), 'import { value } from "./lib/data.ts"; export function run() { return value(); }');
    await writeFile(join(root, "api/team/lib/data.ts"), content);
    const target = (await application.readApiGraph("global")).target("team/lib/data.ts", "single", false);
    const resource: ResourceSession = { type: "api", scope: "global", target, refactor: "single" };
    const execute = vi.fn(async () => ({ result: { kind: "ask", text: JSON.stringify({ name: target.name, content: content + "\n" }) } }));
    Object.assign(application, { runtime: { executeConversation: execute }, checkRefactorTypes: async () => [] });
    application.setApiFlowAnalyzer((text, name) => describeApiFlow(text, undefined, name));

    const { draft } = await application.draftResource(resource, "Refactor module");
    await application.saveResource({ ...resource, draft });

    expect(await readFile(join(root, "api/team/lib/data.ts"), "utf8")).toBe(content + "\n");
    expect(await readFile(join(root, "api/team/index.ts"), "utf8")).toBe(index);
    await expect(stat(join(root, "api/team/lib/index.ts"))).rejects.toMatchObject({ code: "ENOENT" });
    const group = (await application.readApiGraph("global")).target("team/run.ts", "namespace", false);
    const changed = { ...group, content: group.content + "\n" };
    await expect(application.saveResource({ ...resource, target: group, draft: { ...changed,
      files: [{ path: "api/team/other.ts", content }] } })).rejects.toThrow("Invalid supporting file path");
    await writeFile(join(root, "api/caller.ts"), 'import "./team/lib/data.ts";');
    await expect(application.saveResource({ ...resource, target: group, draft: changed })).rejects.toThrow("references changed on disk");
    expect(await readFile(join(root, "api/team/run.ts"), "utf8")).toBe(group.content);
  });

  it("undoes the entire creation only when every file is unchanged", async () => {
    const original = bundle();
    const target = await application.saveResource(original);
    const saved = { type: original.type, scope: original.scope, target, created: true };
    const primary = join(root, "api/docs/review.ts");
    const companion = join(root, "rules/review.md");

    await writeFile(primary, "manual edit");
    await expect(application.undoResourceCreation(saved)).rejects.toThrow("changed on disk");
    expect(await readFile(companion, "utf8")).toBe("Review with evidence.\n");

    await writeFile(primary, target.content);
    await application.undoResourceCreation(saved);
    for (const file of [primary, ...target.files!.map(file => join(root, file.path))]) {
      await expect(stat(file)).rejects.toMatchObject({ code: "ENOENT" });
    }
  });

  it("rolls back cancelled writes and accepts a later retry", async () => {
    const controller = new AbortController();
    const write = vscode.workspace.fs.writeFile.bind(vscode.workspace.fs);
    vi.spyOn(vscode.workspace.fs, "writeFile").mockImplementationOnce(async (uri, content) => {
      await write(uri, content);
      controller.abort();
    });

    await expect(application.saveResource(bundle(), controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    await expect(stat(join(root, "rules/review.md"))).rejects.toMatchObject({ code: "ENOENT" });
    expect((await application.saveResource(bundle())).path).toBe("docs/review.ts");
  });

  it("rejects a project resource root linked outside the project before writing any files", async () => {
    const project = join(root, "project");
    const outside = join(root, "outside");
    await mkdir(project);
    await mkdir(outside);
    await symlink(outside, join(project, ".dext"), "junction");
    Object.assign(vscode.workspace, { workspaceFolders: [{ uri: vscode.Uri.file(project) }] });
    Object.assign(application, { workspaceTrusted: true });

    await expect(application.saveResource({ ...bundle(), scope: "project" })).rejects.toThrow("Resource storage leaves the workspace");
    expect(await readdir(outside)).toEqual([]);
  });

  it("lists every draft file without its contents and saves every complete companion", async () => {
    const files = Array.from({ length: 6 }, (_, index) => ({ path: `skills/review/data/${index}.txt`, content: `START-${index}\n${"x".repeat(20_000)}\nEND-${index}` }));
    const draft = { name: "review", content: "# Review", files };
    Object.assign(application, { runtime: { executeConversation: vi.fn(async () => ({ result: { kind: "ask", text: JSON.stringify(draft) } })) } });
    const result = await application.draftResource({ type: "skill", scope: "global" }, "Generate");
    const response = result.response.executions[0]!.result;
    const text = response.kind === "ask" ? response.text : "";
    expect(text.length).toBeLessThan(1_000);
    expect(text).toContain("- skills/review/data/5.txt");
    expect(text).not.toContain("END-0");
    expect(result.draft.files).toEqual(files);
    await application.saveResource({ type: "skill", scope: "global", draft: result.draft });
    for (const file of files) expect(await readFile(join(root, file.path), "utf8")).toBe(file.content);
  });

  it("includes the primary skill in the save byte budget and checks supporting UTF-8 bytes", async () => {
    const content = "x".repeat(SKILL_SUPPORT_FILE_MAX_BYTES);
    await expect(application.saveResource({ type: "skill", scope: "global", draft: {
      name: "review", content: "# Review", files: [
        { path: "skills/review/data/a.txt", content }, { path: "skills/review/data/b.txt", content }
      ]
    } })).rejects.toThrow("too large");
    expect(SKILL_PACK_MAX_BYTES).toBe(2 * SKILL_SUPPORT_FILE_MAX_BYTES);
    expect(await readdir(root)).toEqual([]);
    expect(() => resourceFiles([{ path: "skills/review/data.txt", content: "界界" }], { maxFileBytes: 5 })).toThrow("too large");
    expect(() => resourceFiles([{ path: "skills/review/data.txt", content: "界界" }], { maxTotalBytes: 5 })).toThrow("too large");
    expect(() => resourceFiles([{ path: "skills/review/test/fixtures/__init__.py", content: "" }])).toThrow("empty");
    expect(resourceFiles([{ path: "skills/review/test/fixtures/__init__.py", content: "" }], { allowSkillPacks: true })).toEqual([
      { path: "skills/review/test/fixtures/__init__.py", content: "" }
    ]);
  });

  it("applies per-kind skill limits and allows skill-packs only for imported drafts", async () => {
    Object.assign(application, { runtime: { executeConversation: vi.fn(async () => ({
      result: { kind: "ask", text: JSON.stringify({ name: "review", content: "# Review", files: [{ path: "skill-packs/pack/x.md", content: "x" }] }) }
    })) } });
    await expect(application.draftResource({ type: "skill", scope: "global" }, "Generate"))
      .rejects.toThrow("Invalid supporting file path: skill-packs/pack/x.md");

    const many = Array.from({ length: SKILL_PACK_MAX_FILES }, (_, index) => ({ path: `skills/review/file-${index}.md`, content: "x" }));
    Object.assign(application, { runtime: { executeConversation: vi.fn(async () => ({
      result: { kind: "ask", text: JSON.stringify({ name: "review", content: "# Review", files: many }) }
    })) } });
    await expect(application.draftResource({ type: "skill", scope: "global" }, "Generate"))
      .rejects.toThrow(`up to ${SKILL_PACK_MAX_FILES - 1} supporting files`);

    Object.assign(application, { runtime: { executeConversation: vi.fn(async () => ({
      result: { kind: "ask", text: JSON.stringify({ name: "review", content: "# Review", files: [{ path: "skills/other/SKILL.md", content: "x".repeat(SKILL_FILE_MAX_BYTES + 1) }] }) }
    })) } });
    await expect(application.draftResource({ type: "skill", scope: "global" }, "Generate"))
      .rejects.toThrow(`SKILL.md is larger than ${SKILL_FILE_MAX_BYTES} bytes.`);
  });

  it("creates the reviewed MCP manifest once without starting the server again", async () => {
    const server = { name: "docs", transport: "stdio" as const, command: "example" };
    const tools = [{ name: "read", inputSchema: { type: "object" } }];
    const reload = vi.spyOn(application, "reload");
    const file = await application.createMcpManifest(server, "global", tools);

    expect(file.fsPath).toBe(join(root, "mcp/docs.jsonc"));
    await expect(application.createMcpManifest(server, "global", [])).rejects.toThrow("already exists");
    expect(JSON.parse(await readFile(file.fsPath, "utf8"))).toEqual({ ...server, tools });
    expect(reload).toHaveBeenCalledOnce();
  });

  it("preserves MCP allowlists and comments when updating", async () => {
    const content = '// Keep this explanation\n{"name":"server","transport":"stdio","command":"node","tools":[{"name":"lookup","inputSchema":{"type":"object"}}]}\n';
    const resource: ResourceSession = { type: "mcp", scope: "global", draft: { name: "server", content } };
    resource.target = await application.saveResource(resource);
    resource.draft!.content = content.replace('"node"', '"node-next"');
    await application.saveResource(resource);
    expect(await readFile(join(root, "mcp/server.jsonc"), "utf8")).toBe(resource.draft!.content);
  });

  const bundle = (): ResourceSession => ({ type: "api", scope: "global", draft: {
    name: "docs.review", content: 'import { ask } from "dext";\nexport function review(input: string) { return ask({ input, rules: ["review.md"] }); }',
    files: [
      { path: "rules/review.md", content: "Review with evidence." },
      { path: "templates/review.md", content: "# Review\n" },
      { path: "skills/review/references/checks.md", content: "Check tests." }
    ]
  } });

  it.each(["global", "project"] as const)("saves a complete %s resource bundle and retains companions on revision", async (scope) => {
    const resource = bundle();
    resource.scope = scope;
    if (scope === "project") {
      Object.assign(vscode.workspace, { workspaceFolders: [{ uri: vscode.Uri.file(root) }] });
      Object.assign(application, { workspaceTrusted: true });
    }
    const destination = scope === "project" ? join(root, ".dext") : root;
    resource.target = await application.saveResource(resource);
    for (const file of resource.target.files!) expect(await readFile(join(destination, file.path), "utf8")).toBe(file.content);
    expect(await readFile(join(destination, "api/docs/review.ts"), "utf8")).toContain('rules: ["review.md"]');
    resource.draft = { name: "docs.review", content: resource.target.content, files: [{ path: "rules/review.md", content: "Updated policy" }] };
    resource.target = await application.saveResource(resource);
    expect(resource.target.files).toHaveLength(3);
    expect(await readFile(join(destination, "rules/review.md"), "utf8")).toBe("Updated policy\n");
    resource.draft = { name: "docs.review", content: resource.target.content };
    expect((await application.saveResource(resource)).files).toEqual(resource.target.files);
  });

  it("lists every draft file and preserves companions when the next model response omits them", async () => {
    const resource = bundle();
    const execute = vi.fn(async () => ({ result: { kind: "ask", text: JSON.stringify(resource.draft) } }));
    Object.assign(application, { runtime: { executeConversation: execute } });
    const result = await application.draftResource({ type: "api", scope: "global" }, "Create review API");
    expect(result.draft.files).toEqual(resource.draft!.files);
    const text = result.response.kind === "workflow" ? (result.response.executions[0]!.result as { text: string }).text : "";
    expect(text).toContain("- api/docs/review.ts");
    expect(text).toContain("- rules/review.md");
    expect(text).not.toContain("Review with evidence.");
    expect(await readdir(root)).toEqual([]);
    execute.mockImplementation(async () => ({ result: { kind: "ask", text: JSON.stringify({ name: "docs.review", content: "export function review() {}" }) } }));
    const revised = await application.draftResource({ ...resource, draft: result.draft }, "Revise API");
    expect(revised.draft.files).toEqual(result.draft.files);
    expect(execute.mock.calls[1]).toEqual(["ask", expect.stringContaining("Review with evidence."), {}]);
    expect(resourcePrompt(resource, "Create")).toContain('rules: ["example.md"]');
  });

  it.each(["../outside.md", "rules/../../outside.md", "/rules/a.md", "C:/rules/a.md", ".dext/rules/a.md", "rules/a\\b.md", "rules/a.md:stream", "rules/a.md.", "rules/CON.md", "api/helper.ts", "rules/a.ts"])("rejects unsafe or unsupported companion path %s", async (path) => {
    const resource = bundle();
    resource.draft!.files = [{ path, content: "Policy" }];
    await expect(application.saveResource(resource)).rejects.toThrow();
    expect(await readdir(root)).toEqual([]);
  });

  it("rejects malformed, duplicate, oversized, and primary-file aliases", async () => {
    for (const value of [null, {}, [{ path: "rules/a.md" }], [{ path: "rules/a.md", content: "" }], [{ path: "rules/a.md", content: "a".repeat(200_001) }],
      [{ path: "rules/a.md", content: "a" }, { path: "rules/A.md", content: "b" }]]) expect(() => resourceFiles(value)).toThrow();
    await expect(application.saveResource({ type: "rule", scope: "global", draft: {
      name: "review", content: "main", files: [{ path: "rules/review.md", content: "alias" }]
    } })).rejects.toThrow("duplicates");
    expect(await readdir(root)).toEqual([]);
  });

  it("checks all companion collisions before creating any files", async () => {
    await mkdir(join(root, "templates"));
    await writeFile(join(root, "templates/review.md"), "Existing template");
    await expect(application.saveResource(bundle())).rejects.toThrow("already exists");
    expect(await readdir(root)).toEqual(["templates"]);
    expect(await readFile(join(root, "templates/review.md"), "utf8")).toBe("Existing template");
  });

  it.each(["disk", "editor"])("checks companion %s changes before updating the primary resource", async (source) => {
    const resource = bundle();
    resource.target = await application.saveResource(resource);
    resource.draft!.content = "export function review() { return 42; }";
    const path = join(root, "rules/review.md");
    if (source === "disk") await writeFile(path, "External edit");
    else Object.assign(vscode.workspace, { textDocuments: [{ uri: vscode.Uri.file(path), isDirty: true }] });
    await expect(application.saveResource(resource)).rejects.toThrow(source === "disk" ? "changed on disk" : "unsaved editor changes");
    expect(await readFile(join(root, "api/docs/review.ts"), "utf8")).toBe(resource.target.content);
  });

  it("removes newly created companions when a later write fails, allowing retry", async () => {
    const resource = bundle();
    const originalWrite = vscode.workspace.fs.writeFile.bind(vscode.workspace.fs);
    const write = vi.spyOn(vscode.workspace.fs, "writeFile").mockImplementation(async (uri, content) => {
      if (uri.fsPath.endsWith("review.ts")) throw new Error("Disk full");
      return originalWrite(uri, content);
    });
    await expect(application.saveResource(resource)).rejects.toThrow("Disk full");
    for (const file of resource.draft!.files!) await expect(readFile(join(root, file.path))).rejects.toThrow();
    write.mockRestore();
    await expect(application.saveResource(resource)).resolves.toMatchObject({ files: expect.any(Array) });
  });

  it("restores updated companions if saving the primary file fails", async () => {
    const resource = bundle();
    resource.target = await application.saveResource(resource);
    resource.draft!.files![0]!.content = "Revised policy";
    resource.draft!.content = "export function review() { return 2; }";
    const originalWrite = vscode.workspace.fs.writeFile.bind(vscode.workspace.fs);
    let failed = false;
    vi.spyOn(vscode.workspace.fs, "writeFile").mockImplementation(async (uri, content) => {
      if (uri.fsPath.endsWith("review.ts") && !failed) { failed = true; throw new Error("Write failed"); }
      return originalWrite(uri, content);
    });
    await expect(application.saveResource(resource)).rejects.toThrow("Write failed");
    expect(await readFile(join(root, "rules/review.md"), "utf8")).toBe(resource.target.files![0]!.content);
    expect(await readFile(join(root, "api/docs/review.ts"), "utf8")).toBe(resource.target.content);
  });
});

describe("skillEntryId", () => {
  it("recognizes only a canonical <id>/SKILL.md entry", () => {
    expect(skillEntryId({ kind: "skill", path: "demo/SKILL.md" })).toBe("demo");
    expect(skillEntryId({ kind: "skill", path: "vendor/lib/demo/SKILL.md" })).toBe("demo");
    expect(skillEntryId({ kind: "skill", path: "demo/commands/review.md" })).toBeUndefined();
    expect(skillEntryId({ kind: "skill", path: "bad id/SKILL.md" })).toBeUndefined();
    expect(skillEntryId({ kind: "rule", path: "demo/SKILL.md" })).toBeUndefined();
  });
});
