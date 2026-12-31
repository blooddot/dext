import { describe, expect, it, vi } from "vitest";
import type { AgentStreamEvent, AgentWakeReport, ExecutionMetadata, InputExecutionResponse } from "../src/shared/contracts/types.js";
import { conversation, createConversationHarness, defaultSelection } from "./conversationHarness.js";
import { compactionEvent } from "../src/features/agents/domain/contextCompaction.js";
import { CodexTurnUsage, codexConversationEvent } from "../src/features/agents/domain/codexConversationEvents.js";

function deferred() {
  const releases: Array<(response: InputExecutionResponse) => void> = [];
  const executeConversation = vi.fn(() => new Promise<InputExecutionResponse>((resolve) => { releases.push(resolve); }));
  return {
    executeConversation,
    release: (response: InputExecutionResponse = { kind: "workflow", executions: [] }) => releases.shift()?.(response)
  };
}

describe("TurnExecutionCoordinator", () => {
  it.each(["ask", "agent"] as const)("streams the marked Codex reply in %s and saves only progress in Thinking", async mode => {
    const h = createConversationHarness({
      executeConversation: async (_mode, _input, metadata) => {
        const send = (method: string, params: Record<string, unknown>) =>
          metadata.onAgentEvent!(codexConversationEvent(method, params)!);
        send("item/completed", { item: { type: "agentMessage", id: "progress", phase: "commentary", text: "Checking" } });
        const item = { type: "agentMessage", id: "reply", phase: "final_answer" };
        send("item/started", { item });
        send("item/agentMessage/delta", { itemId: "reply", delta: "Part" });
        h.events.flush();
        send("item/agentMessage/delta", { itemId: "reply", delta: " two" });
        h.events.flush();
        send("item/completed", { item: { ...item, text: "Part two" } });
        return { kind: "workflow", executions: [] };
      }
    });
    await h.seed([conversation("stream")]);

    await h.coordinator.execute(h.controller.active(), mode, "prompt");

    const frames = h.messages.filter(message => message.type === "agentEvent").map(message => message.event);
    expect(frames.filter(event => event.answerDisplay === "stream").map(event => [event.text, event.replace]))
      .toEqual([["Part", true], [" two", false], ["Part two", true]]);
    const types = h.messages.map(message => message.type);
    expect(types.lastIndexOf("agentEvent")).toBeLessThan(types.indexOf("execution"));
    expect((await h.history.sessions())[0]?.turns[0]?.process.map(event => event.text)).toEqual(["Checking"]);
  });

  it.each(["completed", "failed", "cancelled"] as const)("after compaction %s, only a completed boundary enables lookup on the next turn", async status => {
    const h = createConversationHarness({
      executeConversation: async (_mode, input, metadata) => {
        if (input === "plan") metadata.onAgentEvent?.(compactionEvent("compaction", status));
        return { kind: "workflow" as const, executions: [] };
      }
    });
    await h.seed([conversation("phases")]);
    await h.coordinator.execute(h.controller.active(), "agent", "plan");
    await h.coordinator.execute(h.controller.active(), "agent", "next phase");
    expect(h.executeConversation.mock.calls[0]?.[3].historyLookup).toBeUndefined();
    const lookup = h.executeConversation.mock.lastCall?.[3].historyLookup;
    if (status === "completed") {
      expect(lookup).toBeTypeOf("function");
      expect(await lookup!("search_history", { query: "plan" })).toContain("plan");
    } else expect(lookup).toBeUndefined();
  });

  it("streams compaction time and persists a delayed Codex usage pair without charging extra time", async () => {
    vi.useFakeTimers();
    try {
      const h = createConversationHarness({
        executeConversation: async (_mode, _input, metadata) => {
          const tokens = new CodexTurnUsage(metadata.onAgentEvent);
          const item = { type: "contextCompaction", id: "c" };
          const report = (totalTokens: number) => metadata.onAgentEvent!(codexConversationEvent("thread/tokenUsage/updated",
            { tokenUsage: { modelContextWindow: 1000, last: { totalTokens } } }, tokens)!);
          report(950);
          metadata.onAgentEvent!(codexConversationEvent("item/started", { item }, tokens)!);
          vi.advanceTimersByTime(1200);
          metadata.onAgentEvent!(codexConversationEvent("item/completed", { item }, tokens)!);
          vi.advanceTimersByTime(100);
          report(110);
          return { kind: "workflow" as const, executions: [] };
        }
      });
      await h.seed([conversation("measured")]);
      const startedAt = Date.now();
      await h.coordinator.execute(h.controller.active(), "agent", "inspect");

      expect(h.messages.find(message => message.type === "turnTiming")?.timing.compactions)
        .toEqual({ timed: 1, ms: 1000, completed: [] });
      const saved = (await h.history.sessions())[0]?.turns[0];
      expect(saved?.timing).toMatchObject({ startedAt, endedAt: startedAt + 1300, agentMs: 1300,
        compactions: { timed: 1, ms: 1200, completed: [{ before: 950, after: 110, window: 1000 }] } });
      expect(saved?.process.filter(event => event.phase === "compaction")).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });

  it("charges overlapping Code calls once and keeps tools with identical provider IDs separate", async () => {
    vi.useFakeTimers();
    const h = createConversationHarness({
      executeInput: async (_source, metadata) => {
        vi.advanceTimersByTime(20);
        metadata.onTurnPhase!("script");
        vi.advanceTimersByTime(30);
        const a = metadata.startCodeCall!(1);
        a.metadata.onTurnPhase("startup");
        vi.advanceTimersByTime(50);
        a.metadata.onTurnPhase("agent");
        vi.advanceTimersByTime(100);
        const b = metadata.startCodeCall!(2);
        b.metadata.onTurnPhase("startup");
        vi.advanceTimersByTime(100);
        b.metadata.onTurnPhase("agent");
        const tool: AgentStreamEvent = { phase: "tool", id: "1", toolKind: "command", text: "" };
        a.metadata.onAgentEvent(tool);
        b.metadata.onAgentEvent(tool);
        vi.advanceTimersByTime(100);
        a.metadata.onTurnWait("retry", "retry", true);
        vi.advanceTimersByTime(50);
        a.metadata.onTurnWait("retry", "retry", false);
        a.metadata.onAgentEvent({ ...tool, done: true });
        vi.advanceTimersByTime(50);
        b.metadata.onAgentEvent({ ...tool, done: true });
        a.metadata.onTurnPhase("result");
        vi.advanceTimersByTime(20);
        a.finish();
        a.metadata.onTurnPhase("startup");
        vi.advanceTimersByTime(500);
        b.metadata.onTurnPhase("result");
        vi.advanceTimersByTime(30);
        b.finish();
        vi.advanceTimersByTime(50);
        return { kind: "workflow", executions: [] };
      }
    });
    try {
      await h.seed([conversation("parallel")]);
      await h.coordinator.execute(h.controller.active(), "code", "invoke");
      expect(h.messages.find(message => message.type === "turnTiming")?.timing).toMatchObject({
        agentMs: 750, toolMs: 150, waitingMs: 50, localMs: 50, agentCalls: 2
      });
      expect((await h.history.sessions())[0]?.turns[0]?.timing).toMatchObject({
        agentMs: 770, agentCalls: 2, startupMs: 50, firstResponseMs: 300,
        toolMs: 150, tools: { peak: 2, groups: { command: { calls: 2, ms: 250 } } },
        waitingMs: 50, waits: { retry: 50 },
        localMs: 130, local: { initialization: 20, script: 80, result: 30 }
      });
    } finally {
      h.dispose();
      vi.useRealTimers();
    }
  });

  it("publishes one live snapshot per second and stops on a failed Code turn", async () => {
    vi.useFakeTimers();
    try {
      const h = createConversationHarness({
        executeInput: async (_source, metadata) => {
          const finish = metadata.startCodeTool!("mcp", "mcp.find");
          vi.advanceTimersByTime(1250);
          finish();
          throw new Error("MCP unavailable");
        }
      });
      await h.seed([conversation("live")]);
      const startedAt = Date.now();
      await h.coordinator.execute(h.controller.session("live")!, "code", "invoke");
      vi.advanceTimersByTime(2000);
      const snapshots = h.messages.filter(message => message.type === "turnTiming");
      expect(snapshots).toHaveLength(1);
      expect(snapshots[0]?.timing).not.toHaveProperty("endedAt");
      expect(snapshots[0]?.timing).toMatchObject({ toolMs: 1000, tools: { groups: { mcp: { calls: 1, ms: 1000 } } } });
      expect((await h.history.sessions())[0]?.turns[0]).toMatchObject({
        error: "MCP unavailable", timing: { startedAt, endedAt: startedAt + 1250,
          toolMs: 1250, tools: { slowest: [{ label: "mcp.find", ms: 1250 }] } }
      });
    } finally { vi.useRealTimers(); }
  });
  it.each(["ask", "agent"] as const)("marks only composer Ask as interactive when starting %s", async mode => {
    const seen: Readonly<ExecutionMetadata>[] = [];
    const h = createConversationHarness({ executeConversation: async (_mode, _source, metadata) => {
      seen.push(metadata);
      return { kind: "workflow", executions: [] };
    } });
    await h.seed([conversation("chat")]);
    await h.coordinator.execute(h.controller.session("chat")!, mode, "inspect");
    expect(seen).toHaveLength(1);
    expect(seen[0]?.interactiveAsk).toBe(mode === "ask" ? true : undefined);
  });

  it("runs one turn per conversation while another conversation runs concurrently", async () => {
    const execution = deferred();
    const h = createConversationHarness({ executeConversation: execution.executeConversation });
    await h.seed([conversation("a"), conversation("b")]);
    const a = h.controller.session("a")!;
    const b = h.controller.session("b")!;
    const first = h.coordinator.execute(a, "agent", "first");
    await vi.waitFor(() => expect(h.coordinator.running("a")).toBe(true));
    await expect(h.coordinator.execute(a, "agent", "second")).rejects.toThrow("current Dext turn");
    const other = h.coordinator.execute(b, "agent", "another");
    await vi.waitFor(() => expect(execution.executeConversation).toHaveBeenCalledTimes(2));
    execution.release();
    execution.release();
    await Promise.all([first, other]);
    expect(h.executeConversation).toHaveBeenCalledTimes(2);
    expect(h.coordinator.running("a")).toBe(false);
    expect(h.coordinator.running("b")).toBe(false);
    expect((await h.history.sessions(true)).find((session) => session.id === "a")?.turns[0]?.input).toBe("first");
    expect((await h.history.sessions(true)).find((session) => session.id === "b")?.turns[0]?.input).toBe("another");
  });

  it("keeps the composer selection captured when the turn starts", async () => {
    const execution = deferred();
    const h = createConversationHarness({ executeConversation: execution.executeConversation });
    await h.seed([conversation("a")]);
    h.controller.activate(h.controller.session("a")!);
    h.controller.setSelection("a", { ...defaultSelection, profileId: "codex", model: "first-model" });
    const turn = h.coordinator.execute(h.controller.session("a")!, "agent", "prompt");
    await vi.waitFor(() => expect(execution.executeConversation).toHaveBeenCalledOnce());
    expect(h.coordinator.running("a")).toBe(true);
    h.controller.setSelection("a", { ...defaultSelection, model: "changed-mid-turn" });
    expect(h.controller.selection("a")?.model).toBe("changed-mid-turn");
    execution.release();
    await turn;
    expect(h.controller.selection("a")?.model).toBe("changed-mid-turn");
    // The visible turn used the captured controls, not the late change.
    expect((await h.history.sessions())[0]?.turns[0]?.mode).toBe("agent");
  });

  it("snapshots the conversation's own Agent controls and provider session", async () => {
    const seen: Readonly<ExecutionMetadata>[] = [];
    const h = createConversationHarness({
      profiles: [{ id: "deepseek-harness", label: "Harness", provider: "deepseek-harness", command: "dsh", models: [] }],
      executeConversation: async (_mode, _source, metadata) => {
        seen.push(metadata);
        return { kind: "workflow", executions: [] };
      }
    });
    await h.seed([{ ...conversation("session"), providerSessions: { "deepseek-harness": "dsh1:stored" } }]);
    h.controller.activate(h.controller.session("session")!);
    h.controller.setSelection("session", {
      mode: "agent",
      permission: "full-access",
      profileId: "deepseek-harness",
      model: "harness-model",
      reasoningEffort: "high",
      speed: "fast",
      serviceTier: "priority"
    });
    await h.coordinator.execute(h.controller.session("session")!, "agent", "prompt");
    expect(seen[0]).toMatchObject({
      agent: "deepseek-harness",
      model: "harness-model",
      reasoningEffort: "high",
      speed: "fast",
      serviceTier: "priority",
      agentPermission: "full-access",
      conversationProviderSessionId: "dsh1:stored"
    });
  });

  it("sends the full Plan rules to the first Plan turn and the protocol only to a later one", async () => {
    const seen: Readonly<ExecutionMetadata>[] = [];
    const h = createConversationHarness({
      executeConversation: async (_mode, _source, metadata): Promise<InputExecutionResponse> => {
        seen.push(metadata);
        return { kind: "workflow", executions: [] };
      }
    });
    const planned = { id: "t1", createdAt: 1, input: "Plan it", process: [], output: "", mode: "plan" as const };
    await h.seed([conversation("fresh"), conversation("revising", [planned])]);

    await h.coordinator.execute(h.controller.session("fresh")!, "plan", "Plan it");
    await h.coordinator.execute(h.controller.session("revising")!, "plan", "Revise it");
    expect(seen[0]?.planRuleDelivered).toBeUndefined();
    expect(seen[1]?.planRuleDelivered).toBe(true);
  });

  it("records a provider run that starts after the turn settled as its own turn", async () => {
    let wake: ((report: AgentWakeReport) => void) | undefined;
    const h = createConversationHarness({
      executeConversation: async (_mode, _source, metadata): Promise<InputExecutionResponse> => {
        wake = metadata.onAgentWake;
        return { kind: "workflow", executions: [] };
      }
    });
    await h.seed([conversation("session")]);
    h.controller.activate(h.controller.session("session")!);
    await h.coordinator.execute(h.controller.session("session")!, "agent", "start the worker");
    expect(h.coordinator.running("session")).toBe(false);
    wake!({ state: "notice", text: "Background task completed: **worker**\n\nPreview of the child output." });
    wake!({ state: "event", event: { phase: "message", id: "wake:1", text: "analysing", replace: true } });
    expect(h.coordinator.running("session")).toBe(true);
    expect(h.messages.some((message) => message.type === "executing" && message.value)).toBe(true);
    wake!({ state: "end", text: "all twelve frames show the same bug" });
    await vi.waitFor(() => expect(h.coordinator.running("session")).toBe(false));
    const turns = (await h.history.sessions()).find((session) => session.id === "session")!.turns;
    expect(turns.map((turn) => turn.input)).toEqual(["start the worker", "Background task completed: **worker**"]);
    expect(turns[1]?.process.map((event) => event.text)).toEqual(["analysing"]);
    expect(turns[1]?.response?.executions[0]).toMatchObject({ result: { kind: "agent", text: "all twelve frames show the same bug" } });
  });

  it("stops a background wake turn and ends the provider session", async () => {
    let wake: ((report: AgentWakeReport) => void) | undefined;
    const h = createConversationHarness({
      executeConversation: async (_mode, _source, metadata): Promise<InputExecutionResponse> => {
        wake = metadata.onAgentWake;
        return { kind: "workflow", executions: [] };
      }
    });
    await h.seed([conversation("session")]);
    await h.coordinator.execute(h.controller.session("session")!, "agent", "start the worker");
    wake!({ state: "notice", text: "Background task completed: **worker**" });
    wake!({ state: "event", event: { phase: "message", id: "wake:1", text: "analysing" } });
    expect(h.coordinator.abort("session")).toBe(true);
    expect(h.endAgentSession).toHaveBeenCalledWith("session");
    await vi.waitFor(() => expect(h.coordinator.running("session")).toBe(false));
    const turns = (await h.history.sessions()).find((session) => session.id === "session")!.turns;
    expect(turns.map((turn) => turn.input)).toEqual(["start the worker", "Background task completed: **worker**"]);
    expect(turns[1]?.error).toBe("Execution was cancelled.");
    expect(turns[1]?.timing).toMatchObject({ startedAt: expect.any(Number), endedAt: expect.any(Number) });
    // A frame arriving after the stop must not start a third turn.
    wake!({ state: "end", text: "too late" });
    await vi.waitFor(() => expect(h.coordinator.running("session")).toBe(false));
    expect((await h.history.sessions()).find((session) => session.id === "session")!.turns).toHaveLength(2);
  });

  it("publishes a non-running tab summary when a turn finishes", async () => {
    const h = createConversationHarness();
    await h.seed([conversation("session")]);
    h.controller.activate(h.controller.session("session")!);
    await h.coordinator.execute(h.controller.session("session")!, "agent", "prompt");
    const last = [...h.messages].reverse().find((message) => message.type === "conversations");
    expect(last).toMatchObject({
      type: "conversations",
      sessions: [{ id: "session", running: false }]
    });
  });

  it("persists the completed provider boundary and uses it when a saved branch is restored", async () => {
    const h = createConversationHarness({
      profiles: [{ id: "codex", provider: "codex", command: "codex", label: "Codex", models: [] }],
      executeConversation: async (_mode, _input, metadata): Promise<InputExecutionResponse> => {
        metadata.onAgentSessionId?.("codex", "thread");
        metadata.onAgentTurnId?.("codex", "thread", "provider-turn");
        return { kind: "workflow", executions: [] };
      }
    });
    await h.seed([conversation("source")]);
    await h.coordinator.execute(h.controller.active(), "agent", "first");
    const source = (await h.history.session("source"))!;
    expect(source.turns[0]?.providerTurn).toEqual({ provider: "codex", sessionId: "thread", id: "provider-turn" });
    const branch = await h.history.fork(source.turns, source.providerSessions);
    await h.history.addSuccess("another backend", [], { kind: "workflow", executions: [] }, branch.id, "ask", "other");
    await h.controller.open((await h.history.session(branch.id))!);
    await h.coordinator.execute(h.controller.active(), "agent", "branch");
    expect(h.executeConversation.mock.lastCall?.[2]).toMatchObject({ conversationForkAt: "provider-turn", conversationForkFrom: "thread" });
  });

  it("stores non-overlapping wall time for parallel tools and the first answer", async () => {
    vi.useFakeTimers();
    try {
      const h = createConversationHarness({
        executeConversation: async (_mode, _source, metadata): Promise<InputExecutionResponse> => {
          vi.advanceTimersByTime(100);
          metadata.onAgentEvent?.({ phase: "message", text: "starting" });
          metadata.onAgentEvent?.({ phase: "tool", id: "a", text: "" });
          vi.advanceTimersByTime(40);
          metadata.onAgentEvent?.({ phase: "tool", id: "b", text: "" });
          vi.advanceTimersByTime(50);
          metadata.onAgentEvent?.({ phase: "tool", id: "a", text: "", done: true });
          vi.advanceTimersByTime(60);
          metadata.onAgentEvent?.({ phase: "tool", id: "b", text: "", done: true });
          vi.advanceTimersByTime(80);
          metadata.onAgentEvent?.({ phase: "message", text: "done" });
          return { kind: "workflow", executions: [] };
        }
      });
      await h.seed([conversation("session")]);
      await h.coordinator.execute(h.controller.session("session")!, "agent", "prompt");
      expect((await h.history.sessions())[0]?.turns[0]?.timing).toMatchObject({
        agentMs: 180, toolMs: 150, localMs: 0, waitingMs: 0, firstTextMs: 100, firstResponseMs: 100,
        tools: { peak: 2, groups: { step: { calls: 2, ms: 200 } }, slowest: [{ ms: 110 }, { ms: 90 }] }
      });
    } finally { vi.useRealTimers(); }
  });

  it("saves startup, retry, local preparation and response milestones without charging a wait to its tool", async () => {
    vi.useFakeTimers();
    try {
      const h = createConversationHarness({
        executeConversation: async (_mode, _source, metadata) => {
          metadata.onTurnPhase?.("skills");
          vi.advanceTimersByTime(10);
          metadata.onTurnPhase?.("startup");
          vi.advanceTimersByTime(40);
          metadata.onTurnPhase?.("agent");
          vi.advanceTimersByTime(100);
          metadata.onAgentEvent?.({ phase: "reasoning", text: "progress" });
          metadata.onAgentEvent?.({ phase: "tool", toolKind: "mcp", id: "t", title: "Lookup", text: "" });
          vi.advanceTimersByTime(20);
          metadata.onTurnWait?.("confirm", "approval", true);
          vi.advanceTimersByTime(200);
          metadata.onTurnWait?.("confirm", "approval", false);
          metadata.onAgentEvent?.({ phase: "tool", id: "t", text: "", done: true });
          metadata.onTurnWait?.("retry", "retry", true);
          vi.advanceTimersByTime(30);
          metadata.onTurnWait?.("retry", "retry", false);
          metadata.onAgentEvent?.({ phase: "message", id: "m", text: "answer" });
          vi.advanceTimersByTime(50);
          metadata.onAgentEvent?.({ phase: "message", id: "m", text: "answer", done: true, finalAnswer: true });
          return { kind: "workflow" as const, executions: [] };
        }
      });
      await h.seed([conversation("measured")]);
      await h.coordinator.execute(h.controller.session("measured")!, "agent", "inspect");
      expect((await h.history.sessions())[0]?.turns[0]?.timing).toMatchObject({
        agentMs: 190, toolMs: 20, waitingMs: 230, localMs: 10, local: { skills: 10 },
        startupMs: 40, rounds: 1, firstResponseMs: 150, firstTextMs: 400, finalAnswerMs: 50,
        waits: { approval: 200, retry: 30 },
        tools: { groups: { mcp: { calls: 1, ms: 20 } }, slowest: [{ label: "Lookup", ms: 20 }] }
      });
    } finally { vi.useRealTimers(); }
  });

  it("keeps the provider task list in an Agent turn", async () => {
    const h = createConversationHarness({
      executeConversation: async (_mode, _source, metadata): Promise<InputExecutionResponse> => {
        metadata.onAgentEvent?.({ phase: "todo", text: "", todos: [{ id: "1", text: "Build", status: "in_progress" }] });
        metadata.onAgentEvent?.({ phase: "message", id: "m", text: "done" });
        return { kind: "workflow", executions: [] };
      }
    });
    await h.seed([conversation("session")]);
    h.controller.activate(h.controller.session("session")!);
    await h.coordinator.execute(h.controller.session("session")!, "agent", "prompt");
    expect((await h.history.sessions())[0]?.turns[0]?.process.map((event) => event.phase)).toEqual(["todo", "message"]);
  });

  it("buffers a finished turn's events and never reuses them for the next turn", async () => {
    let events: AgentStreamEvent[][] = [];
    const h = createConversationHarness({
      executeConversation: async (_mode, _source, metadata): Promise<InputExecutionResponse> => {
        metadata.onAgentEvent?.({ phase: "message", id: "m", text: "first" });
        return { kind: "workflow", executions: [] };
      }
    });
    await h.seed([conversation("session")]);
    h.controller.activate(h.controller.session("session")!);
    await h.coordinator.execute(h.controller.session("session")!, "agent", "one");
    expect(h.coordinator.active("session")).toBeUndefined();
    await h.coordinator.execute(h.controller.session("session")!, "agent", "two");
    events = h.messages.filter((message) => message.type === "agentEvent").map((message) => [message.event]);
    expect(events.map(([event]) => event?.text)).toEqual(["first", "first"]);
    expect((await h.history.sessions())[0]?.turns[0]?.process.map((event) => event.text)).toEqual(["first"]);
    expect((await h.history.sessions())[0]?.turns[1]?.process.map((event) => event.text)).toEqual(["first"]);
  });

  it("clears the running state and stores the failure when execution throws", async () => {
    const h = createConversationHarness({
      executeConversation: async (_mode, _input, metadata): Promise<InputExecutionResponse> => {
        metadata.onAgentEvent?.({ phase: "message", id: "reply", finalAnswer: true, text: "Partial reply" });
        h.events.flush();
        throw new Error("provider failed");
      }
    });
    await h.seed([conversation("session")]);
    h.controller.activate(h.controller.session("session")!);
    await h.coordinator.execute(h.controller.session("session")!, "agent", "prompt");
    expect(h.coordinator.running("session")).toBe(false);
    const turn = (await h.history.sessions())[0]?.turns[0];
    expect(turn?.error).toBe("provider failed");
    expect(turn?.mode).toBe("agent");
    const frames = h.messages.filter(message => message.type === "agentEvent").map(message => message.event);
    expect(frames.map(event => event.answerDisplay)).toEqual(["stream", undefined]);
    expect(turn?.process).toEqual([expect.objectContaining({ id: "reply", text: "Partial reply", replace: true })]);
    expect(turn?.process[0]?.answerDisplay).toBeUndefined();
  });

  it("stops at the user's request without starting a continuation round", async () => {
    const h = createConversationHarness({
      executeConversation: async (_mode, _source, metadata): Promise<InputExecutionResponse> => {
        h.coordinator.abort(metadata.agentSessionId!);
        throw new Error("Stopped by user.");
      }
    });
    await h.seed([{ ...conversation("session"), planStatus: "active", activePlanPath: "p.plan.md" }]);
    h.controller.activate(h.controller.session("session")!);
    await h.coordinator.execute(h.controller.session("session")!, "plan", "## Tasks\n1. [ ] Work", {
      planPath: "p.plan.md",
      executePlan: true
    });
    expect(h.executeConversation).toHaveBeenCalledOnce();
    const turn = (await h.history.sessions())[0]?.turns[0];
    expect(turn?.planOutcome?.status).toBe("cancelled");
    expect(turn?.timing).toMatchObject({ startedAt: expect.any(Number), endedAt: expect.any(Number) });
    expect(h.controller.session("session")?.planStatus).toBe("active");
  });

  it("resolves a command once, executes the expanded task, and stores the raw source", async () => {
    const seen: Readonly<ExecutionMetadata>[] = [];
    const resolveSkillCommand = vi.fn(() => ({
      status: "ok" as const,
      command: {
        id: "demo-review",
        title: "Review",
        description: "Review the change",
        skillId: "demo-review",
        template: "Review $ARGUMENTS.",
        instruction: "Review src/a.ts.",
        arguments: "src/a.ts"
      }
    }));
    const h = createConversationHarness({
      resolveSkillCommand,
      profiles: [{ id: "codex", provider: "codex", label: "Codex", command: "codex", models: [] }],
      executeConversation: async (_mode, _source, metadata) => {
        seen.push(metadata);
        return { kind: "workflow", executions: [] };
      }
    });
    await h.seed([conversation("session")]);
    h.controller.activate(h.controller.session("session")!);
    h.controller.setSelection("session", { ...defaultSelection, rules: ["project:style.md"], skills: ["demo-review"] });
    await h.coordinator.execute(h.controller.session("session")!, "agent", "/demo-review src/a.ts");

    expect(resolveSkillCommand).toHaveBeenCalledOnce();
    expect(resolveSkillCommand).toHaveBeenCalledWith("demo-review", ["demo-review"], "src/a.ts", "codex");
    expect(h.executeConversation.mock.calls[0]?.[1]).toBe("src/a.ts");
    expect(seen[0]?.commandInstruction).toContain("Review src/a.ts.");
    expect(seen[0]?.commandSkillId).toBe("demo-review");
    expect(seen[0]?.rules).toEqual(["project:style.md"]);
    expect(seen[0]?.skills).toEqual(["demo-review"]);

    const turn = (await h.history.sessions())[0]!.turns[0]!;
    expect(turn.input).toBe("/demo-review src/a.ts");
    expect(turn.command).toEqual({ id: "demo-review", skillId: "demo-review" });
    expect(turn.rules).toEqual(["project:style.md"]);
    expect(turn.skills).toEqual(["demo-review"]);
  });

  it("keeps the command's Skill snapshot for Plan verification and drops the command next turn", async () => {
    const resolveSkillCommand = vi.fn((_id: string, _skills: readonly string[], args: string) => ({
      status: "ok" as const,
      command: { id: "review", title: "Review", description: "", skillId: "reviewer", template: "$ARGUMENTS",
        instruction: `Review ${args}`, arguments: args }
    }));
    let outputLanguage: "zh-CN" | "en" | undefined = "zh-CN";
    const h = createConversationHarness({ resolveSkillCommand, outputLanguage: () => outputLanguage, executeConversation: async (mode, _source, metadata) => {
      if (mode === "plan") {
        outputLanguage = "en";
        const report = h.executeConversation.mock.calls.length === 1
          ? { updates: [{ id: "plan-1", status: "completed" }] } : { verification: "passed" };
        metadata.planTodo?.(report);
      }
      return { kind: "workflow", executions: [] };
    } });
    const session = { ...conversation("session"), activePlanPath: "plan.md", planStatus: "active" as const };
    await h.seed([session]);
    const active = h.controller.active();
    h.controller.setSelection(active.id, { ...defaultSelection, skills: ["reviewer", "other"] });
    await h.coordinator.execute(active, "plan", "/review this change\n\n## Tasks\n1. [ ] Review code", { executePlan: true });
    expect(resolveSkillCommand).toHaveBeenCalledOnce();
    expect(h.executeConversation).toHaveBeenCalledTimes(2);
    const [first, second] = h.executeConversation.mock.calls;
    for (const round of [first, second]) {
      expect(round?.[2]).toMatchObject({ executePlan: true, commandSkillId: "reviewer", skills: ["reviewer", "other"] });
      expect(round?.[2].commandInstruction).toContain("Review this change");
      expect(round?.[3]).toEqual({ outputLanguage: "zh-CN" });
    }
    expect(second?.[1]).toContain("verification");
    expect((await h.history.session(active.id))?.turns[0]?.planOutcome).toMatchObject({ status: "completed", rounds: 2 });
    await h.coordinator.execute(active, "ask", "Another question");
    expect(h.executeConversation.mock.lastCall?.[3]).toEqual({ outputLanguage: "en", discussionPlan: "plan.md" });
    expect(h.executeConversation.mock.lastCall?.[2]).toMatchObject({ skills: ["reviewer", "other"] });
    expect(h.executeConversation.mock.lastCall?.[2].commandSkillId).toBeUndefined();
    expect(h.executeConversation.mock.lastCall?.[2].commandInstruction).toBeUndefined();
    expect(resolveSkillCommand).toHaveBeenCalledOnce();
    outputLanguage = undefined;
    await h.coordinator.execute(active, "ask", "With the display language unresolved");
    expect(h.executeConversation.mock.lastCall?.[3]).toEqual({ outputLanguage: null, discussionPlan: "plan.md" });
  });

  it("fails a command whose skill is not selected or that is unsupported", async () => {
    const inactive = createConversationHarness({
      resolveSkillCommand: () => ({
        status: "inactive",
        command: {
          id: "review", title: "Review", description: "", skillId: "review", syntax: "/review"
        }
      })
    });
    await inactive.seed([conversation("session")]);
    inactive.controller.activate(inactive.controller.session("session")!);
    await expect(inactive.coordinator.execute(inactive.controller.session("session")!, "agent", "/review"))
      .rejects.toThrow("requires the skill 'review'");
    expect(inactive.executeConversation).not.toHaveBeenCalled();

    const invalid = createConversationHarness({
      resolveSkillCommand: () => ({ status: "invalid", id: "run", reason: "shell execution is not supported" })
    });
    await invalid.seed([conversation("session")]);
    invalid.controller.activate(invalid.controller.session("session")!);
    await expect(invalid.coordinator.execute(invalid.controller.session("session")!, "agent", "/run"))
      .rejects.toThrow("/run cannot run: shell execution is not supported");
    expect(invalid.executeConversation).not.toHaveBeenCalled();
  });

  it("passes only the current selection after clearing Skills", async () => {
    const seen: Readonly<ExecutionMetadata>[] = [];
    const h = createConversationHarness({
      profiles: [{ id: "codex", provider: "codex", label: "Codex", command: "codex", models: [] }],
      executeConversation: async (_mode, _source, metadata) => {
        seen.push(metadata);
        return { kind: "workflow", executions: [] };
      }
    });
    await h.seed([conversation("session"), conversation("fresh")]);
    h.controller.activate(h.controller.session("session")!);
    h.controller.setSelection("session", { ...defaultSelection, skills: ["reviewer"] });
    await h.coordinator.execute(h.controller.session("session")!, "ask", "Review this");
    h.controller.setSelection("session", { ...defaultSelection, skills: [] });
    await h.coordinator.execute(h.controller.session("session")!, "ask", "Continue without it");
    await h.coordinator.execute(h.controller.session("session")!, "ask", "Still without it");
    h.controller.activate(h.controller.session("fresh")!);
    await h.coordinator.execute(h.controller.session("fresh")!, "ask", "Unrelated");

    expect(seen.map((turn) => turn.skills)).toEqual([["reviewer"], undefined, undefined, undefined]);
  });

  it("suppresses rules, skills and commands for Code and resource turns", async () => {
    const resolveSkillCommand = vi.fn();
    const executeInput = vi.fn(async (_source: string, _metadata: Readonly<ExecutionMetadata>): Promise<InputExecutionResponse> => {
      void _source; void _metadata;
      return { kind: "workflow", executions: [] };
    });
    const draftResource = vi.fn(async (_resource: unknown, _source: string, _metadata: Readonly<ExecutionMetadata>): Promise<{ draft: { name: string; content: string }; response: InputExecutionResponse }> => {
      void _resource; void _source; void _metadata;
      return {
        draft: { name: "draft", content: "" },
        response: { kind: "workflow", executions: [] }
      };
    });
    const h = createConversationHarness({ resolveSkillCommand, executeInput, draftResource });
    await h.seed([
      conversation("code", [{ id: "before", input: "earlier question", output: "earlier answer", createdAt: 1, process: [] }]),
      { ...conversation("resource"), resource: { type: "skill", scope: "project", draft: { name: "demo", content: "Initial draft" } } }
    ]);
    for (const id of ["code", "resource"]) {
      h.controller.activate(h.controller.session(id)!);
      h.controller.setSelection(id, { ...defaultSelection, rules: ["project:style.md"], skills: ["demo-review"] });
    }
    h.controller.activate(h.controller.session("code")!);
    await h.coordinator.execute(h.controller.session("code")!, "code", "/review src/a.ts");
    expect(executeInput.mock.calls[0]?.[0]).toBe("/review src/a.ts");
    expect(executeInput.mock.calls[0]?.[1].conversationContext).toBeUndefined();
    expect(executeInput.mock.calls[0]?.[1].rules).toBeUndefined();
    expect(executeInput.mock.calls[0]?.[1].skills).toBeUndefined();
    expect(executeInput.mock.calls[0]?.[1].commandInstruction).toBeUndefined();

    h.controller.activate(h.controller.session("resource")!);
    await h.coordinator.execute(h.controller.session("resource")!, "agent", "/review src/a.ts");
    expect(resolveSkillCommand).not.toHaveBeenCalled();
    expect(draftResource.mock.calls[0]?.[1]).toBe("/review src/a.ts");
    expect(draftResource.mock.calls[0]?.[2].rules).toBeUndefined();
    expect(draftResource.mock.calls[0]?.[2].skills).toBeUndefined();
    expect(draftResource.mock.calls[0]?.[2].commandInstruction).toBeUndefined();
    expect((await h.history.sessions()).find((session) => session.id === "resource")?.turns[0]?.mode).toBe("ask");
  });

  it("publishes an Agent result without registering pending review state", async () => {
    const h = createConversationHarness({
      executeConversation: async (): Promise<InputExecutionResponse> => ({
        kind: "workflow",
        executions: [{
          invocation: { kind: "invocation", method: "agent", arguments: [{ name: "apply", value: false }], source: "chat" },
          method: { id: "agent", title: "Agent", kind: "command", source: "builtin" }, durationMs: 1,
          result: {
            kind: "agent", text: "proposed",
            patch: { kind: "patch", title: "Change", changes: [{ uri: "file:///a.ts", before: "a", after: "b" }] }
          }
        }]
      })
    });
    await h.seed([conversation("session")]);
    h.controller.activate(h.controller.session("session")!);
    await h.coordinator.execute(h.controller.session("session")!, "agent", "edit");
    const turnId = (await h.history.sessions())[0]!.turns[0]!.id;
    expect(h).not.toHaveProperty("patches");
    expect(h.messages).toContainEqual(expect.objectContaining({ type: "execution", turnId }));
  });
});
