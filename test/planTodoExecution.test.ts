import { describe, expect, it } from "vitest";
import type { AgentStreamEvent, InputExecutionResponse } from "../src/shared/contracts/types.js";
import type { DextHistorySession } from "../src/features/conversations/contracts/history.js";
import { createConversationHarness } from "./conversationHarness.js";

describe("Plan execution task initialization", () => {
  it.each(["codex", "claude", "deepseek-harness"] as const)("publishes %s progress from the instructed comment before the round returns", async (provider) => {
    const harness = createConversationHarness({
      profiles: [{ id: provider, provider, label: provider, command: provider, models: [] }],
      selection: { profileId: provider }
    });
    await harness.controller.open({ id: "session", createdAt: 1, updatedAt: 1, turns: [], planStatus: "running", activePlanPath: "a.plan.md" });
    const session = harness.controller.session("session")!;
    session.planStatus = "running";
    const snapshots: string[][] = [];
    harness.executeConversation.mockImplementation(async (_mode, source, metadata) => {
      const marker = source.match(/<!-- dext-todo: .*? -->/)?.[0];
      if (!marker) throw new Error("Missing live progress instruction");
      const verifying = source.includes("FINAL VERIFICATION");
      if (!verifying) {
        metadata.onAgentEvent?.({ phase: "message", id: "step", text: "Checked. " + marker, done: true });
        snapshots.push(harness.coordinator.active("session")?.events[0]?.todos?.map(item => item.status) ?? []);
      }
      const report = verifying ? { verification: "passed" } : { updates: [{ id: "plan-2", status: "completed" }] };
      if (provider === "deepseek-harness") {
        metadata.onAgentEvent?.({ phase: "message", id: "report", text: `<!-- dext-todo: ${JSON.stringify(report)} -->` });
      } else metadata.planTodo?.(report);
      return { kind: "workflow", executions: [] };
    });

    await harness.coordinator.execute(session, "plan", "## Tasks\n1. [ ] Inspect\n2. [ ] Verify", { planPath: "a.plan.md", executePlan: true });

    expect(snapshots).toEqual([["completed", "in_progress"]]);
    expect(session.turns[0]?.planOutcome?.status).toBe("completed");
    expect(session.turns[0]?.process.filter(event => event.phase === "message").map(event => event.text)).toContain("Checked. ");
  });

  it("publishes task rows before calling the agent and saves explicit progress without protocol comments", async () => {
    const source = "# Old plan\n## Tasks\n1. [ ] Inspect\n2. [ ] Verify";
    const initial: DextHistorySession = {
      id: "session", createdAt: 1, updatedAt: 1, turns: [], planStatus: "running", activePlanPath: "old.plan.md"
    };
    const response: InputExecutionResponse = { kind: "workflow", executions: [{
      invocation: { kind: "invocation", method: "plan", arguments: [], source: "chat" },
      method: { id: "plan", title: "Plan", kind: "command", source: "builtin" }, durationMs: 1,
      result: {
        kind: "plan",
        executePlan: true,
        planPath: "old.plan.md",
        text: 'Checked. <!-- dext-todo: {"updates":[{"id":"plan-1","status":"completed"}]} -->'
      }
    }] };
    const harness = createConversationHarness();
    // The session is not stored yet: hydrate a conversation opened from history,
    // then let the plan execution itself write the first turn.
    await harness.controller.open(initial);
    const session = harness.controller.session("session");
    if (!session) throw new Error("The plan conversation was not opened.");
    session.planStatus = "running";

    const execute = harness.executeConversation;
    execute.mockImplementation(async (_mode, _source, metadata) => {
      const roundResponse = structuredClone(response);
      // The task rows must already be in the turn's published event log when
      // the agent is called, not reconstructed after the answer arrives.
      const published = harness.coordinator.active("session")?.events ?? [];
      expect(published[0]?.todos?.map((item) => item.text)).toEqual(["Inspect", "Verify"]);
      // The event log keeps the current task snapshot across rounds. Initial
      // tasks must be pending; later rounds retain the reported completion.
      expect(published[0]?.todos?.map((item) => item.status)).toEqual(
        execute.mock.calls.length === 1 ? ["pending", "pending"] : ["completed", "pending"]
      );
      metadata.onAgentEvent?.({ phase: "message", text: '<!-- dext-todo: {"updates":[{"id":"plan-1","status":"in_progress"}]} -->' });
      metadata.onAgentEvent?.({
        phase: "message",
        id: "last",
        text: (roundResponse.executions[0]!.result as { text: string }).text
      });
      return roundResponse;
    });

    await harness.coordinator.execute(session, "plan", source, { planPath: "old.plan.md", executePlan: true });

    expect(execute).toHaveBeenCalledTimes(4);
    expect(execute.mock.calls[1]?.[1]).toContain("Continue the remaining actionable tasks");

    expect(session.turns).toHaveLength(1);
    const turn = session.turns[0]!;
    expect(turn.input).toBe(source);
    expect(turn.mode).toBe("plan");
    expect(turn.planPath).toBe("old.plan.md");
    expect(turn.executePlan).toBe(true);
    expect(turn.planOutcome).toMatchObject({ status: "incomplete", rounds: 4 });
    expect((await harness.history.sessions())[0]?.turns[0]?.planOutcome).toMatchObject({ status: "incomplete", rounds: 4 });

    const todos = turn.process.filter((event) => event.phase === "todo").at(-1)?.todos;
    expect(todos?.map((item) => item.status)).toEqual(["completed", "pending"]);
    expect(session.planProgress?.path).toBe("old.plan.md");
    expect(session.planProgress?.todos.map((item) => item.status)).toEqual(["completed", "pending"]);
    expect((await harness.history.sessions())[0]?.planProgress?.todos.map((item) => item.status)).toEqual(["completed", "pending"]);

    const agentEvents = harness.messages.flatMap((message): AgentStreamEvent[] =>
      message.type === "agentEvent" ? [message.event] : []);
    expect(agentEvents.filter((event) => event.phase === "todo")[0]?.todos?.map((item) => item.text))
      .toEqual(["Inspect", "Verify"]);
    expect(agentEvents.filter((event) => event.phase === "message").every((event) => !event.text.includes("dext-todo")))
      .toBe(true);
    expect((turn.response!.executions[0]!.result as { text: string }).text).toContain("Dext plan execution: incomplete");
    expect(session.planStatus).toBe("active");
    expect(session.activePlanPath).toBe("old.plan.md");
  });
  it("takes the same task report from the provider's update tool, without a protocol comment", async () => {
    const harness = createConversationHarness({
      profiles: [{ id: "pi", provider: "pi", label: "Pi", command: "pi", models: [] }],
      selection: { profileId: "pi" }
    });
    await harness.controller.open({ id: "session", createdAt: 1, updatedAt: 1, turns: [], planStatus: "running", activePlanPath: "a.plan.md" });
    const session = harness.controller.session("session")!;
    session.planStatus = "running";
    let round = 0;
    harness.executeConversation.mockImplementation(async (_mode, _source, metadata) => {
      metadata.planTodo?.(round++ === 0
        ? { updates: [{ id: "plan-1", status: "completed" }, { id: "plan-2", status: "completed" }] }
        : { verification: "passed" });
      return { kind: "workflow", executions: [{
        invocation: { kind: "invocation", method: "plan", arguments: [], source: "chat" },
        method: { id: "plan", title: "Plan", kind: "command", source: "builtin" }, durationMs: 1,
        result: { kind: "plan", text: "Done." }
      }] };
    });

    await harness.coordinator.execute(session, "plan", "## Tasks\n1. [ ] Inspect\n2. [ ] Verify", { planPath: "a.plan.md", executePlan: true });

    expect(harness.executeConversation).toHaveBeenCalledTimes(2);
    expect(harness.executeConversation.mock.calls[0]?.[1]).toContain("dext_update_todos");
    expect(session.turns[0]?.planOutcome?.status).toBe("completed");
    expect(session.planProgress?.todos.map((item) => item.status)).toEqual(["completed", "completed"]);
  });
});
