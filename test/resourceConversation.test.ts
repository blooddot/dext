import { describe, expect, it, vi } from "vitest";
import type { ExecutionMetadata, InputExecutionResponse, InvocationAst } from "../src/shared/contracts/types.js";
import type { DextHistorySession } from "../src/features/conversations/contracts/history.js";
import { DextConversationPreferences } from "../src/features/conversations/host/conversationPreferences.js";
import { DextHistoryStore } from "../src/features/conversations/host/historyStore.js";
import { MemoryHistoryBackend } from "./historyBackend.js";
import { conversationTitle } from "../src/features/conversations/presentation/historyRender.js";
import type { ResourceDocument, ResourceSession, ResourceTarget } from "../src/features/resources/contracts/resourceSession.js";
import type { ApiFlow } from "../src/features/dextApi/contracts/apiFlow.js";
import type { WebviewResponse } from "../src/platform/webviewProtocol.js";
import { ResourceEditors } from "../src/features/resources/host/resourceEditors.js";
import { DextSidebarProvider } from "../src/app/sidebarProvider.js";
import type { TurnExecutionHost } from "../src/features/conversations/contracts/execution.js";
import { BUILTIN_METHODS } from "../src/features/dextApi/domain/builtins.js";
import { conversation, createConversationHarness, HarnessState, seedHistory } from "./conversationHarness.js";
import * as vscode from "vscode";

const webviewState = vi.hoisted(() => ({
  previewProvider: undefined as { provideTextDocumentContent(uri: unknown): string } | undefined,
  nextUri: 0
}));

vi.mock("vscode", () => {
  const uri = (path: string) => ({
    scheme: "file",
    path,
    fsPath: path,
    toString: () => path,
    with: () => uri(path)
  });
  return {
    Disposable: {
      from: (...items: Array<{ dispose(): void }>) => ({
        dispose: () => { for (const item of items) item.dispose(); }
      })
    },
    Uri: {
      joinPath: (base: { fsPath: string }, ...parts: string[]) => uri([base.fsPath, ...parts].join("/")),
      file: (path: string) => uri(path),
      from: ({ scheme, path }: { scheme: string; path: string }) => {
        const value = `${scheme}://${path}/${++webviewState.nextUri}`;
        return { scheme, path, fsPath: path, toString: () => value, with: () => uri(path) };
      }
    },
    workspace: {
      workspaceFolders: undefined,
      getConfiguration: () => ({ get: () => undefined }),
      registerTextDocumentContentProvider: (
        _scheme: string,
        provider: { provideTextDocumentContent(uri: unknown): string }
      ) => {
        webviewState.previewProvider = provider;
        return { dispose: vi.fn() };
      },
      onDidCloseTextDocument: () => ({ dispose: vi.fn() }),
      openTextDocument: vi.fn()
    },
    ViewColumn: { Active: -1, Beside: -2 },
    window: {
      showWarningMessage: vi.fn(),
      showQuickPick: vi.fn(),
      showTextDocument: vi.fn(),
      showInformationMessage: vi.fn(),
      createOutputChannel: () => ({ appendLine: vi.fn() })
    },
    commands: { executeCommand: vi.fn() },
    extensions: { getExtension: () => undefined }
  };
});

const REVIEW: ResourceDocument = { name: "review", content: "Review carefully" };

function askResponse(text: string): InputExecutionResponse {
  return { kind: "workflow", executions: [{
    invocation: { kind: "invocation", method: "ask", arguments: [], source: "chat" },
    method: { id: "ask", title: "Ask", kind: "command", source: "builtin" }, durationMs: 1,
    result: { kind: "ask", text }
  }] };
}

function storedResourceSession(resource: ResourceSession): DextHistorySession {
  return { id: "resource", createdAt: 1, updatedAt: 1, turns: [], resource };
}

interface SidebarHarnessOptions {
  sessions?: DextHistorySession[];
  executeInput?: TurnExecutionHost["executeInput"];
  draftCodeResource?: TurnExecutionHost["draftCodeResource"];
  draftResource?: (
    resource: ResourceSession,
    source: string,
    metadata: Readonly<ExecutionMetadata>
  ) => Promise<{ draft: ResourceDocument; response: InputExecutionResponse }>;
  saveResource?: (resource: ResourceSession) => Promise<ResourceTarget>;
  apiFlow?: (content: string, entryName?: string) => Promise<ApiFlow | undefined>;
}

const defaultDraftResource = async (): Promise<{ draft: ResourceDocument; response: InputExecutionResponse }> => ({
  draft: structuredClone(REVIEW),
  response: askResponse(REVIEW.content)
});
const defaultSaveResource = async (resource: ResourceSession): Promise<ResourceTarget> => ({
  ...resource.draft!,
  path: "review.md"
});

/** A real sidebar for the resource actions it still owns. The conversation
 * stack inside it is real too; only VS Code and the application are fakes. */
function createSidebarHarness(options: SidebarHarnessOptions = {}) {
  const state = new HarnessState();
  const history = new DextHistoryStore(new MemoryHistoryBackend({ sessions: options.sessions ?? [] }));
  const preferences = new DextConversationPreferences(state as never);
  const posted: WebviewResponse[] = [];
  const draftResource = vi.fn(options.draftResource ?? defaultDraftResource);
  const saveResource = vi.fn(options.saveResource ?? defaultSaveResource);
  const readResource = vi.fn(async (_type: string, _scope: string, path: string, name: string) => ({ name, path, content: "Existing document" }));
  const apiFlow = vi.fn(options.apiFlow ?? (async () => undefined));
  const undoResourceCreation = vi.fn();
  const application = {
    resourceRoot: (type: string, scope: string) => vscode.Uri.file(`/${scope}/${type}s`),
    undoResourceCreation,
    state: () => ({
      agentSelection: { profileId: "codex", mode: "agent" },
      resourceRoots: { global: "/global", project: "/project" }
    }),
    agentProfiles: () => [],
    composerTypes: async () => ({ declaration: "", apiPaths: [], modules: [] }),
    draftResource,
    draftCodeResource: options.draftCodeResource,
    saveResource,
    readResource,
    apiFlow,
    reload: async () => undefined,
    setAgentSelection: () => undefined,
    endAgentSession: () => undefined,
    executeConversation: async (): Promise<InputExecutionResponse> => ({ kind: "workflow", executions: [] }),
    executeInput: options.executeInput ?? (async (): Promise<InputExecutionResponse> => ({ kind: "workflow", executions: [] })),
    registry: { get: () => undefined },
    isTrustedLocalWorkspace: () => false,
    planUri: () => undefined,
    storage: { globalStorageUri: { fsPath: "/global-storage" } }
  };
  const sidebar = new DextSidebarProvider(
    { fsPath: "/extension" } as unknown as vscode.Uri,
    application as never,
    history,
    preferences
  );
  const view = {
    webview: {
      options: {},
      html: "",
      cspSource: "",
      onDidReceiveMessage: vi.fn(),
      postMessage: async (message: WebviewResponse) => { posted.push(structuredClone(message)); },
      asWebviewUri: (value: unknown) => value
    },
    onDidDispose: vi.fn(),
    onDidChangeVisibility: vi.fn()
  };
  sidebar.resolveWebviewView(view as unknown as vscode.WebviewView);

  const receive = async (request: unknown): Promise<void> => {
    await (sidebar as unknown as { receive(raw: unknown): Promise<void> }).receive(request);
  };

  /** Stores the resource conversation, lets the real provider hydrate it, and
   * opens it exactly as the history list would. */
  async function seed(resource: ResourceSession): Promise<string> {
    await seedHistory(history, [storedResourceSession(resource)]);
    await receive({ type: "ready" });
    const stored = (await history.sessions())[0];
    if (!stored) throw new Error("The resource conversation was not stored.");
    await sidebar.openConversation(stored);
    return stored.id;
  }

  async function run(source: string): Promise<void> {
    await receive({ type: "executeInput", mode: "ask", source });
  }

  return { sidebar, history, posted, undoResourceCreation, draftResource, saveResource, readResource, apiFlow, seed, receive, run };
}

function createRuleHarness(draft = REVIEW) {
  const harness = createSidebarHarness({
    draftCodeResource: async () => ({ resource: { type: "rule", scope: "global", draft }, result: { kind: "ask", text: "Draft files" } }),
    executeInput: async (source, metadata) => {
      expect(source).toBe('import { api } from "dext";\n\nawait api.create("rule", "global");');
      const method = { ...BUILTIN_METHODS.find(item => item.id === "api.create")!, source: "builtin" as const };
      const invocation: InvocationAst = { kind: "invocation", method: method.id, source: "code", arguments: [] };
      const result = await metadata.draftCodeResource!({ method, metadata, context: [], arguments: { type: "rule", scope: "global" },
        invocation });
      return { kind: "workflow", executions: [...askResponse("Earlier call").executions, { method, invocation, result, durationMs: 0 }] };
    }
  });
  async function createRule() {
    await harness.receive({ type: "ready" });
    await harness.sidebar.editResource("rule", "global");
    return (await harness.history.sessions())[0]!.id;
  }
  return { ...harness, createRule };
}

describe("resource conversations", () => {
  it("opens the bundled guide read-only when the workspace copy and Markdown preview are unavailable", async () => {
    const editors = new ResourceEditors();
    const guide = { path: "handbook/ui-guide.md", content: "# Guide", uri: undefined };
    vi.mocked(vscode.commands.executeCommand).mockRejectedValueOnce(new Error("Markdown preview disabled"));
    try {
      await editors.showGuide(guide);

      const target = vi.mocked(vscode.window.showTextDocument).mock.calls.at(-1)?.[0];
      expect(target).toMatchObject({ scheme: "dext-draft" });
      expect(webviewState.previewProvider?.provideTextDocumentContent(target)).toBe(guide.content);
    } finally {
      editors.dispose();
      vi.mocked(vscode.commands.executeCommand).mockClear();
      vi.mocked(vscode.window.showTextDocument).mockClear();
    }
  });

  it("opens and persists a new dedicated tab with read-only generation", async () => {
    const harness = createConversationHarness();
    await harness.seed([storedResourceSession({ type: "rule", scope: "global" })]);

    const created = await harness.controller.start(false, { type: "api", scope: "project" });

    expect(created.id).not.toBe("resource");
    expect(created.resource).toEqual({ type: "api", scope: "project" });
    expect(conversationTitle(created)).toBe("New resource");
    // A resource conversation is generated in the read-only ask mode.
    expect(harness.controller.selection(created.id)?.mode).toBe("ask");
    expect((await harness.history.sessions()).find((item) => item.id === created.id)?.resource)
      .toEqual({ type: "api", scope: "project" });
  });

  it("keeps rapid new-tab requests separate while history is being persisted", async () => {
    const harness = createConversationHarness();
    let release!: () => void;
    const pendingPersistence = new Promise<void>((resolve) => { release = resolve; });
    // Hold both selections in flight so the second tab is created before the
    // first one finishes writing its layout and history.
    vi.spyOn(harness.preferences, "setConversationSelection").mockReturnValue(pendingPersistence);

    const first = harness.controller.start(false, { type: "api", scope: "project" });
    const firstId = harness.controller.active().id;
    const second = harness.controller.start(false, { type: "api", scope: "project" });
    const secondId = harness.controller.active().id;
    expect(secondId).not.toBe(firstId);
    release();
    await Promise.all([first, second]);

    expect((await harness.history.sessions()).map((session) => session.id))
      .toEqual(expect.arrayContaining([firstId, secondId]));
    // The sidebar still announces a newly started tab with outputSession, but
    // that IPC step is outside the controller. At this level only the latest
    // tab may become the current conversation after concurrent starts.
    expect(harness.messages.flatMap((message) => message.type === "conversations" ? [message.activeId] : []))
      .toEqual([secondId]);
  });

  it("opens Edit in Dext as a Code turn pinned to the saved resource", async () => {
    const harness = createSidebarHarness();
    await harness.receive({ type: "ready" });

    await harness.sidebar.editResource("api", "project", { path: "git/commit.ts", name: "git.commit" });

    const edit = (await harness.history.sessions()).flatMap(item => item.turns)[0]!;
    expect(edit.mode).toBe("code");
    expect(edit.input).toContain("await api.edit(");
    expect(edit.input).toContain('path: "git/commit.ts"');
    expect(harness.saveResource).not.toHaveBeenCalled();
  });

  it("records a resource turn and retains the draft across history reload", async () => {
    const harness = createConversationHarness();
    await harness.seed([storedResourceSession({ type: "rule", scope: "global", draft: { name: "review", content: "Initial draft" } })]);
    const session = harness.controller.session("resource");
    if (!session) throw new Error("The seeded resource conversation was not hydrated.");
    harness.controller.activate(session);
    harness.draftResource.mockImplementation(async () => ({
      draft: structuredClone(REVIEW),
      response: askResponse(REVIEW.content)
    }));

    await harness.coordinator.execute(session, "agent", "Revise the draft rule");

    expect(harness.draftResource).toHaveBeenCalledOnce();
    expect(session.turns[0]?.mode).toBe("ask");
    // Drafting never writes the resource: saving stays an explicit action.
    expect(session.resource).toMatchObject({ draft: REVIEW, saved: false });
    expect(session.resource?.target).toBeUndefined();
    expect((await harness.history.sessions())[0]?.resource?.draft).toEqual(REVIEW);
    expect(conversationTitle(session)).toBe("review");
    // The `execution` IPC row is posted by the sidebar's notifier, which the
    // harness deliberately stubs out. The controller-owned equivalent is the
    // conversation state that the recorded turn counts in.
    const states = harness.messages.flatMap((message) => message.type === "conversations" ? [message] : []);
    expect(states.at(-1)?.sessions.find((item) => item.id === "resource")?.turnCount).toBe(1);

    const reloaded = createConversationHarness();
    await reloaded.seed(await harness.history.sessions());
    expect(reloaded.controller.session("resource")?.resource?.draft).toEqual(REVIEW);
    expect(reloaded.controller.session("resource")?.turns[0]?.mode).toBe("ask");
  });

  it("keeps background drafts attached to their original tab", async () => {
    const harness = createConversationHarness();
    await harness.seed([
      storedResourceSession({ type: "rule", scope: "global", draft: { name: "review", content: "Initial draft" } }),
      conversation("chat", [{ id: "chat-turn", createdAt: 2, input: "hello", process: [], output: "" }])
    ]);
    const resourceSession = harness.controller.session("resource");
    const chatSession = harness.controller.session("chat");
    if (!resourceSession || !chatSession) throw new Error("The seeded conversations were not hydrated.");
    harness.controller.activate(resourceSession);
    harness.draftResource.mockImplementation(async () => {
      // The user switches tabs while the background generation is still running.
      harness.controller.activate(chatSession);
      return { draft: structuredClone(REVIEW), response: askResponse(REVIEW.content) };
    });

    await harness.coordinator.execute(resourceSession, "agent", "Generate");

    expect(chatSession.resource).toBeUndefined();
    expect(chatSession.turns).toHaveLength(1);
    expect(chatSession.turns[0]?.input).toBe("hello");
    expect(resourceSession.resource?.draft?.name).toBe("review");
    expect(resourceSession.turns).toHaveLength(1);
    expect((await harness.history.sessions()).find((item) => item.id === "chat")?.resource).toBeUndefined();
    expect((await harness.history.sessions()).find((item) => item.id === "resource")?.resource?.draft?.name).toBe("review");
  });

  it("preserves the previous draft after cancellation even if the provider returns a result", async () => {
    const harness = createConversationHarness();
    await harness.seed([storedResourceSession({
      type: "rule", scope: "global", draft: { name: "earlier", content: "Keep this draft" }
    })]);
    const session = harness.controller.session("resource");
    if (!session) throw new Error("The seeded resource conversation was not hydrated.");
    harness.controller.activate(session);
    harness.draftResource.mockImplementation(async () => {
      harness.coordinator.abort("resource");
      return { draft: structuredClone(REVIEW), response: askResponse(REVIEW.content) };
    });

    await harness.coordinator.execute(session, "ask", "Revise");

    expect(session.resource?.draft?.content).toBe("Keep this draft");
    expect(session.turns[0]?.error).toContain("stopped");
    expect((await harness.history.sessions())[0]?.resource?.draft?.content).toBe("Keep this draft");
  });

  it("creates and opens the real file, then reviews later changes in a native diff before applying them", async () => {
    const harness = createRuleHarness();
    const sessionId = await harness.createRule();

    expect(harness.saveResource).toHaveBeenCalledOnce();
    const created = (await harness.history.sessions())[0]!.turns[0]!;
    expect(created.mode).toBe("code");
    expect(created.response?.executions.map(step => step.result)).toMatchObject([
      { text: "Earlier call" }, { text: expect.stringContaining("Created Rule · Global") }
    ]);
    expect(vscode.window.showTextDocument).toHaveBeenCalledWith(expect.objectContaining({ fsPath: "/global/rules/review.md" }), { preview: false });
    expect((await harness.history.sessions())[0]?.resource)
      .toEqual({ type: "rule", scope: "global", created: true, saved: true, target: { ...REVIEW, path: "review.md" } });
    const states = harness.posted.flatMap((message) => message.type === "conversations" ? [message] : []);
    expect(states.at(-1)).toMatchObject({ activeId: sessionId, selection: { mode: "code" } });

    harness.draftResource.mockResolvedValueOnce({ draft: { ...REVIEW, content: "Revised" }, response: askResponse("Revised") });
    await harness.run("Revise the saved rule");
    expect(harness.draftResource.mock.calls[0]?.[0].target?.path).toBe("review.md");
    expect(harness.saveResource).toHaveBeenCalledOnce();
    const diff = vi.mocked(vscode.commands.executeCommand).mock.calls.find(call => call[0] === "vscode.diff")!;
    expect(webviewState.previewProvider!.provideTextDocumentContent(diff[1])).toBe(REVIEW.content);
    expect(webviewState.previewProvider!.provideTextDocumentContent(diff[2])).toBe("Revised");
    await harness.receive({ type: "saveResource", sessionId });
    expect(harness.saveResource).toHaveBeenCalledTimes(2);
    expect((await harness.history.sessions())[0]?.resource)
      .toEqual({ type: "rule", scope: "global", saved: true, target: { name: "review", path: "review.md", content: "Revised" } });
  });

  it("opens the MCP assistant with the requested destination instead of creating a blank tab", async () => {
    const harness = createSidebarHarness();
    await harness.receive({ type: "ready" });
    await harness.sidebar.editResource("mcp", "global");
    expect(harness.posted).toContainEqual({ type: "mcpAssistant", scope: "global" });
  });

  it.each([
    { resourceSource: "describe", type: "rule", input: "Review changes" },
    { resourceSource: "import", type: "skill", input: "https://github.com/acme/demo" }
  ] as const)("retries a legacy $resourceSource turn through api.create with its original input", async ({ resourceSource, type, input }) => {
    const session = storedResourceSession({ type, scope: "global" });
    session.turns.push({ id: "legacy", createdAt: 1, mode: "ask", input, resourceSource, process: [], output: "" });
    const executeInput = vi.fn<TurnExecutionHost["executeInput"]>().mockResolvedValue({ kind: "workflow", executions: [] });
    const harness = createSidebarHarness({ sessions: [session], executeInput });
    await harness.receive({ type: "ready" });

    await harness.sidebar.retryTurn(session.id, "legacy");

    expect(executeInput.mock.calls[0]?.[0]).toContain(`await api.create("${type}", "global", "${input}");`);
    expect(harness.draftResource).not.toHaveBeenCalled();
    expect(harness.saveResource).not.toHaveBeenCalled();
    const retried = (await harness.history.session(session.id))?.turns.at(-1);
    expect(retried?.mode).toBe("code");
    expect(retried?.resourceSource).toBeUndefined();
  });

  it("keeps a pending import intact when retrying the old import in a new Code tab", async () => {
    const session = storedResourceSession({ type: "skill", scope: "project", origin: "import", draft: REVIEW });
    session.turns.push({ id: "legacy", createdAt: 1, mode: "ask", input: "https://github.com/acme/demo",
      resourceSource: "import", process: [], output: "" });
    const harness = createSidebarHarness({ sessions: [session] });
    await harness.receive({ type: "ready" });

    await harness.sidebar.retryTurn(session.id, "legacy");

    expect((await harness.history.session(session.id))?.resource?.draft).toEqual(REVIEW);
    const retry = (await harness.history.sessions()).find(item => item.id !== session.id);
    expect(retry?.turns[0]).toMatchObject({ mode: "code", input: expect.stringContaining('api.create("skill", "project", "https://github.com/acme/demo")') });
  });

  it("makes a scope change a copy and retains the unsaved document", async () => {
    const harness = createSidebarHarness();
    const sessionId = await harness.seed({
      type: "rule",
      scope: "global",
      target: { name: "review", content: "Original", path: "review.md" },
      draft: { name: "review", content: "Revised" }
    });

    await harness.receive({ type: "resourceOptions", sessionId, resourceType: "rule", scope: "project" });

    expect((await harness.history.sessions())[0]?.resource).toEqual({
      type: "rule", scope: "project", draft: { name: "review", content: "Revised" }
    });
    expect(harness.saveResource).not.toHaveBeenCalled();
    const contexts = harness.posted.flatMap((message) => message.type === "resourceContext" ? [message] : []);
    expect(contexts.at(-1)?.resource).toEqual({
      type: "rule", scope: "project", draft: { name: "review", content: "Revised" }
    });
  });

  it("keeps import mode when changing the destination scope", async () => {
    const harness = createSidebarHarness();
    const sessionId = await harness.seed({
      type: "skill", scope: "global", origin: "import",
      draft: { name: "archify", content: "# Archify", files: [{ path: "skill-packs/archify/LICENSE", content: "MIT" }] }
    });

    await harness.receive({ type: "resourceOptions", sessionId, resourceType: "skill", scope: "project" });

    expect((await harness.history.sessions())[0]?.resource).toEqual({
      type: "skill", scope: "project", origin: "import",
      draft: { name: "archify", content: "# Archify", files: [{ path: "skill-packs/archify/LICENSE", content: "MIT" }] }
    });
  });

  it("keeps drafts on save failure and reports errors to the owning tab", async () => {
    const harness = createRuleHarness();
    harness.saveResource.mockRejectedValueOnce(new Error("File changed"));

    const sessionId = await harness.createRule();
    const session = (await harness.history.sessions())[0]!;
    expect(session.resource?.draft).toEqual(REVIEW);
    expect(session.turns[0]?.error).toContain("File changed");
    await harness.receive({ type: "saveResource", sessionId });
    expect((await harness.history.sessions())[0]?.resource?.target?.content).toBe(REVIEW.content);
  });

  it("retains supporting files through history, save, and destination changes", async () => {
    const files = [{ path: "rules/review-checks.md", content: "Check evidence" }];
    const harness = createRuleHarness({ ...REVIEW, files });
    const sessionId = await harness.createRule();
    expect((await harness.history.sessions())[0]?.resource?.target?.files).toEqual(files);

    await harness.receive({ type: "resourceOptions", sessionId, resourceType: "rule", scope: "project" });
    expect((await harness.history.sessions())[0]?.resource?.draft?.files).toEqual(files);
    expect((await harness.history.sessions())[0]?.resource?.target).toBeUndefined();
  });

  it("starts a targeted refactor and previews the entry, private module and namespace without saving", async () => {
    const target = { name: "docs.review", path: "docs/review.ts", content: "original" };
    const draft = {
      name: target.name, content: "updated", files: [{ path: "api/docs/review/values.ts", content: "private" }],
      apiIndex: { path: "api/docs/index.ts", previous: "old index", content: "new index" }
    };
    const draftCodeResource = vi.fn<TurnExecutionHost["draftCodeResource"]>(async () => ({
      resource: { type: "api", scope: "project", refactor: "split", target, draft, saved: false }, result: { kind: "ask", text: "Preview" }
    }));
    const harness = createSidebarHarness({ draftCodeResource, executeInput: async (_source, metadata) => {
      const method = { ...BUILTIN_METHODS.find(item => item.id === "api.refactor")!, source: "builtin" as const };
      await metadata.draftCodeResource!({ method, metadata, context: [], arguments: { path: target.path, input: "Extract functions", mode: "split" },
        invocation: { kind: "invocation", method: method.id, source: "code", arguments: [] } });
      return askResponse("Preview");
    } });
    await harness.receive({ type: "ready" });
    const commands = vi.mocked(vscode.commands.executeCommand);
    commands.mockClear();

    await harness.sidebar.refactorApi("project", target.path, "single");

    expect((await harness.history.sessions())[0]?.turns[0]).toMatchObject({
      mode: "code", input: expect.stringContaining('await api.refactor({\n  path: "docs/review.ts",\n  echo: true')
    });
    expect(draftCodeResource).toHaveBeenCalledWith(expect.anything(), undefined);
    expect(harness.draftResource).not.toHaveBeenCalled();
    expect(harness.saveResource).not.toHaveBeenCalled();
    const diff = commands.mock.calls.find(call => call[0] === "_workbench.openMultiDiffEditor")!;
    const { resources } = diff[1] as { resources: { originalUri: vscode.Uri; modifiedUri: vscode.Uri }[] };
    expect(resources.map(file => [file.originalUri, file.modifiedUri].map(uri =>
      webviewState.previewProvider!.provideTextDocumentContent(uri)))).toEqual([
      ["original", "updated"], ["", "private"], ["old index", "new index"]
    ]);
    commands.mockClear();
  });

  it("previews both paths of a pure move and the contents of a removed file before discard", async () => {
    const move = { from: "api/team/a.ts", to: "api/team/lib/a.ts" };
    const deleted = "api/team/b.ts";
    const harness = createSidebarHarness();
    const sessionId = await harness.seed({
      type: "api", scope: "global", refactor: "modules",
      target: { name: "team.a", path: "team/a.ts", content: "one", files: [{ path: deleted, content: "two" }] },
      draft: { name: "team.a", content: "one", layout: { primary: move.to, moves: [move], deletes: [deleted] } }
    });
    const commands = vi.mocked(vscode.commands.executeCommand);
    commands.mockClear();

    await harness.receive({ type: "openResource", sessionId });
    const diff = commands.mock.calls.find(call => call[0] === "_workbench.openMultiDiffEditor")!;
    const { resources } = diff[1] as { resources: { originalUri: vscode.Uri; modifiedUri: vscode.Uri }[] };
    expect(resources.map(file => [file.originalUri, file.modifiedUri].map(uri =>
      webviewState.previewProvider!.provideTextDocumentContent(uri)))).toEqual([["one", "one"], ["two", ""]]);
    expect(resources[0]!.originalUri.toString()).toContain(move.from);
    expect(resources[0]!.modifiedUri.toString()).toContain(move.to);
    commands.mockClear();
    await harness.receive({ type: "discardResource", sessionId });
    expect(harness.saveResource).not.toHaveBeenCalled();
  });

  it("shows both changed files and discards the draft without touching its target", async () => {
    const harness = createSidebarHarness();
    const sessionId = await harness.seed({
      type: "rule", scope: "global",
      target: { ...REVIEW, path: "review.md", files: [{ path: "rules/checks.md", content: "Original" }] },
      draft: { ...REVIEW, content: "Updated", files: [{ path: "rules/checks.md", content: "Revised" }] }
    });

    await harness.receive({ type: "openResource", sessionId });
    const diff = vi.mocked(vscode.commands.executeCommand).mock.calls.find(call => call[0] === "_workbench.openMultiDiffEditor")!;
    const { resources } = diff[1] as { resources: { originalUri: vscode.Uri; modifiedUri: vscode.Uri }[] };
    expect(resources.map(file => [file.originalUri, file.modifiedUri].map(uri =>
      webviewState.previewProvider!.provideTextDocumentContent(uri)))).toEqual([[REVIEW.content, "Updated"], ["Original", "Revised"]]);

    await harness.receive({ type: "discardResource", sessionId });
    expect(harness.saveResource).not.toHaveBeenCalled();
    const resource = (await harness.history.sessions())[0]?.resource;
    expect(resource?.draft).toBeUndefined();
    expect(resource?.target?.content).toBe(REVIEW.content);
  });

  it("navigates to the saved API and requires confirmation to undo its creation", async () => {
    const harness = createSidebarHarness();
    const sessionId = await harness.seed({
      type: "api", scope: "project", saved: true, created: true,
      target: { name: "docs.review", path: "docs/review.ts", content: "export function review() {}" }
    });
    await harness.receive({ type: "resourceFlow", sessionId });
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith("dext.viewResources", expect.any(String), "project");
    await harness.receive({ type: "undoResource", sessionId });
    expect(harness.undoResourceCreation).not.toHaveBeenCalled();
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce("Undo creation" as never);
    await harness.receive({ type: "undoResource", sessionId });
    expect(harness.undoResourceCreation).toHaveBeenCalledOnce();
    expect((await harness.history.sessions())[0]?.resource).toEqual({ type: "api", scope: "project" });
  });
});
