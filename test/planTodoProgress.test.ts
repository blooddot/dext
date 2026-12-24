import { commentReporting, schemaReporting, toolReporting, stripPlanTodoProgress } from "../src/features/agents/domain/planReporting.js";
import { describe, expect, it } from "vitest";
import { planAcceptanceItems, planTodoItems, PlanTodoProgress } from "../src/features/conversations/domain/planTodoProgress.js";
import { latestAgentTodos } from "../src/features/conversations/presentation/agentTodoPresentation.js";
import type { AgentStreamEvent } from "../src/shared/contracts/types.js";

const document = "# Existing plan\n\n## Tasks\n\n1. [ ] Inspect implementation\n2. [x] Confirm dependencies\n3. [ ] Run tests\n\n## Verification\n- [ ] npm run check";
const marker = (id: string, status: string) => `<!-- dext-todo: ${JSON.stringify({ updates: [{ id, status }] })} -->`;

describe("plan task progress without native task tools", () => {
  it("initializes an old plan's task list before receiving any agent events", () => {
    const items = planTodoItems(document);
    expect(items).toEqual([
      { id: "plan-1", text: "Inspect implementation", status: "pending" },
      { id: "plan-2", text: "Confirm dependencies", status: "completed" },
      { id: "plan-3", text: "Run tests", status: "pending" }
    ]);
    expect(new PlanTodoProgress(items).initial().todos).toEqual(items);
    expect(commentReporting.instruction(items)).toContain('"id":"plan-1"');
    expect(commentReporting.instruction(items)).toContain("<!-- dext-todo:");
    expect(toolReporting.instruction(items)).toContain("Call dext_update_todos");
  });

  it("uses only remaining task IDs in the live example and keeps the schema for final statuses", () => {
    const instruction = schemaReporting.instruction(planTodoItems("## Tasks\n- [x] Done\n- [ ] Check"));
    expect(instruction).toContain('<!-- dext-todo: {"updates":[{"id":"plan-2","status":"completed"}]} -->');
    expect(instruction).toContain("Return all final statuses in updates");
  });

  it.each(["broken", '{"text":"ok","updates":[],"verification":"passed","blocked":"invalid"}'])("rejects malformed final reports before publishing progress: %s", text => {
    const reports: unknown[] = [];
    expect(() => schemaReporting.final!.read(text, value => reports.push(value))).toThrow("invalid Plan report");
    expect(reports).toEqual([]);
  });

  it("only accepts explicitly identified native tasks and preserves verification as a separate step", () => {
    const progress = new PlanTodoProgress([{ id: "plan-1", text: "Check", status: "pending" }]);
    const event = { phase: "todo" as const, text: "", todos: [{ id: "codex-0", text: "Check", status: "completed" as const }] };
    expect(progress.consume(event)).toEqual([]);
    event.todos[0]!.text = "[plan-1] Check";
    expect(progress.consume(event)[0]?.todos?.[0]?.status).toBe("completed");
    progress.report({ verification: "passed" });
    expect(progress.verified).toBe(false);
    progress.beginRound(true);
    progress.report({ verification: "passed" });
    expect(progress.verified).toBe(true);
  });

  it("ignores code examples and non-task sections and supports Chinese headings", () => {
    expect(planTodoItems("## 任务列表\n```md\n1. [ ] Example\n```\n- [ ] Implement\n## Risks\n- Do not count"))
      .toEqual([{ id: "plan-1", text: "Implement", status: "pending" }]);
    expect(planTodoItems("## Goal\n- [ ] A goal\n## Tasks\n1. Implement\n2. Verify").map((item) => item.text))
      .toEqual(["Implement", "Verify"]);
    expect(planTodoItems("No task section")).toEqual([]);
  });

  it("labels phase tasks with their heading and ignores Mermaid diagrams", () => {
    const plan = [
      "## Tasks",
      "",
      "### Phase 1",
      "",
      "```mermaid",
      "flowchart TD",
      '  A["Inspect"] --> B["Apply"]',
      "1. [ ] Phantom task inside a diagram",
      "```",
      "",
      "1. [ ] Inspect implementation",
      "2. [ ] Run targeted tests",
      "",
      "### Phase 2",
      "",
      "```mermaid",
      '  C["Verify"] --> D["Report"]',
      "```",
      "",
      "### Phase 3",
      "",
      "1. [x] Confirm dependencies"
    ].join("\n");
    expect(planTodoItems(plan)).toEqual([
      { id: "plan-1", text: "Inspect implementation", status: "pending", group: "Phase 1" },
      { id: "plan-2", text: "Run targeted tests", status: "pending", group: "Phase 1" },
      { id: "plan-3", text: "Confirm dependencies", status: "completed", group: "Phase 3" }
    ]);
  });

  it("keeps the development list free of a fenced acceptance section", () => {
    const mixed = [
      "## Tasks",
      "1. [ ] Implement the parser",
      "2. [ ] Run the checks",
      "",
      "## Acceptance",
      "",
      "```md",
      "- [ ] Example the reader copies",
      "```",
      "",
      "- [ ] Open the panel and see the group"
    ].join("\n");
    expect(planTodoItems(mixed)).toEqual([
      { id: "plan-1", text: "Implement the parser", status: "pending" },
      { id: "plan-2", text: "Run the checks", status: "pending" }
    ]);
    // The same document feeds both parsers, and neither sees the other's items.
    expect(planAcceptanceItems(mixed).map((item) => item.text)).toEqual(["Open the panel and see the group"]);
  });

  it("updates explicit status from arbitrarily fragmented progress comments while keeping them out of Process", () => {
    const tracker = new PlanTodoProgress(planTodoItems(document));
    const text = `Inspecting.\n${marker("plan-1", "in_progress")}\nReading files.`;
    const output: AgentStreamEvent[] = [];
    for (const char of text) output.push(...tracker.consume({ id: "message", phase: "message", text: char }));
    expect(latestAgentTodos(output)[0]?.status).toBe("in_progress");
    const messages = output.filter((event) => event.phase === "message");
    expect(messages.at(-1)?.text).toBe("Inspecting.\n\nReading files.");
    expect(messages.some((event) => event.text.includes("dext-todo"))).toBe(false);
    expect(output.filter((event) => event.phase === "todo")).toHaveLength(1);
  });

  it("does not replay an older marker when the provider replaces a message after a newer update", () => {
    const tracker = new PlanTodoProgress(planTodoItems(document));
    tracker.consume({ id: "first", phase: "message", text: marker("plan-1", "in_progress") });
    tracker.consume({ id: "second", phase: "message", text: marker("plan-1", "completed") });
    tracker.consume({ id: "first", phase: "message", text: marker("plan-1", "in_progress") + " Inspected.", replace: true, done: true });
    expect(tracker.initial().todos?.[0]?.status).toBe("completed");
  });

  it("rejects unknown IDs, invalid states and malformed JSON without inferring status from prose", () => {
    const tracker = new PlanTodoProgress(planTodoItems(document));
    for (const text of [marker("wrong-id", "completed"), marker("plan-1", "done"), "<!-- dext-todo: bad JSON -->", "Everything is completed"]) {
      expect(tracker.consume({ phase: "message", text }).some((event) => event.phase === "todo")).toBe(false);
    }
    expect(tracker.initial().todos?.[0]?.status).toBe("pending");
  });

  it("keeps stable plan tasks when a provider emits another native list, without changing snapshots already stored", () => {
    const tracker = new PlanTodoProgress(planTodoItems(document));
    const initial = tracker.initial();
    tracker.consume({ phase: "todo", text: "", todos: [{ id: "0", text: "Different grouping", status: "completed" }] });
    tracker.consume({ phase: "message", text: marker("plan-1", "in_progress") });
    expect(tracker.initial().todos).toHaveLength(3);
    expect(initial.todos?.[0]?.status).toBe("pending");
    expect(new PlanTodoProgress(planTodoItems(document)).initial().todos?.[0]?.status).toBe("pending");
  });

  it("produces the same visible text incrementally as stripping the whole message at once", () => {
    const whole = ["Start.", marker("plan-1", "in_progress"), "Reading files <!-- keep -->", marker("plan-2", "completed"), "Nearly done.", "<!-- dext-todo: {"].join("\n");
    // Chunk boundaries fall inside the marker opener, its payload and the closer.
    const chunks = [...whole.matchAll(/[\s\S]{1,7}/g)].map((match) => match[0]);
    const tracker = new PlanTodoProgress(planTodoItems(document));
    const output: AgentStreamEvent[] = [];
    chunks.forEach((text, index) => output.push(...tracker.consume({ id: "message", phase: "message", text, ...(index === chunks.length - 1 ? { done: true } : {}) })));
    const messages = output.filter((event) => event.phase === "message");
    expect(messages.at(-1)?.text).toBe(stripPlanTodoProgress(whole));
    expect(messages.at(-1)?.text).toContain("<!-- keep -->");
    expect(tracker.initial().todos?.map((item) => item.status)).toEqual(["in_progress", "completed", "pending"]);
  });

  it("strips progress comments from the final output while retaining unrelated HTML comments", () => {
    expect(stripPlanTodoProgress(`Done ${marker("plan-1", "completed")}<!-- keep -->`)).toBe("Done <!-- keep -->");
    expect(stripPlanTodoProgress("Paused <!-- dext-todo: {" )).toBe("Paused ");
  });
});
