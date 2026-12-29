import { describe, expect, it, vi } from "vitest";
import { DextHistoryStore } from "../src/features/conversations/host/historyStore.js";
import { MemoryHistoryBackend } from "./historyBackend.js";
import { DextConversationPreferences } from "../src/features/conversations/host/conversationPreferences.js";
import type { DextHistorySession } from "../src/features/conversations/contracts/history.js";
import type { AgentSelection } from "../src/features/agents/contracts/agent.js";
import { DextSidebarProvider } from "../src/app/sidebarProvider.js";
import { CodexAgentRunner } from "../src/features/agents/host/adapters/codex/codexAgentRunner.js";
import { ClaudeAgentRunner } from "../src/features/agents/host/adapters/claude/claudeAgentRunner.js";
import type { ExecutionMetadata } from "../src/shared/contracts/types.js";
import type { WebviewResponse } from "../src/platform/webviewProtocol.js";

const host = vi.hoisted(() => ({ executeCommand: vi.fn().mockResolvedValue(undefined), showInformationMessage: vi.fn() }));
vi.mock("vscode", () => ({
  commands: host, window: host, extensions: { getExtension: () => undefined },
  workspace: { workspaceFolders: [], getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }) }
}));

class MemoryState {
  private values = new Map<string, unknown>();
  get<T>(key: string, fallback: T): T { return this.values.has(key) ? this.values.get(key) as T : fallback; }
  async update(key: string, value: unknown): Promise<void> { this.values.set(key, value); }
}

const selection: AgentSelection = {
  mode: "agent", permission: "workspace-write", profileId: "codex", model: "model",
  reasoningEffort: "", speed: "", serviceTier: ""
};

function sidebarFixture(options: {
  history: DextHistoryStore;
  preferences?: DextConversationPreferences;
  application?: Record<string, unknown>;
} ) {
  const messages: WebviewResponse[] = [];
  const application = {
    state: () => ({ agentSelection: selection }),
    setAgentSelection: vi.fn(),
    endAgentSession: vi.fn(),
    agentProfiles: () => [],
    outputLanguage: () => undefined,
    storage: { globalStorageUri: { fsPath: "/global-storage" } },
    ...options.application
  };
  const preferences = options.preferences ?? new DextConversationPreferences(new MemoryState() as never);
  const sidebar = new DextSidebarProvider({} as never, application as never, options.history, preferences);
  const internals = sidebar as unknown as {
    view?: unknown;
    messageQueue: { markReady(): WebviewResponse[] };
    post(message: WebviewResponse): Promise<void>;
    receive(message: unknown): Promise<void>;
    run(mode: string, source: string): Promise<void>;
    postActiveExecution(sessionId: string, switchId?: number): Promise<void>;
  };
  internals.view = { webview: { postMessage: async (message: WebviewResponse) => { messages.push(message); } } };
  internals.messageQueue.markReady();
  return { sidebar, application, preferences, messages, internals };
}

describe("shared History and Conversation actions", () => {
  it("opens History and renames only an open tab using its current title", async ({ onTestFinished }) => {
    const { sidebar, internals } = sidebarFixture({ history: new DextHistoryStore(new MemoryHistoryBackend()) });
    onTestFinished(() => sidebar.dispose());
    host.executeCommand.mockClear();
    await sidebar.openConversation({ id: "tab", createdAt: 1, updatedAt: 1, turns: [] });
    await sidebar.renameConversation("tab", "Current title");

    await internals.receive({ type: "openHistory" });
    await internals.receive({ type: "renameConversation", sessionId: "missing" });
    await internals.receive({ type: "renameConversation", sessionId: "tab" });

    expect(host.executeCommand.mock.calls.filter(([id]) => id !== "setContext")).toEqual([
      ["dext.openHistory"], ["dext.tab.renameConversation", { sessionId: "tab", dextTabTitle: "Current title" }]
    ]);
  });

  it("loads original Thinking into an opened Clean Fork row without changing the saved or active turn", async () => {
    const timing = { agentMs: 300, toolMs: 20, waitingMs: 0, localMs: 0 };
    const thinking = [{ phase: "message" as const, text: "Checking the plan" }, { phase: "tool" as const, text: "tool output" }];
    const parent: DextHistorySession = { id: "original", createdAt: 1, updatedAt: 2, turns: [{
      id: "a", createdAt: 1, input: "question", output: "answer", timing,
      process: [...thinking, { phase: "input", text: "old question" }, { phase: "todo", text: "old tasks" }]
    }] };
    const history = new DextHistoryStore(new MemoryHistoryBackend({ sessions: [parent] }));
    const { sidebar, messages, internals } = sidebarFixture({ history });
    const fork = await history.fork(parent.turns, undefined, undefined, { mode: "clean", recall: true, sessionId: parent.id, turnId: "a" });
    const copy = fork.turns[0]!;
    await sidebar.openConversation(fork);
    const request = { type: "loadStoredTurn", sessionId: fork.id, turnId: copy.id };
    vi.spyOn(history, "session").mockRejectedValueOnce(new Error("Source temporarily unavailable"));
    await internals.receive(request);
    expect(messages).toContainEqual({ type: "storedTurn", sessionId: fork.id, turn: copy });
    await internals.receive(request);

    expect(messages).toContainEqual({ type: "storedTurn", sessionId: fork.id, turn: { ...copy, process: thinking, timing } });
    expect(copy.process).toEqual([]);
    expect((await history.session(fork.id))!.turns).toEqual([copy]);
    await history.remove(parent.id);
    await internals.receive(request);
    expect(messages.at(-1)).toEqual({ type: "storedTurn", sessionId: fork.id, turn: copy });
  });

  it("sends previews for old turns and delivers their full content when opened", async () => {
    const { sidebar, messages, internals } = sidebarFixture({ history: new DextHistoryStore(new MemoryHistoryBackend()) });
    const turns = Array.from({ length: 100 }, (_, i) => ({
      id: String(i), createdAt: i, input: "prompt " + i, output: "answer " + i, process: []
    }));
    await sidebar.openConversation({ id: "long", createdAt: 0, updatedAt: 99, turns });
    await vi.waitFor(() => expect(messages.some(message => message.type === "outputSession")).toBe(true));
    const snapshot = messages.find(message => message.type === "outputSession")!;
    expect(snapshot.session.previewCount).toBe(99);
    expect(snapshot.session.turns[12]).toMatchObject({ input: "prompt 12", output: "" });
    expect(snapshot.session.turns.at(-1)).toEqual(turns[99]);
    await internals.receive({ type: "findConversation", sessionId: "long", query: "ANSWER 12" });
    expect(messages).toContainEqual({ type: "conversationMatches", sessionId: "long", query: "ANSWER 12", turnIds: ["12"] });
    await internals.receive({ type: "loadStoredTurn", sessionId: "long", turnId: "12" });
    expect(messages).toContainEqual({ type: "storedTurn", sessionId: "long", turn: turns[12] });
  });

  it("keeps an existing conversation's Harness preset when a late selection arrives", async () => {
    const history = new DextHistoryStore(new MemoryHistoryBackend());
    await history.addSuccess("hello", [], { kind: "workflow", executions: [] }, "active", "agent", "turn");
    const preferences = new DextConversationPreferences(new MemoryState() as never);
    const sidebar = new DextSidebarProvider({} as never, {
      state: () => ({ agentSelection: { ...selection, profileId: "deepseek-harness", agentPreset: "standard" } }),
      setAgentSelection: vi.fn(), endAgentSession: vi.fn(), agentProfiles: () => [],
      storage: { globalStorageUri: { fsPath: "/global-storage" } }
    } as never, history, preferences);
    const controller = (sidebar as unknown as { conversation: { controller: { hydrate(): Promise<void>; open(session: DextHistorySession): Promise<void>; selection(id: string): AgentSelection | undefined } } }).conversation.controller;
    await controller.hydrate();
    await controller.open((await history.sessions())[0]!);
    expect(controller.selection("active")?.agentPreset).toBe("standard");
    const setConversationSelection = vi.spyOn(preferences, "setConversationSelection");
    await (sidebar as unknown as { receive(message: unknown): Promise<void> }).receive({
      type: "agentSelection",
      selection: { mode: "agent", permission: "workspace-write", profileId: "deepseek-harness", model: "model", reasoningEffort: "", speed: "", serviceTier: "", agentPreset: "ptc" }
    });
    expect(setConversationSelection).not.toHaveBeenCalled();
    expect(controller.selection("active")?.agentPreset).toBe("standard");
  });

  it("rejects late configuration changes while this conversation runs and unlocks independently of background runs", async () => {
    const history = new DextHistoryStore(new MemoryHistoryBackend());
    await history.addSuccess("prompt", [], { kind: "workflow", executions: [] }, "active", "agent", "turn");
    await history.addSuccess("other", [], { kind: "workflow", executions: [] }, "background", "agent", "turn-2");
    const setAgentSelection = vi.fn();
    const setConversationSelection = vi.fn().mockResolvedValue(undefined);
    const preferences = new DextConversationPreferences(new MemoryState() as never);
    // Both conversations are open tabs: one runs on screen, one behind it.
    await preferences.setConversationLayout({ openConversationIds: ["active", "background"], activeConversationId: "active" });
    preferences.setConversationSelection = setConversationSelection;
    let releaseActive!: () => void;
    const executeConversation = vi.fn(async () => {
      await new Promise<void>((resolve) => { releaseActive = resolve; });
      return { kind: "workflow" as const, executions: [] };
    });
    const fixture = sidebarFixture({ history, preferences, application: { setAgentSelection, executeConversation } });
    const { sidebar, internals } = fixture;
    const provider = sidebar as unknown as {
      conversation: {
        controller: { hydrate(): Promise<void>; loadOpenSession(id: string): Promise<DextHistorySession | undefined>; session(id: string): DextHistorySession | undefined; active(): DextHistorySession; activate(session: DextHistorySession): void; selection(id: string): AgentSelection | undefined };
        coordinator: { running(id: string): boolean; execute(session: DextHistorySession, mode: string, source: string): Promise<void> };
      };
    };
    await provider.conversation.controller.hydrate();
    const active = provider.conversation.controller.session("active")!;
    const background = (await provider.conversation.controller.loadOpenSession("background"))!;
    provider.conversation.controller.activate(active);
    // Activation itself may persist the tab's selection; the late-click guard
    // is about what happens while that conversation runs.
    setConversationSelection.mockClear();
    setAgentSelection.mockClear();
    const activeTurn = provider.conversation.coordinator.execute(active, "agent", "running prompt");
    await vi.waitFor(() => expect(provider.conversation.coordinator.running("active")).toBe(true));
    const runSelection = { mode: "plan", permission: "full-access", profileId: "codex", model: "new-model", reasoningEffort: "high", speed: "", serviceTier: "" } as const;

    expect(provider.conversation.controller.active().id).toBe("active");
    expect((sidebar as unknown as { running(id: string): boolean }).running("active")).toBe(true);
    await internals.receive({ type: "agentSelection", selection: runSelection });
    expect(setConversationSelection).not.toHaveBeenCalled();
    expect(setAgentSelection).not.toHaveBeenCalled();
    expect(provider.conversation.controller.selection("active")?.model).toBe("model");

    await vi.waitFor(() => expect(executeConversation).toHaveBeenCalledTimes(1));
    releaseActive();
    await activeTurn;
    const backgroundTurn = provider.conversation.coordinator.execute(background, "agent", "background prompt");
    await vi.waitFor(() => expect(provider.conversation.coordinator.running("background")).toBe(true));
    await internals.receive({ type: "agentSelection", selection: runSelection });
    expect(setConversationSelection).toHaveBeenCalledTimes(1);
    expect(setAgentSelection).toHaveBeenCalledTimes(1);
    expect(setConversationSelection).toHaveBeenLastCalledWith("active", runSelection);
    expect(setAgentSelection).toHaveBeenLastCalledWith(runSelection);
    expect(provider.conversation.controller.selection("active")).toEqual(runSelection);
    await vi.waitFor(() => expect(executeConversation).toHaveBeenCalledTimes(2));
    releaseActive();
    await backgroundTurn;
  });

  it("steers only the requested live turn and records the accepted instruction", async () => {
    const history = new DextHistoryStore(new MemoryHistoryBackend());
    await history.addSuccess("prompt", [], { kind: "workflow", executions: [] }, "active", "agent", "turn-1");
    const preferences = new DextConversationPreferences(new MemoryState() as never);
    await preferences.setConversationLayout({ openConversationIds: ["active"], activeConversationId: "active" });
    const send = vi.fn().mockResolvedValue(undefined);
    let finish!: () => void;
    const executeConversation = vi.fn(async (_mode: string, _source: string, metadata: ExecutionMetadata) => {
      metadata.registerSteer?.(send);
      await new Promise<void>(resolve => { finish = resolve; });
      return { kind: "workflow" as const, executions: [] };
    });
    const storage = { globalStorageUri: { fsPath: "/global-storage" }, attachmentPrompt: (source: string) => source };
    const { internals, messages } = sidebarFixture({ history, preferences, application: { executeConversation, storage } });
    const running = internals.receive({ type: "executeInput", mode: "agent", source: "start", sessionId: "active" });
    await vi.waitFor(() => expect(messages.some(message => message.type === "steering" && message.available)).toBe(true));
    const turnId = messages.find(message => message.type === "steering")!.turnId;
    const request = { type: "steer", sessionId: "active", turnId, source: "add a test" };
    try {
      await internals.receive({ ...request, turnId: "old" });
      await internals.receive({ ...request, sessionId: "elsewhere" });
      await internals.receive(request);
      expect(send).toHaveBeenCalledOnce();
      expect(send).toHaveBeenCalledWith("add a test", []);
      expect(messages).toContainEqual({ type: "steerResult", sessionId: "active", turnId });
    } finally {
      finish();
      await running;
    }
    await internals.receive(request);
    expect(send).toHaveBeenCalledOnce();
    expect(messages.at(-1)).toMatchObject({ type: "steerResult", error: expect.stringContaining("no longer accepts") });
    expect((await history.sessions())[0]!.turns.at(-1)!.process).toContainEqual(
      expect.objectContaining({ title: "User instruction", text: "add a test" })
    );
  });

  it("runs a queued message in the conversation it names, not the one on screen", async () => {
    const history = new DextHistoryStore(new MemoryHistoryBackend());
    await history.addSuccess("prompt", [], { kind: "workflow", executions: [] }, "active", "agent", "turn-1");
    await history.addSuccess("other", [], { kind: "workflow", executions: [] }, "background", "agent", "turn-2");
    const preferences = new DextConversationPreferences(new MemoryState() as never);
    await preferences.setConversationLayout({ openConversationIds: ["active", "background"], activeConversationId: "active" });
    const executeConversation = vi.fn(async () => ({ kind: "workflow" as const, executions: [] }));
    const { sidebar, messages, internals } = sidebarFixture({ history, preferences, application: { executeConversation } });
    const controller = (sidebar as unknown as {
      conversation: { controller: { hydrate(): Promise<void>; session(id: string): DextHistorySession | undefined; activate(session: DextHistorySession): void; active(): DextHistorySession } };
    }).conversation.controller;
    await controller.hydrate();
    controller.activate(controller.session("active")!);

    await internals.receive({ type: "executeInput", mode: "agent", source: "queued", sessionId: "background" });

    expect(executeConversation).toHaveBeenCalledOnce();
    expect(messages).toContainEqual(expect.objectContaining({ type: "executing", sessionId: "background", queued: true, value: true }));
    expect(controller.active().id).toBe("active");
    expect(controller.session("background")?.turns.map((turn) => turn.input)).toEqual(["other", "queued"]);
    expect(controller.session("active")?.turns.map((turn) => turn.input)).toEqual(["prompt"]);

    // A message for a conversation that is no longer open is refused rather
    // than silently running in the one on screen.
    await internals.receive({ type: "executeInput", mode: "agent", source: "stale", sessionId: "closed" });
    expect(messages.some((message) => message.type === "queueRejected" && message.sessionId === "closed" && message.message === "This conversation is no longer open.")).toBe(true);
    expect(controller.session("active")?.turns.map((turn) => turn.input)).toEqual(["prompt"]);
  });

  it("edits the addressed input, including an unpersisted running turn, without changing saved records", async () => {
    const history = new DextHistoryStore(new MemoryHistoryBackend());
    await history.addSuccess("saved prompt", [], { kind: "workflow", executions: [] }, "source", "ask", "saved");
    await history.addSuccess("other prompt", [], { kind: "workflow", executions: [] }, "other", "ask", "other-turn");
    const { sidebar } = sidebarFixture({ history });
    const provider = sidebar as unknown as {
      conversation: { controller: { hydrate(): Promise<void> }; coordinator: { active(id: string): unknown } };
    };
    await provider.conversation.controller.hydrate();
    vi.spyOn(provider.conversation.coordinator, "active").mockImplementation((sessionId: string) =>
      sessionId === "source" ? { turnId: "running", source: "live prompt" } : undefined);
    const setInput = vi.spyOn(sidebar, "setInput").mockImplementation(() => {});
    await sidebar.editTurnInput("source", "saved");
    expect(setInput).toHaveBeenLastCalledWith("saved prompt");
    await sidebar.editTurnInput("source", "running");
    expect(setInput).toHaveBeenLastCalledWith("live prompt");
    await expect(sidebar.editTurnInput("other", "running")).rejects.toThrow("Conversation turn not found");
    await expect(sidebar.editTurnInput("source", "other-turn")).rejects.toThrow("Conversation turn not found");
    expect(setInput).toHaveBeenCalledTimes(2);
    expect((await history.sessions()).find((session) => session.id === "source")?.turns.map((turn) => turn.input))
      .toEqual(["saved prompt"]);
  });

  it("deletes the addressed background turn without disconnecting the CLI or touching the active conversation", async () => {
    const backend = new MemoryHistoryBackend();
    const history = new DextHistoryStore(backend);
    await history.addSuccess("remove", [], { kind: "workflow", executions: [] }, "background", "ask", "turn-1");
    await history.addSuccess("keep", [], { kind: "workflow", executions: [] }, "active", "ask", "turn-2");
    // Older versions could hold the first CLI ID in memory only.
    await history.setProviderSession("background", "codex", "thread-original");
    const preferences = new DextConversationPreferences(new MemoryState() as never);
    await preferences.setConversationLayout({ openConversationIds: ["active", "background"], activeConversationId: "active" });
    const { sidebar, messages, application } = sidebarFixture({ history, preferences });
    const provider = sidebar as unknown as { conversation: { controller: { hydrate(): Promise<void>; session(id: string): DextHistorySession | undefined } } };
    await provider.conversation.controller.hydrate();
    await sidebar.deleteTurn("turn-1", "background");
    expect(provider.conversation.controller.session("background")?.turns).toEqual([]);
    expect(provider.conversation.controller.session("active")?.turns[0]?.input).toBe("keep");
    expect(application.endAgentSession).not.toHaveBeenCalled();
    expect(messages).toContainEqual(expect.objectContaining({ type: "outputSession" }));
    expect((await new DextHistoryStore(backend).sessions()).find((session) => session.id === "background"))
      .toMatchObject({ turns: [], providerSessions: { codex: "thread-original" } });
    await expect(sidebar.deleteTurn("turn-2", "background")).rejects.toThrow("Conversation turn not found");
    const running = vi.spyOn((sidebar as unknown as { conversation: { coordinator: { running(id: string): boolean } } }).conversation.coordinator, "running").mockReturnValue(true);
    await expect(sidebar.deleteTurn("turn-2", "active")).rejects.toThrow("Stop this Dext turn");
    running.mockRestore();
    expect((await history.sessions()).find((session) => session.id === "active")?.turns).toHaveLength(1);
  });

  it("retries the selected History turn in its original mode and conversation", async () => {
    const history = new DextHistoryStore(new MemoryHistoryBackend());
    await history.addSuccess("original prompt", [], { kind: "workflow", executions: [] }, "source", "ask", "turn-1");
    const sessions = await history.sessions();
    const { sidebar } = sidebarFixture({ history });
    const provider = sidebar as unknown as {
      conversation: { controller: { hydrate(): Promise<void> }; coordinator: { running(id: string): boolean } };
      openConversation(session: DextHistorySession): Promise<void>;
      run(mode: string, source: string): Promise<void>;
    };
    await provider.conversation.controller.hydrate();
    const open = vi.spyOn(sidebar, "openConversation").mockResolvedValue(undefined);
    const run = vi.spyOn(provider as unknown as { run(mode: string, source: string): Promise<void> }, "run").mockResolvedValue(undefined);
    await sidebar.retryTurn("source", "turn-1");
    expect(open).toHaveBeenCalledWith(sessions[0]);
    expect(run).toHaveBeenCalledExactlyOnceWith("ask", "original prompt");
    vi.spyOn(provider.conversation.coordinator, "running").mockReturnValue(true);
    await expect(sidebar.retryTurn("source", "turn-1")).rejects.toThrow("Stop this Dext turn");
    expect(run).toHaveBeenCalledTimes(1);
  });

  it.each((["agent", "ask", "plan", "code"] as const).flatMap((mode) => [false, true].map((fail) => ({ mode, fail }))))(
    "preserves mode and CLI binding through live replay and persistence ($mode, failure=$fail)", async ({ mode, fail }) => {
    const backend = new MemoryHistoryBackend();
    const history = new DextHistoryStore(backend);
    const session: DextHistorySession = { id: "first-session", createdAt: 1, updatedAt: 1, turns: [] };
    const tool = { phase: "tool" as const, id: "tool", text: "before restore" };
    let queuedBaseline: WebviewResponse | undefined;
    const execute = async (metadata: ExecutionMetadata) => {
      metadata.onAgentEvent?.(tool);
      const replay = internals.postActiveExecution(session.id, 77);
      queuedBaseline = messages.find(message => message.type === "agentEvents" && message.switchId === 77);
      await replay;
      metadata.onAgentSessionId?.("codex", "first-cli-thread");
      if (fail) throw new Error("execution failed");
      return { kind: "workflow" as const, executions: [] };
    };
    const { sidebar, messages, internals } = sidebarFixture({
      history,
      application: {
        agentProfiles: () => [{ id: "codex", provider: "codex" }],
        executeConversation: async (requestedMode: string, _input: string, metadata: ExecutionMetadata) => {
          expect(requestedMode).toBe(mode);
          return execute(metadata);
        },
        executeInput: async (_input: string, metadata: ExecutionMetadata) => {
          expect(mode).toBe("code");
          expect(metadata.agentPermission).toBe("full-access");
          return execute(metadata);
        }
      }
    });
    const provider = sidebar as unknown as {
      conversation: {
        controller: { hydrate(): Promise<void>; open(session: DextHistorySession): Promise<void>; active(): DextHistorySession };
        coordinator: { execute(session: DextHistorySession, mode: string, source: string): Promise<void> };
      };
    };
    await provider.conversation.controller.hydrate();
    await provider.conversation.controller.open((await history.sessions())[0] ?? session);
    await provider.conversation.coordinator.execute(provider.conversation.controller.active(), mode, "first prompt");
    expect(messages).toContainEqual(expect.objectContaining({ type: "executing", value: true, mode, source: "first prompt" }));
    if (mode !== "code") expect(queuedBaseline).toMatchObject({ events: expect.arrayContaining([expect.objectContaining(tool)]) });
    const restored = (await new DextHistoryStore(backend).sessions())[0]!;
    expect(restored.providerSessions).toEqual({ codex: "first-cli-thread" });
    expect(restored.turns).toHaveLength(1);
    expect(restored.turns[0]?.mode).toBe(mode);
    expect(Boolean(restored.turns[0]?.error)).toBe(fail);
  });

  it.each(["codex", "claude"] as const)("resumes the same %s CLI ID after final-turn deletion and a store reload", async (provider) => {
    const backend = new MemoryHistoryBackend();
    const history = new DextHistoryStore(backend);
    await history.addSuccess("old message", [], { kind: "workflow", executions: [] }, "session", "ask", "turn");
    await history.removeTurn("session", "turn", { [provider]: "original-cli-id" });
    const restored = (await new DextHistoryStore(backend).sessions())[0]!;
    const calls: Array<{ args: string[]; input: string }> = [];
    const runner = new (provider === "codex" ? CodexAgentRunner : ClaudeAgentRunner)(1000, async (_command, args, input) => {
      if (args[0] === "login") return { stdout: "", stderr: "", code: 1 };
      calls.push({ args: [...args], input });
      const stdout = JSON.stringify(provider === "codex"
        ? { type: "item.completed", item: { type: "agent_message", text: "resumed" } }
        : { type: "result", result: "resumed", session_id: "original-cli-id" });
      return { stdout, stderr: "", code: 0 };
    });
    await expect(runner.runConversation({
      profile: { id: provider, provider, label: provider, command: process.execPath, models: [] },
      mode: "ask", cwd: process.cwd(), input: "continue", allowWorkspaceWrite: false, permission: "read-only",
      metadata: { agentSessionId: restored.id, conversationProviderSessionId: restored.providerSessions![provider]!, conversationContext: "Dext local history" }
    })).resolves.toBe("resumed");
    const call = calls[0]!;
    const resumeIndex = call.args.indexOf(provider === "codex" ? "resume" : "--resume");
    expect(resumeIndex).toBeGreaterThanOrEqual(0);
    expect(call.args[resumeIndex + 1]).toBe("original-cli-id");
    expect(call.input).toBe("continue");
  });
});
