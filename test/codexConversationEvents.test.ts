import { describe, expect, it } from "vitest";
import { CodexTurnUsage, codexConversationEvent, codexInputQuestions } from "../src/features/agents/domain/codexConversationEvents.js";
describe("Codex App Server event presentation", () => {
  it.each([["webSearch", "web"], ["mcpToolCall", "mcp"]])("identifies %s calls for tool timing", (type, kind) => {
    expect(codexConversationEvent("item/started", { item: { id: "tool", type } })).toMatchObject({ toolKind: kind, done: false });
  });
  it("marks only explicit final answers for stream timing", () => {
    const item = { id: "answer", type: "agentMessage", text: "text" };
    expect(codexConversationEvent("item/completed", { item: { ...item, phase: "final_answer" } })?.finalAnswer).toBe(true);
    expect(codexConversationEvent("item/completed", { item: { ...item, phase: "commentary" } })?.finalAnswer).toBeUndefined();
  });
  it("retains native option labels, descriptions and secret fields", () => {
    expect(codexInputQuestions([{ id: "one", header: "Pick", question: "Which?", isSecret: true, options: [{ label: "A", description: "First" }] }]))
      .toEqual([{ id: "one", header: "Pick", question: "Which?", isSecret: true, options: [{ label: "A", description: "First" }] }]);
    expect(codexInputQuestions([{ title: "More detail?", options: null }], true)[0])
      .toMatchObject({ id: "question-1", question: "More detail?", options: [] });
    expect(codexInputQuestions([{ id: "one" }])).toEqual([]);
    expect(codexInputQuestions([{ id: "one", question: "First?" }, { id: "one", question: "Second?" }])).toEqual([]);
  });
  it("maps native task snapshots and command output to existing Process/Todo rendering", () => {
    expect(codexConversationEvent("turn/plan/updated", { plan: [{ step: "Inspect", status: "completed" }, { step: "Fix", status: "inProgress" }] })?.todos)
      .toMatchObject([{ text: "Inspect", status: "completed" }, { text: "Fix", status: "in_progress" }]);
    expect(codexConversationEvent("item/completed", { item: { id: "cmd", type: "commandExecution", command: "npm test", aggregatedOutput: "Passed" } }))
      .toMatchObject({ phase: "tool", id: "cmd", title: "npm test", text: "Passed", done: true, replace: true, toolKind: "command" });
    expect(codexConversationEvent("item/completed", { item: { id: "edit", type: "fileChange", changes: [{ path: "/repo/a.ts", diff: "@@ -1 +1 @@\n-old\n+new" }] } }))
      .toMatchObject({ phase: "tool", toolKind: "file", text: "/repo/a.ts\n@@ -1 +1 @@\n-old\n+new", files: ["/repo/a.ts"] });
  });
  it("separates thread history, repeated snapshots and the latest context occupancy", () => {
    const usage = new CodexTurnUsage();
    const report = (tokens: number, total: number) => usage.snapshot({ modelContextWindow: 1000,
      last: { totalTokens: tokens, reasoningOutputTokens: 3 }, total: { totalTokens: total } });
    expect(report(120, 9120)).toMatchObject({ totalTokens: 120, contextTokens: 120 });
    report(120, 9120);
    expect(report(150, 9270)).toEqual({ totalTokens: 270, reasoningTokens: 3, contextTokens: 150, contextWindowTokens: 1000 });
  });

  it("uses current turn token counts rather than cumulative thread usage", () => {
    expect(codexConversationEvent("thread/tokenUsage/updated", { tokenUsage: { last: { inputTokens: 10, cachedInputTokens: 2, outputTokens: 5, totalTokens: 15 }, total: { totalTokens: 9999 } } })?.usage?.totalTokens).toBe(15);
  });
});
