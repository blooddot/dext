import { DextRuntime } from "../src/features/dextApi/host/runtime.js";
import { MethodRegistry } from "../src/features/dextApi/domain/registry.js";
import { BUILTIN_METHODS } from "../src/features/dextApi/domain/builtins.js";
import { ContextResolver } from "../src/features/dextApi/host/contextResolver.js";
import { describe, expect, it } from "vitest";
import type { AgentStreamEvent, InputExecutionResponse } from "../src/shared/contracts/types.js";
import type { DextHistorySession } from "../src/features/conversations/contracts/history.js";
import { createConversationHarness } from "./conversationHarness.js";

describe("Plan execution task initialization", () => {
  it.each(["codex", "claude", "deepseek-harness", "pi"] as const)("publishes %s progress before the round returns and sends updated tasks for verification", async (provider) => {
    const profiles = [{ id: provider, provider, label: provider, command: provider, models: [] }];
    const selection = { profileId: provider };
    const registry = new MethodRegistry();
    registry.registerMany(BUILTIN_METHODS, "builtin");
    const runtime = new DextRuntime(registry, new ContextResolver({
      selection: async () => undefined, activeFile: async () => undefined,
      file: async () => undefined, symbol: async () => undefined, dir: async () => undefined
    }));
    runtime.setWorkspaceTrusted(true);
    runtime.setAgentProfiles(profiles);
    runtime.setAgentSelection(selection);
    const harness = createConversationHarness({
      profiles, selection,
      executeConversation: async (mode, source, metadata) => ({
        kind: "workflow", executions: [await runtime.executeConversation(mode, source, metadata)]
      })
    });
    await harness.controller.open({ id: "session", createdAt: 1, updatedAt: 1, turns: [], planStatus: "running", activePlanPath: "a.plan.md" });
    const session = harness.controller.session("session")!;
    session.planStatus = "running";
    const snapshots: string[][] = [];
    const prompts: string[] = [];
    runtime.setAgentRunner({
      run: async () => ({}),
      supportsConversationSchema: () => provider === "codex" || provider === "claude",
      runConversation: async ({ input, onEvent, outputSchema, planTodo }) => {
        prompts.push(input);
        const verifying = input.includes("FINAL VERIFICATION");
        if (!verifying) {
          if (provider === "pi") {
            planTodo?.({ updates: [{ id: "plan-1", status: "completed" }, { id: "plan-2", status: "in_progress" }] });
          } else {
            const marker = input.match(/<!-- dext-todo: .*? -->/)?.[0];
            if (!marker) throw new Error("Missing live progress instruction");
            onEvent?.({ phase: "message", id: "step", text: "Checked. " + marker, done: true });
          }
          snapshots.push(harness.coordinator.active("session")?.events[0]?.todos?.map(item => item.status) ?? []);
        }
        const report = { updates: [{ id: "plan-2", status: "completed" }], blocked: [], verification: verifying ? "passed" : "pending" };
        if (outputSchema) return JSON.stringify({ text: "Done.", ...report });
        if (provider === "deepseek-harness") return "Done. <!-- dext-todo: " + JSON.stringify(report) + " -->";
        planTodo?.(report);
        return "Done.";
      }
    });

    await harness.coordinator.execute(session, "plan", "## Tasks\n1. [ ] Inspect\n2. [ ] Verify", { planPath: "a.plan.md", executePlan: true });

    expect(snapshots).toEqual([["completed", "in_progress"]]);
    expect(prompts).toHaveLength(2);
    const steering = harness.executeConversation.mock.calls[0]?.[2].registerSteer;
    if (provider === "deepseek-harness") expect(steering).toBeUndefined();
    else expect(steering).toBeTypeOf("function");
    expect(prompts[1]).toContain("FINAL VERIFICATION");
    expect(prompts[1]).toContain('"id":"plan-2","text":"Verify","status":"completed"');
    expect(prompts[1]).toContain("Previous round summary:\nDone.");
    if (provider === "pi") expect(prompts[0]).toContain("Call dext_update_todos");
    else expect(session.turns[0]?.process.filter(event => event.phase === "message").map(event => event.text)).toContain("Checked. ");
    expect(session.turns[0]?.planOutcome?.status).toBe("completed");
    expect(session.planProgress?.todos.map(item => item.status)).toEqual(["completed", "completed"]);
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
});
