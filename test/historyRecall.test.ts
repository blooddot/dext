import { expect, it } from "vitest";
import { createConversationHarness, conversation } from "./conversationHarness.js";
import { forkChoices, needsHistory } from "../src/features/conversations/domain/conversationFork.js";
import { historyLookup } from "../src/features/conversations/domain/historyRecall.js";
import { framesResponse } from "../src/features/agents/host/components/framesMcp.js";
import type { DextHistoryRecord } from "../src/features/conversations/contracts/history.js";

function turn(id: string, input: string, output = ""): DextHistoryRecord {
  return { id, input, output, createdAt: 1, process: [{ phase: "tool", text: "tool " + id }],
    providerTurn: { provider: "codex", sessionId: "provider", id } };
}

it.each(["clean", "selective"] as const)("restores a %s fork as a new provider context and keeps omitted information retrievable", async mode => {
  const h = createConversationHarness();
  const source = conversation("parent", [turn("a", "phase one"), turn("b", "phase two"), turn("c", "phase three"), turn("d", "future")]);
  source.turns[0]!.process.push({ phase: "message", text: "private progress" });
  await h.seed([source]);
  const choices = forkChoices(source, "c");
  expect(choices.turns.map(item => item.id)).toEqual(["a", "b", "c"]);
  const branch = await h.history.fork(source.turns.slice(0, 3).filter(t => mode === "clean" || t.id !== "b"),
    { codex: "provider" }, undefined, { mode, recall: true, sessionId: source.id, turnId: "c" });
  const restored = (await h.history.session(branch.id))!;
  await h.controller.open(restored);
  await h.coordinator.execute(h.controller.active(), "agent", "continue");

  const call = h.executeConversation.mock.lastCall!;
  expect(call[2].conversationForkFrom).toBeUndefined();
  expect(call[2].conversationProviderSessionId).toBeUndefined();
  expect(call[2].conversationContext).toContain("phase one");
  expect(call[2].conversationContext?.includes("phase two")).toBe(mode === "clean");
  expect(call[2].conversationContext).not.toMatch(/future|tool a|private progress/);
  expect(restored.turns[0]).toMatchObject({ process: [], sourceTurnId: "a" });
  expect(restored.turns[0]?.providerTurn).toBeUndefined();
  const lookup = call[3].historyLookup!;
  expect(await lookup("search_history", { query: "PHASE TWO" })).toContain("phase two");
  const copied = "0:" + restored.turns[0]!.id;
  expect(await lookup("read_history", { id: copied })).not.toMatch(/private progress|tool a/);
  expect(await lookup("search_history", { query: "private progress" })).toBe('{"matches":[]}');
  if (mode === "clean") {
    await expect(lookup("read_history", { id: "1:b", tools: true })).rejects.toThrow("only available in the UI");
    await expect(lookup("read_history", { id: copied, tools: true })).rejects.toThrow("only available in the UI");
    restored.turns.push(turn("new", "after fork"));
    expect(await historyLookup(h.history, restored)("read_history", { id: "0:new", tools: true })).toContain("tool new");
  } else {
    expect(await lookup("read_history", { id: "1:b", tools: true })).toContain("tool b");
    expect(await lookup("read_history", { id: copied, tools: true })).toContain("tool a");
  }
  expect((await lookup("list_history", {})).match(/phase one/g)).toHaveLength(1);
  await expect(lookup("read_history", { id: "1:d" })).rejects.toThrow("History turn not found");
  expect(await lookup("list_history", {})).not.toContain("future");
});

it("limits a nested fork at a copied row and stops when its source position disappears", async () => {
  const h = createConversationHarness();
  const parent = conversation("p", [turn("a", "first"), turn("b", "later")]);
  await h.seed([parent]);
  const middle = await h.history.fork(parent.turns, undefined, undefined, { mode: "clean", recall: true, sessionId: "p", turnId: "b" });
  const child = await h.history.fork(middle.turns.slice(0, 1), undefined, undefined, {
    mode: "native", recall: needsHistory(middle), sessionId: middle.id, turnId: middle.turns[0]!.id
  });
  const lookup = historyLookup(h.history, child);
  expect(needsHistory(child)).toBe(true);
  expect(await lookup("read_history", { id: "2:a" })).toContain("first");
  await expect(lookup("read_history", { id: "2:a", tools: true })).rejects.toThrow("only available in the UI");
  expect(await lookup("list_history", {})).not.toContain("later");
  await h.history.removeTurn("p", "a");
  await expect(lookup("read_history", { id: "2:a" })).rejects.toThrow("History turn not found");
});

it("keeps recall enabled when the completed compaction row is removed from saved history", async () => {
  const h = createConversationHarness();
  await h.history.addSuccess("first", [{ phase: "compaction", done: true, compactionResult: {}, text: "done" }],
    { kind: "workflow", executions: [] }, "source", "agent", "compact");
  await h.history.addSuccess("second", [], { kind: "workflow", executions: [] }, "source");
  await h.history.removeTurn("source", "compact");
  expect(needsHistory((await h.history.session("source"))!)).toBe(true);
});

it("paginates tool results and returns a bounded slice of a long answer through MCP", async () => {
  const h = createConversationHarness();
  const rows = Array.from({ length: 21 }, (_, i) => turn(String(i), "step " + i, "x".repeat(12000) + "end"));
  const lookup = historyLookup(h.history, conversation("many", rows));
  const capture = async (): Promise<never> => { throw new Error("Unexpected video call"); };
  const listed = await framesResponse({ id: 1, method: "tools/list" }, capture, lookup);
  expect(listed).toMatchObject({ result: { tools: [{ name: "list_history" }, { name: "search_history" }, { name: "read_history" }] } });
  expect(await lookup("list_history", {})).toContain('"nextOffset":20');
  expect(await lookup("list_history", { offset: 20 })).toContain("step 0");
  expect(await lookup("read_history", { id: "0:0" })).toContain('"nextOffset":12000');
  const result = await framesResponse({ id: 2, method: "tools/call", params: { name: "read_history", arguments: { id: "0:0", offset: 12000 } } }, capture, lookup);
  expect(result).toMatchObject({ result: { content: [{ type: "text", text: expect.stringContaining("end") }] } });
  await expect(lookup("search_history", {})).rejects.toThrow("query is required");
  await expect(lookup("list_history", { offset: -1 })).rejects.toThrow("Invalid history offset");
});
