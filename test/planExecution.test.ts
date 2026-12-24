import { describe, expect, it } from "vitest";
import { PlanExecution, resumePlanTodos } from "../src/features/conversations/domain/planExecution.js";
import { planTodoItems } from "../src/features/conversations/domain/planTodoProgress.js";
import { planExecutionLabel } from "../src/features/conversations/presentation/agentTodoPresentation.js";

const tasks = () => planTodoItems("## Tasks\n1. [ ] Implement\n2. [ ] Verify");
function report(run: PlanExecution, value: unknown): void {
  run.progress.consume({ phase: "message", text: `<!-- dext-todo: ${JSON.stringify(value)} -->` });
}
describe("plan continuation decisions", () => {
  it("requires a separate verification round after every task is complete", () => {
    const run = new PlanExecution(tasks()); run.beginRound();
    report(run, { updates: tasks().map((task) => ({ id: task.id, status: "completed" })), verification: "passed" });
    expect(run.finishRound()).toBeUndefined(); expect(run.verifying).toBe(true);
    expect(run.prompt("plan")).toContain("FINAL VERIFICATION");
    run.beginRound(); report(run, { verification: "passed" });
    expect(run.finishRound()).toMatchObject({ status: "completed", rounds: 2 });
  });
  it("continues independent tasks even when another task is blocked", () => {
    const run = new PlanExecution(tasks()); run.beginRound();
    report(run, { blocked: [{ id: "plan-1", reason: "Requires the user's browser authentication" }] });
    expect(run.finishRound()).toBeUndefined();
    run.beginRound(); report(run, { updates: [{ id: "plan-2", status: "completed" }] });
    expect(run.finishRound()).toMatchObject({ status: "blocked", reason: expect.stringContaining("browser authentication") });
  });
  it("pauses after three rounds of repeated activity, without falsely completing", () => {
    const run = new PlanExecution(tasks());
    for (let i = 0; i < 4; i++) {
      run.beginRound(); run.observe({ phase: "tool", title: "Check", text: "same result" });
      const outcome = run.finishRound();
      if (i < 3) expect(outcome).toBeUndefined(); else expect(outcome?.status).toBe("incomplete");
    }
  });
  it("keeps a repeated call old after the activity window passes it, so repeats cannot reset the stall counter", () => {
    const run = new PlanExecution(tasks());
    const tool = (text: string) => ({ phase: "tool" as const, title: "Check", text });
    run.beginRound();
    for (let i = 0; i < 256; i++) run.observe(tool(`result ${i}`));
    expect(run.finishRound()).toBeUndefined();
    // Use the oldest entry again, then one new call pushes the window past it.
    run.beginRound(); run.observe(tool("result 0")); run.observe(tool("result 256"));
    expect(run.finishRound()).toBeUndefined();
    let outcome: ReturnType<PlanExecution["finishRound"]>;
    for (let i = 0; i < 3; i++) { run.beginRound(); run.observe(tool("result 0")); outcome = run.finishRound(); }
    expect(outcome).toMatchObject({ status: "incomplete", reason: expect.stringContaining("three consecutive rounds") });
  });
  it("keeps a repeated call old after the activity window overflows, so repeats cannot reset the stall counter", () => {
    const run = new PlanExecution(tasks());
    const tool = (text: string) => ({ phase: "tool" as const, title: "Check", text });
    run.beginRound();
    for (let i = 0; i < 300; i++) run.observe(tool(`result ${i}`));
    expect(run.finishRound()).toBeUndefined();
    // 300 distinct calls overflow the 256-entry window. A repeating loop keeps hitting the
    // oldest entry the window still holds, and the refresh keeps it there instead of
    // letting the window evict it and read the same call as new activity again.
    const repeated = `result ${300 - 256}`;
    let outcome: ReturnType<PlanExecution["finishRound"]>;
    for (let i = 0; i < 3; i++) { run.beginRound(); run.observe(tool(repeated)); outcome = run.finishRound(); }
    expect(outcome).toMatchObject({ status: "incomplete", reason: expect.stringContaining("three consecutive rounds") });
  });
  it("lets new tool work continue a large task and enforces an explicit round ceiling", () => {
    const run = new PlanExecution(tasks(), 5);
    for (let i = 0; i < 5; i++) {
      run.beginRound(); run.observe({ phase: "tool", text: `new work ${i}` });
      const outcome = run.finishRound();
      if (i < 4) expect(outcome).toBeUndefined(); else expect(outcome?.reason).toContain("5-round");
    }
  });
  it("does not accept prose or a verification pass when tasks were reopened", () => {
    const run = new PlanExecution(tasks()); run.beginRound();
    report(run, { updates: tasks().map((task) => ({ id: task.id, status: "completed" })) }); run.finishRound();
    run.beginRound(); report(run, { verification: "passed", updates: [{ id: "plan-2", status: "in_progress" }] });
    expect(run.finishRound()).toBeUndefined(); expect(run.verifying).toBe(false);
  });
  it("rejects a malformed verification report atomically", () => {
    const run = new PlanExecution(tasks().map((task) => ({ ...task, status: "completed" })));
    run.beginRound(); report(run, { updates: [{ id: "unknown", status: "completed" }], verification: "passed" });
    expect(run.progress.verified).toBe(false); expect(run.finishRound()).toBeUndefined();
  });
  it("keeps acceptance independent of the completion decision", () => {
    // Acceptance is not an input to PlanExecution at all: an unchecked user item
    // must neither block the run nor start another round.
    const run = new PlanExecution(tasks());
    run.beginRound();
    report(run, { updates: tasks().map((task) => ({ id: task.id, status: "completed" })) });
    expect(run.finishRound()).toBeUndefined();
    run.beginRound();
    report(run, { verification: "passed" });
    expect(run.finishRound()).toMatchObject({ status: "completed" });
    expect(run.prompt("plan")).toContain("Do not edit the plan or report user-owned acceptance checks in any document language");
  });

  it("never completes a run whose verification failed or whose tasks remain", () => {
    const run = new PlanExecution(tasks());
    run.beginRound();
    report(run, { updates: [{ id: "plan-1", status: "completed" }, { id: "plan-2", status: "completed" }] });
    // Tasks are all checked but verification was never reported: the round asks
    // for it rather than claiming completion.
    expect(run.finishRound()).toBeUndefined();
    run.beginRound();
    report(run, { updates: [{ id: "plan-2", status: "in_progress" }], verification: "passed" });
    expect(run.finishRound()?.status).not.toBe("completed");
    const blocked = new PlanExecution(tasks());
    blocked.beginRound();
    report(blocked, { blocked: [{ id: "plan-1", reason: "Needs a signed-in browser" }, { id: "plan-2", reason: "Needs the same account" }] });
    expect(blocked.finishRound()?.status).toBe("blocked");
  });

  it("preserves progress by task id even when the wording changed", () => {
    const prior = tasks().map((task) => ({ ...task, status: "completed" as const }));
    expect(resumePlanTodos(tasks(), prior).every((task) => task.status === "completed")).toBe(true);
    expect(resumePlanTodos([{ ...tasks()[0]!, text: "Changed scope" }], prior)[0]?.status).toBe("completed");
  });
  it("does not claim completion for plans without trackable tasks or old history without evidence", () => {
    const run = new PlanExecution([]); run.beginRound(); expect(run.finishRound()?.status).toBe("incomplete");
    expect(planExecutionLabel([])).toBe("Incomplete");
    expect(planExecutionLabel([], undefined, { status: "blocked", reason: "auth", rounds: 2 })).toBe("Blocked");
    expect(planExecutionLabel([], "Stopped", { status: "cancelled", reason: "user", rounds: 1 })).toBe("Stopped");
  });
});
