import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentStreamEvent, ExecutionMetadata, InputExecutionResponse } from "../src/shared/contracts/types.js";
import type { ConversationWebviewResponse } from "../src/features/conversations/contracts/protocol.js";
import type { WebviewResponse } from "../src/platform/webviewProtocol.js";
import { uiCallForm } from "../src/shared/ui/contracts/uiForm.js";
import { interactionUi } from "../src/shared/ui/api/interactionUi.js";

const host = vi.hoisted(() => ({ withProgress: vi.fn(), executeCommand: vi.fn() }));
vi.mock("vscode", () => ({
  ProgressLocation: { Notification: 15 },
  window: host,
  commands: host,
  extensions: { getExtension: () => undefined },
  workspace: { getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }) }
}));

import { DextSidebarProvider } from "../src/app/sidebarProvider.js";
import { DextHistoryStore } from "../src/features/conversations/host/historyStore.js";
import { MemoryHistoryBackend } from "./historyBackend.js";
import { DextConversationPreferences } from "../src/features/conversations/host/conversationPreferences.js";
import type { DextHistoryRecord } from "../src/features/conversations/contracts/history.js";
import { conversation, createConversationHarness, defaultSelection, HarnessState } from "./conversationHarness.js";

const waiting: AgentStreamEvent = {
  phase: "input", text: "", userInput: { id: "question", status: "waiting", blocking: false, questions: [] }
};

function turn(id: string): DextHistoryRecord {
  return { id, createdAt: 1, input: "hello", process: [], output: "ok" };
}

/** Start a turn that stays running until the test releases it. */
function gatedTurn(event?: AgentStreamEvent): {
  executeConversation: (mode: "agent" | "ask" | "plan", source: string, metadata: Readonly<ExecutionMetadata>) => Promise<InputExecutionResponse>;
  release: () => void;
  started: () => boolean;
} {
  const gates: Array<() => void> = [];
  return {
    executeConversation: async (_mode, _source, metadata) => {
      if (event) metadata.onAgentEvent?.(event);
      await new Promise<void>((resolve) => gates.push(resolve));
      return { kind: "workflow", executions: [] };
    },
    release: () => gates.shift()?.(),
    started: () => gates.length > 0
  };
}

function harness(options: { executeConversation?: (mode: "agent" | "ask" | "plan", source: string, metadata: Readonly<ExecutionMetadata>) => Promise<InputExecutionResponse> } = {}) {
  const h = createConversationHarness({
    layout: { openConversationIds: ["foreground", "background"], activeConversationId: "foreground" },
    ...(options.executeConversation ? { executeConversation: options.executeConversation } : {})
  });
  let choose!: (accepted: boolean) => void;
  h.notify.mockImplementation(() => new Promise<boolean>((resolve) => { choose = resolve; }));
  return {
    h,
    seed: () => h.seed([conversation("foreground", [turn("f")]), conversation("background", [turn("b")])]),
    choose: (accepted: boolean) => choose(accepted)
  };
}

/** Exercise the notification link and the focus hand-off through the sidebar. */
async function sidebarHarness(visible: boolean) {
  const state = new HarnessState();
  const history = new DextHistoryStore(new MemoryHistoryBackend());
  const preferences = new DextConversationPreferences(state as never);
  for (const id of ["foreground", "background"]) {
    await history.addSuccess("hello", [], { kind: "workflow", executions: [] }, id, "agent", `turn-${id}`);
  }
  // Both are open tabs: a background turn belongs to a conversation this
  // window has loaded, it is only not the one on screen.
  await preferences.setConversationLayout({
    openConversationIds: ["foreground", "background"],
    activeConversationId: "foreground"
  });
  const gates: Array<() => void> = [];
  const executeConversation = vi.fn(async (_mode: string, _source: string, metadata: ExecutionMetadata): Promise<InputExecutionResponse> => {
    metadata.onAgentEvent?.(waiting);
    await new Promise<void>((resolve) => gates.push(resolve));
    return { kind: "workflow", executions: [] };
  });
  const application = {
    state: () => ({ agentSelection: { ...defaultSelection }, agentProfiles: [] }),
    setAgentSelection: vi.fn(),
    endAgentSession: vi.fn(),
    agentProfiles: () => [],
    outputLanguage: () => undefined,
    executeConversation,
    executeInput: vi.fn(),
    draftResource: vi.fn(),
    applyMethod: vi.fn(),
    isTrustedLocalWorkspace: () => true,
    planUri: () => undefined,
    storage: { globalStorageUri: { fsPath: "/global-storage" } }
  };
  const messages: WebviewResponse[] = [];
  const sidebar = new DextSidebarProvider({} as never, application as never, history, preferences);
  const internals = sidebar as unknown as {
    receive(raw: unknown): Promise<void>;
    inputNotices: { refresh(): void };
    view: { visible: boolean; webview: { postMessage(message: WebviewResponse): Promise<boolean> } };
    messageQueue: { markReady(): void };
    conversation: {
      controller: { hydrate(): Promise<void>; loadOpenSession(id: string): Promise<unknown>; activate(session: unknown): void; session(id: string): unknown };
      coordinator: { execute(session: unknown, mode: "agent", source: string): Promise<void>; running(id: string): boolean; turnOf(id: string): string | undefined };
    };
  };
  internals.view = {
    visible,
    webview: { postMessage: async (message) => { messages.push(message); return true; } }
  };
  internals.messageQueue.markReady();
  await internals.conversation.controller.hydrate();
  await internals.conversation.controller.loadOpenSession("background");
  await internals.conversation.controller.loadOpenSession("foreground");
  internals.conversation.controller.activate(internals.conversation.controller.session("foreground"));
  let cancel!: () => void;
  const closed = vi.fn();
  host.withProgress.mockImplementation((_options, task: (progress: unknown, token: unknown) => Promise<void>) => task({}, {
    onCancellationRequested: (listener: () => void) => { cancel = listener; return { dispose: closed }; }
  }));
  const ids = () => messages.filter((message) => message.type === "inputNotifications").at(-1)?.ids ?? [];
  const workbenchLink = () => {
    const { title } = host.withProgress.mock.calls[0]![0] as { title: string };
    const uri = new URL(title.match(/\[View question\]\((command:[^)]+)\)/)![1]!);
    expect(uri.pathname).toBe(DextSidebarProvider.openInputNotificationCommand);
    return (JSON.parse(decodeURIComponent(uri.search.slice(1))) as [string])[0];
  };
  return {
    internals, messages, executeConversation, ids, closed, workbenchLink,
    sidebarAction: (id: string, open: boolean) => internals.receive({ type: "inputNotificationAction", id, open }),
    workbenchAction: () => sidebar.acceptInputNotification(workbenchLink()),
    cancel: () => cancel(),
    dispose: () => sidebar.dispose(),
    release: () => gates.shift()?.()
  };
}

describe("sidebar input notifications", () => {
  beforeEach(() => vi.resetAllMocks());

  it.each([true, false])("keeps just the agent reminder when a silent panel updates (sidebar visible: %s)", async visible => {
    const h = await sidebarHarness(visible);
    const background = h.internals.conversation.controller.session("background");
    const execution = h.internals.conversation.coordinator.execute(background, "agent", "question");
    try {
      await vi.waitFor(() => expect(h.executeConversation).toHaveBeenCalledOnce());
      const ui = interactionUi(h.executeConversation.mock.calls[0]![2].ui!);
      const panel = ui.open({ type: "Form", title: "Run", notify: false, footer: [],
        children: [ui.Text({ id: "task", text: "Start" })] }, { onEvent() {} });
      panel.updateComponent("task", { text: "Next" });
      h.internals.inputNotices.refresh();

      expect(h.ids()).toHaveLength(visible ? 1 : 0);
      expect(host.withProgress).toHaveBeenCalledTimes(visible ? 0 : 1);
      panel.close();
      await panel.closed;
    } finally {
      h.release();
      await execution;
      h.dispose();
    }
  });

  it("notifies for a background question, opens it only on user action, and hands focus to that conversation", async () => {
    const gate = gatedTurn(waiting);
    const { h, seed, choose } = harness({ executeConversation: gate.executeConversation });
    await seed();
    const background = h.controller.session("background")!;

    const execution = h.coordinator.execute(background, "agent", "background question");
    await vi.waitFor(() => expect(h.coordinator.running("background")).toBe(true));
    await vi.waitFor(() => expect(h.notify).toHaveBeenCalledOnce());
    const turnId = h.coordinator.turnOf("background")!;
    const target = { sessionId: "background", turnId, requestId: "question", kind: "agent" as const };

    // A background conversation keeps its events in the execution snapshot;
    // only the active tab may receive agent event batches.
    expect(h.open).not.toHaveBeenCalled();
    expect(h.messages.some((message) => (message.type === "agentEvent" || message.type === "agentEvents") && message.sessionId === "background")).toBe(false);
    expect(h.interactions.isWaiting(target)).toBe(true);

    choose(true);
    await vi.waitFor(() => expect(h.open).toHaveBeenCalledWith(target));

    // The sidebar records the target, then activates the conversation. Focus
    // is handed off only once that conversation is the visible one, and only
    // while the question is still waiting.
    h.interactions.requestFocus(target);
    expect(h.interactions.pendingFocus("background", turnId)).toBeUndefined();
    h.controller.activate(background);
    expect(h.interactions.pendingFocus("background", turnId)).toEqual(target);
    expect(h.interactions.pendingFocus("background", turnId)).toBeUndefined();

    await vi.waitFor(() => expect(gate.started()).toBe(true));
    gate.release();
    await execution;
    expect(h.interactions.isWaiting(target)).toBe(false);
    h.dispose();
  });

  it("does not notify twice for one UI form and ignores an answered one", async () => {
    const gate = gatedTurn();
    const { h, seed, choose } = harness({ executeConversation: gate.executeConversation });
    await seed();
    const execution = h.coordinator.execute(h.controller.session("background")!, "agent", "ui question");
    await vi.waitFor(() => expect(h.coordinator.running("background")).toBe(true));
    const turnId = h.coordinator.turnOf("background")!;
    const uiInteraction = {
      sessionId: "background", turnId, requestId: "form", status: "waiting" as const,
      form: uiCallForm("confirm", { message: "Choice", presentation: "inline" })
    };
    const target = { sessionId: "background", turnId, requestId: "form", kind: "ui" as const };

    h.interactions.observeEvent("background", { phase: "input", text: "", uiInteraction });
    h.interactions.observeEvent("background", { phase: "input", text: "", uiInteraction });
    expect(h.notify).toHaveBeenCalledOnce();
    h.interactions.observeEvent("background", { phase: "input", text: "", uiInteraction: { ...uiInteraction, status: "closed" } });
    expect(h.interactions.isWaiting(target)).toBe(false);

    choose(true);
    await Promise.resolve();
    expect(h.open).not.toHaveBeenCalled();

    await vi.waitFor(() => expect(gate.started()).toBe(true));
    gate.release();
    await execution;
    h.dispose();
  });

  it("does not navigate if the turn ends while the notification is being accepted", async () => {
    const gate = gatedTurn(waiting);
    const { h, seed, choose } = harness({ executeConversation: gate.executeConversation });
    await seed();
    const execution = h.coordinator.execute(h.controller.session("background")!, "agent", "background question");
    await vi.waitFor(() => expect(h.notify).toHaveBeenCalledOnce());
    const turnId = h.coordinator.turnOf("background")!;
    const target = { sessionId: "background", turnId, requestId: "question", kind: "agent" as const };

    // The turn finishing clears its pending questions before a delayed toast
    // action can restore it.
    await vi.waitFor(() => expect(gate.started()).toBe(true));
    gate.release();
    await execution;
    expect(h.coordinator.running("background")).toBe(false);
    expect(h.interactions.isWaiting(target)).toBe(false);

    choose(true);
    await Promise.resolve();
    expect(h.open).not.toHaveBeenCalled();
    h.dispose();
  });

  it.each([false, true])("opens the notification link without asking the host to reveal Dext (visible: %s)", async (visible) => {
    const h = await sidebarHarness(visible);
    const background = h.internals.conversation.controller.session("background");
    const execution = h.internals.conversation.coordinator.execute(background, "agent", "background question");
    await vi.waitFor(() => expect(h.internals.conversation.coordinator.running("background")).toBe(true));
    await vi.waitFor(() => expect(visible ? h.ids().length : host.withProgress.mock.calls.length).toBe(1));
    const turnId = h.internals.conversation.coordinator.turnOf("background")!;

    if (visible) {
      expect(host.withProgress).not.toHaveBeenCalled();
      await h.sidebarAction(h.ids()[0]!, true);
      expect(h.ids()).toEqual([]);
    } else {
      h.workbenchAction();
      await vi.waitFor(() => expect(h.closed).toHaveBeenCalledOnce());
    }
    await vi.waitFor(() => expect(h.messages.some((message): message is ConversationWebviewResponse & { type: "focusAgentInput" } =>
      message.type === "focusAgentInput" && message.sessionId === "background"
      && message.turnId === turnId && message.requestId === "question" && message.kind === "agent"
    )).toBe(true));

    // Revealing a view rewrites the reader's layout (a maximized Secondary Side
    // Bar loses its width, which reads as leaving full screen), so the toast
    // never focuses Dext. Coordinator notifier calls also use executeCommand for
    // context keys, so look for the reveal itself.
    const focused = host.executeCommand.mock.calls.some(([command]) => command === "dext.sidebar.focus");
    expect(focused).toBe(false);
    expect(h.messages.some((message) => message.type === "activeConversation" && message.activeId === "background")).toBe(true);
    // The buffered events are restored before the focus hand-off, so the
    // revealed question is on screen when the Webview tries to focus it.
    const history = h.messages.findIndex((message) => message.type === "outputSession" && message.session.id === "background"
      && message.liveTurnId === turnId);
    const executing = h.messages.findIndex((message, index) => index > history && message.type === "executing"
      && message.turnId === turnId && message.value);
    const restored = h.messages.findIndex((message) => message.type === "agentEvents" && message.sessionId === "background");
    const focus = h.messages.findIndex((message) => message.type === "focusAgentInput" && message.sessionId === "background");
    expect(history).toBeGreaterThanOrEqual(0);
    expect(executing).toBeGreaterThan(history);
    expect(restored).toBeGreaterThan(executing);
    expect(focus).toBeGreaterThan(restored);

    await vi.waitFor(() => expect(h.executeConversation).toHaveBeenCalled());
    h.release();
    await execution;
    h.dispose();
  });

  it("moves a hidden question into the visible sidebar and dismisses it without navigating", async () => {
    const h = await sidebarHarness(false);
    const background = h.internals.conversation.controller.session("background");
    const execution = h.internals.conversation.coordinator.execute(background, "agent", "background question");
    await vi.waitFor(() => expect(host.withProgress).toHaveBeenCalledOnce());
    const id = h.workbenchLink();
    h.internals.view.visible = true;
    h.internals.inputNotices.refresh();
    expect(h.ids()).toEqual([id]);
    await vi.waitFor(() => expect(h.closed).toHaveBeenCalledOnce());

    await h.sidebarAction(id, false);
    expect(h.ids()).toEqual([]);
    h.workbenchAction();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(h.messages.some((message) => message.type === "activeConversation" && message.activeId === "background")).toBe(false);

    h.release();
    await execution;
    h.dispose();
  });

  it("closes a visible notice when its turn ends", async () => {
    const h = await sidebarHarness(true);
    const execution = h.internals.conversation.coordinator.execute(h.internals.conversation.controller.session("background"), "agent", "question");
    await vi.waitFor(() => expect(h.ids()).toHaveLength(1));
    h.release();
    await execution;
    expect(h.ids()).toEqual([]);
    h.dispose();
  });

  it("cancels a hidden sidebar's workbench reminder without opening the question", async () => {
    const h = await sidebarHarness(false);
    const execution = h.internals.conversation.coordinator.execute(h.internals.conversation.controller.session("background"), "agent", "question");
    await vi.waitFor(() => expect(host.withProgress).toHaveBeenCalledOnce());
    h.cancel();
    await vi.waitFor(() => expect(h.closed).toHaveBeenCalledOnce());
    h.workbenchAction();
    h.release();
    await execution;
    expect(h.messages.some((message) => message.type === "focusAgentInput")).toBe(false);
    h.dispose();
  });
});
