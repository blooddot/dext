import { describe, expect, it } from "vitest";
import { PiEvents } from "../src/features/agents/domain/piEvents.js";
describe("Pi event snapshots", () => {
  it("counts an ended native message ID once even when another message intervenes", () => {
    const events = new PiEvents("turn");
    const message = (id: string) => ({ type: "message_end", message: { id, role: "assistant", content: [], usage: { input: 2, output: 3, totalTokens: 5 } } });
    events.consume(message("a")); events.consume(message("b")); events.consume(message("a"));
    expect(events.usage()?.totalTokens).toBe(10);
  });
  it("replaces text blocks and final snapshots instead of duplicating deltas", () => {
    const events = new PiEvents("turn"); events.consume({ type: "message_start", message: { role: "assistant" } });
    const first = events.consume({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Hello" } })[0]!;
    const final = events.consume({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "Hello world" }], stopReason: "stop" } })[0]!;
    expect(final).toMatchObject({ id: first.id, text: "Hello world", replace: true, done: true, finalAnswer: true });
    expect(events.finalText).toBe("Hello world");
  });
  it("deduplicates message usage, counts cache once, and uses only this turn's stats delta", () => {
    const events = new PiEvents("turn");
    events.setBaseline({ tokens: { input: 100, output: 50, cacheRead: 20, cacheWrite: 10, total: 180 } });
    const record = { type: "message_end", message: { role: "assistant", content: [], usage: { input: 2, output: 3, cacheRead: 4, cacheWrite: 1, totalTokens: 10 } } };
    events.consume(record); events.consume(record);
    expect(events.usage()).toMatchObject({ inputTokens: 7, cachedInputTokens: 4, outputTokens: 3, totalTokens: 10 });
    events.setStats({ tokens: { input: 105, output: 54, cacheRead: 24, cacheWrite: 11, total: 194 }, contextUsage: { tokens: null, contextWindow: 1000 } });
    expect(events.usage()).toEqual({ inputTokens: 10, cachedInputTokens: 4, cacheWriteTokens: 1, outputTokens: 4, totalTokens: 14, contextWindowTokens: 1000 });
    expect(new PiEvents("unknown").usage()).toBeUndefined();
  });
  it("keeps tool identities and retry/compaction status separate from completion", () => {
    const events = new PiEvents("turn");
    const start = events.consume({ type: "tool_execution_start", toolCallId: "a", toolName: "powershell", args: { command: "test" } })[0]!;
    expect(events.consume({ type: "tool_execution_end", toolCallId: "a", toolName: "powershell", result: { content: [{ type: "text", text: "done" }] } })[0]).toMatchObject({ id: start.id, done: true, text: "done" });
    expect(events.consume({ type: "auto_retry_start" })[0]?.phase).toBe("status");
    expect(events.consume({ type: "agent_end", willRetry: true })).toEqual([]);
  });
  it("keeps successive Pi compactions distinct and labels estimated occupancy", () => {
    const events = new PiEvents("turn");
    events.setBaseline({ contextUsage: { contextWindow: 1000 } });
    const start = events.consume({ type: "compaction_start" })[0]!;
    const end = events.consume({ type: "compaction_end", result: { tokensBefore: 930, estimatedTokensAfter: 110, summary: "private" }, willRetry: true });
    expect(end).toEqual([{ phase: "compaction", id: start.id, text: "Context compacted · 93.0% → ≈11.0%", done: true, replace: true,
      compactionResult: { before: 930, after: 110, window: 1000, estimated: true } }]);
    expect(events.consume({ type: "compaction_start" })[0]?.id).not.toBe(start.id);
  });
  it.each([
    [{ aborted: true }, "Context compaction cancelled"],
    [{ errorMessage: "failed" }, "Context compaction failed"],
    [{ result: { tokensBefore: 900 } }, "Context compacted"]
  ] as const)("handles an isolated Pi end with %j", (fields, text) => {
    expect(new PiEvents("turn").consume({ type: "compaction_end", ...fields })[0]).toMatchObject({ text, done: true });
  });
  it("names the file a writing tool was given, and only for the tools that write", () => {
    const events = new PiEvents("turn");
    expect(events.consume({ type: "tool_execution_start", toolCallId: "w", toolName: "write", args: { path: "src/a.ts", content: "x" } })[0]?.files).toEqual(["src/a.ts"]);
    expect(events.consume({ type: "tool_execution_end", toolCallId: "w", toolName: "edit", result: { content: [] } })[0]?.files).toBeUndefined();
    expect(events.consume({ type: "tool_execution_start", toolCallId: "r", toolName: "read", args: { path: "src/a.ts" } })[0]?.files).toBeUndefined();
  });
});
