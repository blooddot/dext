import { describe, expect, it, vi } from "vitest";
import type { AgentSelection } from "../src/features/agents/contracts/agent.js";
import type { WebviewResponse } from "../src/platform/webviewProtocol.js";
import type { DextHistoryRecord } from "../src/features/conversations/contracts/history.js";
import type { InputExecutionResponse } from "../src/shared/contracts/types.js";

const host = vi.hoisted(() => ({ executeCommand: vi.fn().mockResolvedValue(undefined) }));
vi.mock("vscode", () => ({
  commands: host,
  window: { showInformationMessage: vi.fn() },
  extensions: { getExtension: () => undefined },
  workspace: { getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }) }
}));

import { DextSidebarProvider } from "../src/app/sidebarProvider.js";
import { DextHistoryStore } from "../src/features/conversations/host/historyStore.js";
import { MemoryHistoryBackend } from "./historyBackend.js";
import { DextConversationPreferences } from "../src/features/conversations/host/conversationPreferences.js";
import { ConversationController } from "../src/features/conversations/host/conversationController.js";
import { conversation, createConversationHarness, defaultSelection, HarnessState } from "./conversationHarness.js";
import { togglePack } from "../src/features/conversations/browser/skillSelection.js";

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const emptyResponse = (): InputExecutionResponse => ({ kind: "workflow", executions: [] });

function turn(id: string): DextHistoryRecord {
  return { id, createdAt: 1, input: "hello", process: [], output: "ok" };
}

/**
 * The sidebar still owns provider discovery and the late-menu guard, so these
 * tests drive the real provider with the real conversation controllers. Only
 * the VS Code surface is mocked.
 */
async function sidebarHarness(options: {
  executeConversation?: () => Promise<InputExecutionResponse>;
  provider?: "deepseek-harness" | "pi";
} = {}) {
  const state = new HarnessState();
  const history = new DextHistoryStore(new MemoryHistoryBackend());
  const preferences = new DextConversationPreferences(state as never);
  let selection: AgentSelection = { ...defaultSelection, profileId: "codex", model: "cached" };
  let models = ["cached-model"];
  const discovery = deferred();
  const storage = deferred();
  const discoverSessionModels = vi.fn(async () => {
    await discovery.promise;
    models = ["discovered-model"];
  });
  const setAgentSelection = vi.fn((next: AgentSelection) => { selection = { ...next }; });
  const setConversationSelection = vi.fn(() => storage.promise);
  const messages: WebviewResponse[] = [];
  const application = {
    state: () => ({ agentSelection: { ...selection }, agentProfiles: [{ id: options.provider ?? "deepseek-harness", provider: options.provider ?? "deepseek-harness", models: [...models] }] }),
    setAgentSelection,
    endAgentSession: vi.fn(),
    agentProfiles: () => [{ id: options.provider ?? "deepseek-harness", provider: options.provider ?? "deepseek-harness" }],
    outputLanguage: () => undefined,
    rules: [{ id: "project:team/audit.md" }, { id: "global:team/audit.md" }],
    skills: { list: () => [{ id: "demo", packId: "demo" }, { id: "demo-review", packId: "demo" }, { id: "loose" }] },
    discoverSessionModels,
    modelDiscoveryKey: () => "pi-command-and-workspace",
    executeConversation: vi.fn(options.executeConversation ?? emptyResponse),
    executeInput: vi.fn(),
    draftResource: vi.fn(),
    applyMethod: vi.fn(),
    isTrustedLocalWorkspace: () => true,
    planUri: () => undefined,
    storage: { globalStorageUri: { fsPath: "/global-storage" } }
  };
  const sidebar = new DextSidebarProvider({} as never, application as never, history, preferences);
  Object.assign(sidebar as unknown as { post(message: WebviewResponse): Promise<void> }, {
    post: async (message: WebviewResponse) => {
      messages.push(message);
    }
  });
  const internals = sidebar as unknown as {
    receive(raw: unknown): Promise<void>;
    conversation: {
      controller: {
        hydrate(): Promise<void>;
        postConversationState(): Promise<void>;
        active(): { id: string; turns: DextHistoryRecord[] };
        selection(sessionId: string): AgentSelection | undefined;
      };
      coordinator: {
        execute(session: { id: string }, mode: "agent", source: string): Promise<void>;
        running(sessionId: string): boolean;
      };
    };
  };
  await internals.conversation.controller.hydrate();
  preferences.setConversationSelection = setConversationSelection as never;
  const select = (profileId: string, patch: Partial<AgentSelection> = {}) => internals.receive({
    type: "agentSelection",
    selection: {
      mode: "agent", permission: "workspace-write", profileId, model: "cached-model",
      reasoningEffort: "", speed: "", serviceTier: "", ...patch
    }
  });
  const states = () => messages.flatMap((message) => message.type === "state" ? [message.state] : []);
  return {
    internals, messages, application, discovery, storage, discoverSessionModels,
    setAgentSelection, setConversationSelection, select, states, sidebar,
    selection: () => selection
  };
}

describe("sidebar agent selection synchronization", () => {
  it.each([
    ["pi", 2], ["deepseek-harness", 1]
  ] as const)("uses the %s discovery scope when switching models on the same backend", async (provider, calls) => {
    const h = await sidebarHarness({ provider });
    h.storage.resolve();
    await h.select(provider, { model: "first" });
    await h.select(provider, { model: "first" });
    await h.select(provider, { model: "second" });
    expect(h.discoverSessionModels).toHaveBeenCalledTimes(calls);
    h.discovery.resolve();
    await vi.waitFor(() => expect(h.states().at(-1)?.agentProfiles[0]?.models).toEqual(["discovered-model"]));
    expect(h.selection().model).toBe("second");
  });

  it("deduplicates Pi discovery and preserves a newer selection after a late reply", async () => {
    const h = await sidebarHarness({ provider: "pi" }); h.storage.resolve();
    await h.select("pi"); await h.select("codex"); await h.select("pi"); await h.select("claude");
    expect(h.discoverSessionModels).toHaveBeenCalledOnce();
    h.discovery.resolve();
    await vi.waitFor(() => expect(h.states().at(-1)?.agentProfiles[0]?.models).toEqual(["discovered-model"]));
    expect(h.states().at(-1)?.agentSelection.profileId).toBe("claude");
    expect(h.selection().profileId).toBe("claude");
  });

  it("keeps Pi cached models on failure and retries discovery when selected again", async () => {
    const h = await sidebarHarness({ provider: "pi" }); h.storage.resolve();
    await h.select("pi"); h.discovery.reject(new Error("Pi missing"));
    await vi.waitFor(() => expect(h.states()).toHaveLength(1));
    expect(h.states()[0]?.agentProfiles[0]?.models).toEqual(["cached-model"]);
    await h.select("codex"); await h.select("pi");
    await vi.waitFor(() => expect(h.discoverSessionModels).toHaveBeenCalledTimes(2));
  });
  it("publishes and commits DeepSeek before storage and model discovery complete", async () => {
    const h = await sidebarHarness();
    const request = h.select("deepseek-harness");
    await vi.waitFor(() => expect(h.states()[0]?.agentSelection.profileId).toBe("deepseek-harness"));
    expect(h.selection().profileId).toBe("deepseek-harness");
    expect(h.states()[0]?.agentProfiles[0]?.models).toEqual(["cached-model"]);
    h.storage.resolve();
    await request;
    // The handler is done even though ACP has not returned a model list.
    expect(h.discoverSessionModels).toHaveBeenCalledOnce();
    h.discovery.resolve();
    await vi.waitFor(() => expect(h.states().at(-1)?.agentProfiles[0]?.models).toEqual(["discovered-model"]));
  });

  it("keeps the latest selection when discovery completes after switching away", async () => {
    const h = await sidebarHarness();
    h.storage.resolve();
    await h.select("deepseek-harness");
    await h.select("claude");
    h.discovery.resolve();
    await vi.waitFor(() => expect(h.states()).toHaveLength(3));
    expect(h.states().at(-1)?.agentSelection.profileId).toBe("claude");
    expect(h.internals.conversation.controller.selection(h.internals.conversation.controller.active().id)?.profileId).toBe("claude");
  });

  it("shares pending discovery across rapid switches back to DeepSeek", async () => {
    const h = await sidebarHarness();
    h.storage.resolve();
    await h.select("deepseek-harness");
    await h.select("codex");
    await h.select("deepseek-harness");
    expect(h.discoverSessionModels).toHaveBeenCalledOnce();
    h.discovery.resolve();
    await vi.waitFor(() => expect(h.states().at(-1)?.agentProfiles[0]?.models).toEqual(["discovered-model"]));
  });

  it("keeps cached models and the accepted selection when discovery fails", async () => {
    const h = await sidebarHarness();
    h.storage.resolve();
    await h.select("deepseek-harness");
    h.discovery.reject(new Error("ACP unavailable"));
    await vi.waitFor(() => expect(h.states()).toHaveLength(1));
    expect(h.states()[0]?.agentSelection.profileId).toBe("deepseek-harness");
    expect(h.states()[0]?.agentProfiles[0]?.models).toEqual(["cached-model"]);
    expect(h.selection().profileId).toBe("deepseek-harness");
    // A failed discovery clears the in-flight promise, so selecting Harness
    // again retries instead of staying permanently "already discovered".
    await h.select("codex");
    await h.select("deepseek-harness");
    await vi.waitFor(() => expect(h.discoverSessionModels).toHaveBeenCalledTimes(2));
  });

  it("keeps installed rules in selection order across Agent changes until explicitly cleared", async () => {
    const h = await sidebarHarness();
    h.storage.resolve();
    const rules = ["global:team/audit.md", "project:team/audit.md"];
    await h.select("codex", { rules: [...rules, "project:gone.md", ...rules] });
    await h.select("claude", { skills: ["demo"] });
    expect(h.selection()).toMatchObject({ rules, skills: ["demo"] });
    await h.select("claude", { rules: [] });
    expect(h.selection().rules).toBeUndefined();
    expect(h.selection().skills).toEqual(["demo"]);
  });

  it("accepts only installed pack members and preserves an absent skills field", async () => {
    const h = await sidebarHarness();
    h.storage.resolve();
    await h.select("codex", { skills: ["demo", "loose", "missing", "demo"] });
    const id = h.internals.conversation.controller.active().id;
    expect(h.internals.conversation.controller.selection(id)?.skills).toEqual(["demo"]);

    // A menu that does not send skills keeps the conversation's current array.
    await h.select("codex", { model: "changed-model" });
    expect(h.internals.conversation.controller.selection(id)?.skills).toEqual(["demo"]);

    // A persisted selection can name a skill uninstalled while the tab was
    // closed; refresh drops it before the composer sees it.
    h.setAgentSelection({ ...h.selection(), skills: ["gone", "loose", "demo-review"] } as AgentSelection);
    await h.sidebar.refresh();
    expect(h.states().at(-1)?.agentSelection.skills).toEqual(["demo-review"]);
  });

  it("preserves pack selection across partial changes and Agent switches", async () => {
    const h = await sidebarHarness();
    h.storage.resolve();
    const id = h.internals.conversation.controller.active().id;
    const pack = ["demo", "demo-review"];
    await h.select("codex", { skills: togglePack([], pack, true) });
    expect(h.selection()).toMatchObject({ skills: pack });
    await h.select("claude");
    expect(h.states().at(-1)?.agentSelection).toMatchObject({ profileId: "claude", skills: pack });
    await h.select("claude", { skills: togglePack(pack, pack, false) });
    expect(h.selection().skills).toBeUndefined();
    expect(h.setConversationSelection).toHaveBeenLastCalledWith(id, expect.not.objectContaining({ skills: expect.anything() }));
  });

  it("rejects a late agent selection while the active conversation is running", async () => {
    const gates: Array<() => void> = [];
    const h = await sidebarHarness({
      executeConversation: async () => {
        await new Promise<void>((resolve) => gates.push(resolve));
        return emptyResponse();
      }
    });
    const { controller, coordinator } = h.internals.conversation;
    const active = controller.active();
    h.setAgentSelection.mockClear();
    h.setConversationSelection.mockClear();
    const before = controller.selection(active.id);
    const running = coordinator.execute(active, "agent", "running");
    await vi.waitFor(() => expect(coordinator.running(active.id)).toBe(true));

    // A menu click that arrives after Send belongs to the running turn, not
    // to a new one: neither the controller nor storage may accept it.
    await h.select("claude", { model: "changed" });
    expect(controller.selection(active.id)).toEqual(before);
    expect(h.setAgentSelection).not.toHaveBeenCalled();
    expect(h.setConversationSelection).not.toHaveBeenCalled();

    await vi.waitFor(() => expect(h.application.executeConversation).toHaveBeenCalled());
    gates.shift()!();
    await running;
  });
});

describe("conversation composer selection", () => {
  it("drops skills and rules removed from their packs from the restored menu and the next turn", async () => {
    const h = await sidebarHarness();
    h.storage.resolve();
    await h.select("codex", { skills: ["demo", "demo-review"], rules: ["project:team/audit.md", "global:team/audit.md"] });
    const { controller, coordinator } = h.internals.conversation;
    h.application.skills.list = () => [{ id: "demo" }, { id: "demo-review", packId: "demo" }];
    h.application.rules = [{ id: "global:team/audit.md" }];

    await controller.postConversationState();
    const state = h.messages.at(-1);
    const expected = { skills: ["demo-review"], rules: ["global:team/audit.md"] };
    expect(state).toMatchObject({ type: "conversations", selection: expected });
    await coordinator.execute(controller.active(), "agent", "Review");
    expect(h.application.executeConversation).toHaveBeenCalledWith("agent", "Review",
      expect.objectContaining(expected), expect.anything());
  });

  it("clears uninstalled Skills from active and closed saved conversations while preserving other controls", async () => {
    const h = createConversationHarness({ layout: { openConversationIds: ["one"], activeConversationId: "one" } });
    await h.seed([conversation("one", [turn("t1")]), conversation("two", [turn("t2")])]);
    const one = { ...defaultSelection, profileId: "codex", model: "one-model", skills: ["review", "keep"] };
    const two = { ...defaultSelection, profileId: "claude", model: "two-model", rules: ["project:gone.md"], skills: ["review"] };
    h.controller.setSelection("one", one);
    await h.preferences.setConversationSelection("one", one);
    await h.preferences.setConversationSelection("two", two);
    await h.controller.reconcileInstalledResources(new Set(["keep"]), new Set());
    expect(h.controller.selection("one")).toEqual({ ...one, skills: ["keep"] });
    expect(h.preferences.conversationSelection("one")).toEqual({ ...one, skills: ["keep"] });
    expect(h.preferences.conversationSelection("two")).toEqual({ ...defaultSelection, profileId: "claude", model: "two-model" });
    h.dispose();
  });

  it.each([
    { removed: "skill packs", remainingRules: ["project:team/audit.md"] },
    { removed: "all skill and rule packs", remainingRules: [] }
  ])("updates active and saved selections when Resources removes $removed", async ({ remainingRules }) => {
    const h = await sidebarHarness();
    h.storage.resolve();
    await h.select("codex", { skills: ["demo"], rules: ["project:team/audit.md"] });
    const { skills, rules, ...controls } = h.selection();
    expect(skills).toEqual(["demo"]);
    expect(rules).toEqual(["project:team/audit.md"]);
    h.application.skills.list = () => [];
    h.application.rules = remainingRules.map((id) => ({ id }));

    await h.sidebar.resourcesChanged();

    const id = h.internals.conversation.controller.active().id;
    const expected = remainingRules.length ? { ...controls, rules: remainingRules } : controls;
    expect(h.internals.conversation.controller.selection(id)).toEqual(expected);
    expect(h.selection()).toEqual(expected);
    expect(h.states().at(-1)?.agentSelection).toEqual(expected);
    expect(h.setConversationSelection).toHaveBeenLastCalledWith(id, expected);
  });

  it("starts a new tab in Agent mode while keeping the provider and model it came from", async () => {
    const h = createConversationHarness();
    await h.controller.start();
    const first = h.controller.active();
    const selection = { ...defaultSelection, mode: "plan" as const, profileId: "claude", model: "sonnet" };
    h.controller.setSelection(first.id, selection);
    await h.controller.start();
    const second = h.controller.active();
    expect(h.controller.selection(second.id)).toMatchObject({ mode: "agent", profileId: "claude", model: "sonnet" });
    expect(h.preferences.conversationSelection(second.id)).toMatchObject({ mode: "agent", profileId: "claude", model: "sonnet" });
    h.dispose();
  });

  it("keeps each conversation's controls isolated when switching tabs", async () => {
    const h = createConversationHarness({ layout: { openConversationIds: ["one", "two"], activeConversationId: "one" } });
    await h.seed([conversation("one", [turn("t1")]), conversation("two", [turn("t2")])]);
    const one = { ...defaultSelection, profileId: "codex", model: "one-model" };
    const two = { ...defaultSelection, profileId: "deepseek-harness", model: "two-model" };
    h.controller.setSelection("one", one);
    h.controller.setSelection("two", two);
    await h.preferences.setConversationSelection("two", two);

    h.controller.activate(h.controller.session("two")!);
    await vi.waitFor(() => expect(h.messages.at(-1)).toMatchObject({ type: "activeConversation", activeId: "two", selection: two }));
    expect(h.controller.selection("one")).toEqual(one);
    expect(h.controller.selection("two")).toEqual(two);

    h.controller.activate(h.controller.session("one")!);
    await vi.waitFor(() => expect(h.messages.at(-1)).toMatchObject({ type: "activeConversation", activeId: "one", selection: one }));
    expect(h.controller.selection("two")).toEqual(two);
    h.dispose();
  });

  it("persists the accepted provider and model so a new controller restores it", async () => {
    const h = createConversationHarness();
    await h.controller.start();
    const id = h.controller.active().id;
    const next = { ...defaultSelection, profileId: "deepseek-harness", model: "harness-model", agentPreset: "standard" };
    h.controller.setSelection(id, next);
    await h.preferences.setConversationSelection(id, next);
    await h.history.addSuccess("hello", [], emptyResponse(), id, "agent", "turn");

    const reloaded = new ConversationController({
      history: h.history,
      preferences: h.preferences,
      publisher: { post: async () => undefined, postWhenReady: () => undefined },
      application: { currentSelection: () => (defaultSelection), setAgentSelection: vi.fn(), endAgentSession: vi.fn() },
      execution: { running: () => false, postActiveExecution: async () => undefined }
    });
    await reloaded.hydrate();
    expect(reloaded.active().id).toBe(id);
    expect(reloaded.selection(id)).toEqual(next);
    reloaded.dispose();
    h.dispose();
  });
});
